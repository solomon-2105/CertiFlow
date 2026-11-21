import { writeAudit } from '../lib/audit';
import { lockBatch, prisma } from '../lib/db';
import { buildDownloadUrl } from '../lib/links';
import { certDir, generateCertificatePdf } from './pdf';

// Creates one certificate per candidate and returns the ids of deliveries not yet SENT.
// Safe to run any number of times, concurrently or not.
export async function issueBatch(batchId: string): Promise<string[]> {
  return prisma.$transaction(async (tx) => {
    await lockBatch(tx, batchId);
    const batch = await tx.batch.findUniqueOrThrow({ where: { id: batchId } });

    if (batch.status === 'ISSUING') {
      const missing = await tx.candidate.findMany({
        where: { batchId, certificate: { is: null } },
        select: { id: true },
      });
      if (missing.length > 0) {
        await tx.certificate.createMany({
          data: missing.map((c) => ({ candidateId: c.id, batchId })),
          skipDuplicates: true,
        });
      }
      await tx.$executeRaw`
        UPDATE "Certificate"
        SET number = 'PSM-' || to_char("issuedAt", 'YYYY') || '-' || lpad(seq::text, 6, '0')
        WHERE "batchId" = ${batchId} AND number IS NULL`;

      const certs = await tx.certificate.findMany({ where: { batchId }, select: { id: true } });
      await tx.delivery.createMany({
        data: certs.map((c) => ({ certificateId: c.id })),
        skipDuplicates: true,
      });
      await tx.batch.update({ where: { id: batchId }, data: { status: 'ISSUED', stageEnteredAt: new Date() } });
      await writeAudit(tx, {
        actor: null,
        action: 'ISSUE',
        entityType: 'Batch',
        entityId: batchId,
        batchId,
        fromStatus: 'ISSUING',
        toStatus: 'ISSUED',
        reason: `${certs.length} certificates issued`,
      });
    } else if (batch.status !== 'ISSUED') {
      return [];
    }

    const unsent = await tx.delivery.findMany({
      where: { status: { not: 'SENT' }, certificate: { batchId } },
      select: { certificateId: true },
    });
    return unsent.map((d) => d.certificateId);
  });
}

// One delivery attempt. Throws on failure so BullMQ retries it.
export async function deliverCertificate(certificateId: string, isFinalAttempt: boolean): Promise<void> {
  const cert = await prisma.certificate.findUnique({
    where: { id: certificateId },
    include: { candidate: true, delivery: true },
  });
  if (!cert || !cert.number || !cert.delivery) throw new Error('certificate_not_ready');
  if (cert.delivery.status === 'SENT') return;
  if (cert.status === 'CANCELLED') return; // never send a cancelled certificate

  const batch = await prisma.batch.findUniqueOrThrow({ where: { id: cert.batchId } });
  const base = process.env.WHATSAPP_URL ?? 'http://localhost:5000';
  const publicBase = process.env.PUBLIC_BASE_URL ?? 'http://localhost:8080';
  const link = buildDownloadUrl(cert.id);

  try {
    await generateCertificatePdf(certDir(), {
      number: cert.number,
      name: cert.candidate.name,
      course: batch.courseName,
      score: cert.candidate.score,
      issuedAt: cert.issuedAt,
      verifyUrl: `${publicBase}/verify/${cert.number}`,
    });

    const res = await fetch(`${base}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': cert.id },
      body: JSON.stringify({
        to: cert.candidate.phone,
        text: `Congratulations ${cert.candidate.name}! Your certificate ${cert.number} for ${batch.courseName} is ready: ${link}`,
      }),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) throw new Error(`provider_http_${res.status}`);

    await prisma.delivery.update({
      where: { certificateId },
      data: { status: 'SENT', attempts: { increment: 1 }, lastError: null },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await prisma.delivery.update({
      where: { certificateId },
      data: {
        status: isFinalAttempt ? 'FAILED' : 'PENDING',
        attempts: { increment: 1 },
        lastError: message.slice(0, 300),
      },
    });
    throw err;
  }
}