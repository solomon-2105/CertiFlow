import type { Actor } from '../lib/auth';
import { writeAudit } from '../lib/audit';
import { prisma } from '../lib/db';
import { HttpError } from '../lib/errors';
import { logger } from '../lib/logger';
import { cache } from '../lib/redis';

const NUMBER_RE = /^PSM-\d{4}-\d{6}$/;
const CACHE_TTL_SECONDS = 60;
const verifyKey = (number: string) => `verify:${number}`;

export interface VerifyResult {
  status: 'VALID' | 'CANCELLED' | 'NOT_FOUND';
  maskedName?: string;
  course?: string;
  issuedAt?: string;
}

// "Asha Rao" -> "A*** R***". Public output never contains the full name or the phone number.
export function maskName(name: string): string {
  return name
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => `${Array.from(w)[0]}***`)
    .join(' ');
}

export async function verifyCertificate(number: string): Promise<VerifyResult> {
  if (!NUMBER_RE.test(number)) return { status: 'NOT_FOUND' };

  const key = verifyKey(number);
  try {
    const hit = await cache().get(key);
    if (hit) return JSON.parse(hit) as VerifyResult;
  } catch (err) {
    logger.warn({ err }, 'verify cache read failed');
  }

  const cert = await prisma.certificate.findUnique({
    where: { number },
    include: { candidate: { include: { batch: { select: { courseName: true } } } } },
  });
  if (!cert) return { status: 'NOT_FOUND' };

  const result: VerifyResult = {
    status: cert.status === 'VALID' ? 'VALID' : 'CANCELLED',
    maskedName: maskName(cert.candidate.name),
    course: cert.candidate.batch.courseName,
    issuedAt: cert.issuedAt.toISOString().slice(0, 10),
  };
  try {
    await cache().set(key, JSON.stringify(result), 'EX', CACHE_TTL_SECONDS);
  } catch (err) {
    logger.warn({ err }, 'verify cache write failed');
  }
  return result;
}

// Conditional update: of two concurrent cancels, exactly one changes the row; the other gets 409.
export async function cancelCertificate(actor: Actor, certificateId: string, reason: string, requestId?: string) {
  const cert = await prisma.$transaction(async (tx) => {
    const existing = await tx.certificate.findUnique({ where: { id: certificateId } });
    if (!existing) throw new HttpError(404, 'not_found');

    const res = await tx.certificate.updateMany({
      where: { id: certificateId, status: 'VALID' },
      data: { status: 'CANCELLED', cancelledAt: new Date(), cancelReason: reason, cancelledById: actor.id },
    });
    if (res.count === 0) throw new HttpError(409, 'already_cancelled');

    await writeAudit(tx, {
      actor,
      action: 'CANCEL',
      entityType: 'Certificate',
      entityId: certificateId,
      batchId: existing.batchId,
      fromStatus: 'VALID',
      toStatus: 'CANCELLED',
      reason,
      requestId,
    });
    return existing;
  });

  // After commit: drop the cached "VALID" answer so the next lookup reads the database.
  try {
    if (cert.number) await cache().del(verifyKey(cert.number));
  } catch (err) {
    logger.error({ err, certificateId }, 'cache invalidation failed; stale answer lives at most 60s');
  }
  return { id: cert.id, number: cert.number, status: 'CANCELLED' as const };
}