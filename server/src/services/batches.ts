import type { Prisma } from '@prisma/client';
import type { Actor } from '../lib/auth';
import { writeAudit } from '../lib/audit';
import { config } from '../lib/config';
import { lockBatch, prisma } from '../lib/db';
import { HttpError } from '../lib/errors';
import type { ParsedRow } from './upload';

// Single source of truth for who can see which batches.
export function scopeWhere(actor: Actor): Prisma.BatchWhereInput {
  switch (actor.role) {
    case 'CENTRE':
      return { centreId: actor.centreId ?? '__none__' };
    case 'DISTRICT_OFFICER':
      return { districtId: actor.districtId ?? '__none__', status: { not: 'DRAFT' } };
    case 'QUALITY':
      return { isBig: true, status: { in: ['QUALITY_REVIEW', 'STATE_REVIEW', 'ISSUING', 'ISSUED'] } };
    case 'STATE':
      return { status: { not: 'DRAFT' } };
    default:
      throw new HttpError(403, 'forbidden_role');
  }
}

export async function getScopedBatch(actor: Actor, batchId: string) {
  const batch = await prisma.batch.findFirst({ where: { AND: [{ id: batchId }, scopeWhere(actor)] } });
  if (!batch) throw new HttpError(404, 'not_found');
  return batch;
}

export async function createBatch(actor: Actor, courseName: string, requestId?: string) {
  if (!actor.centreId) throw new HttpError(403, 'no_centre');
  const centre = await prisma.centre.findUnique({ where: { id: actor.centreId } });
  if (!centre) throw new HttpError(403, 'no_centre');

  return prisma.$transaction(async (tx) => {
    const batch = await tx.batch.create({
      data: { centreId: centre.id, districtId: centre.districtId, courseName },
    });
    await writeAudit(tx, {
      actor,
      action: 'BATCH_CREATED',
      entityType: 'Batch',
      entityId: batch.id,
      batchId: batch.id,
      toStatus: batch.status,
      reason: courseName,
      requestId,
    });
    return batch;
  });
}

export async function replaceCandidates(
  actor: Actor,
  batchId: string,
  rows: ParsedRow[],
  requestId?: string,
) {
  return prisma.$transaction(async (tx) => {
    await lockBatch(tx, batchId);
    const batch = await tx.batch.findFirst({ where: { AND: [{ id: batchId }, scopeWhere(actor)] } });
    if (!batch) throw new HttpError(404, 'not_found');
    if (batch.status !== 'DRAFT' && batch.status !== 'SENT_BACK') {
      throw new HttpError(409, 'batch_not_editable');
    }

    await tx.candidate.deleteMany({ where: { batchId } });
    await tx.candidate.createMany({
      data: rows.map((r) => ({ batchId, name: r.name, phone: r.phone, score: r.score })),
    });
    await writeAudit(tx, {
      actor,
      action: 'CANDIDATES_UPLOADED',
      entityType: 'Batch',
      entityId: batchId,
      batchId,
      fromStatus: batch.status,
      toStatus: batch.status,
      reason: `${rows.length} candidates`,
      requestId,
    });
    return { count: rows.length };
  });
}

export async function submitBatch(actor: Actor, batchId: string, requestId?: string) {
  return prisma.$transaction(async (tx) => {
    await lockBatch(tx, batchId);
    const batch = await tx.batch.findFirst({ where: { AND: [{ id: batchId }, scopeWhere(actor)] } });
    if (!batch) throw new HttpError(404, 'not_found');
    if (batch.status !== 'DRAFT' && batch.status !== 'SENT_BACK') {
      throw new HttpError(409, 'batch_not_submittable');
    }

    const count = await tx.candidate.count({ where: { batchId } });
    if (count === 0) throw new HttpError(422, 'no_candidates');

    const isBig = count >= config.bigBatchThreshold;
    const updated = await tx.batch.update({
      where: { id: batchId },
      data: { status: 'DISTRICT_REVIEW', isBig, stageEnteredAt: new Date() },
    });
    await writeAudit(tx, {
      actor,
      action: 'SUBMIT',
      entityType: 'Batch',
      entityId: batchId,
      batchId,
      fromStatus: batch.status,
      toStatus: 'DISTRICT_REVIEW',
      reason: `${count} candidates, round ${batch.round}${isBig ? ', big batch' : ''}`,
      requestId,
    });
    return {
      id: updated.id,
      status: updated.status,
      isBig: updated.isBig,
      round: updated.round,
      candidateCount: count,
    };
  });
}