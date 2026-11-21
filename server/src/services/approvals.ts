import type { BatchStatus, Role, Stage } from '@prisma/client';
import { writeAudit } from '../lib/audit';
import type { Actor } from '../lib/auth';
import type { Tx } from '../lib/db';
import { lockBatch, prisma } from '../lib/db';
import { HttpError } from '../lib/errors';
import { scopeWhere } from './batches';

interface StageConfig {
  stage: Stage;
  role: Role;
  needed: number;
}

export const STAGES: Partial<Record<BatchStatus, StageConfig>> = {
  DISTRICT_REVIEW: { stage: 'DISTRICT', role: 'DISTRICT_OFFICER', needed: 2 },
  QUALITY_REVIEW: { stage: 'QUALITY', role: 'QUALITY', needed: 1 },
  STATE_REVIEW: { stage: 'STATE', role: 'STATE', needed: 1 },
};

function nextStatus(current: BatchStatus, isBig: boolean): BatchStatus {
  if (current === 'DISTRICT_REVIEW') return isBig ? 'QUALITY_REVIEW' : 'STATE_REVIEW';
  if (current === 'QUALITY_REVIEW') return 'STATE_REVIEW';
  return 'ISSUING';
}

// Lock the batch row, re-read it inside the lock, then check scope, stage and role.
async function loadForDecision(tx: Tx, actor: Actor, batchId: string) {
  await lockBatch(tx, batchId);
  const batch = await tx.batch.findFirst({ where: { AND: [{ id: batchId }, scopeWhere(actor)] } });
  if (!batch) throw new HttpError(404, 'not_found');
  const cfg = STAGES[batch.status];
  if (!cfg) throw new HttpError(409, 'batch_not_awaiting_decision');
  if (actor.role !== cfg.role) throw new HttpError(403, 'not_your_step');
  return { batch, cfg };
}

export async function approveBatch(actor: Actor, batchId: string, requestId?: string) {
  return prisma.$transaction(async (tx) => {
    const { batch, cfg } = await loadForDecision(tx, actor, batchId);

    const key = { batchId, round: batch.round, stage: cfg.stage, officerId: actor.id };
    const dup = await tx.approval.findUnique({ where: { batchId_round_stage_officerId: key } });
    if (dup) throw new HttpError(409, 'already_approved');
    await tx.approval.create({ data: key });
    await writeAudit(tx, {
      actor,
      action: 'APPROVE',
      entityType: 'Batch',
      entityId: batchId,
      batchId,
      fromStatus: batch.status,
      toStatus: batch.status,
      reason: `round ${batch.round}, stage ${cfg.stage}`,
      requestId,
    });

    const count = await tx.approval.count({
      where: { batchId, round: batch.round, stage: cfg.stage },
    });
    if (count < cfg.needed) {
      return { status: batch.status, approvals: count, needed: cfg.needed };
    }

    const next = nextStatus(batch.status, batch.isBig);
    await tx.batch.update({ where: { id: batchId }, data: { status: next, stageEnteredAt: new Date() } });
    await writeAudit(tx, {
      actor,
      action: 'TRANSITION',
      entityType: 'Batch',
      entityId: batchId,
      batchId,
      fromStatus: batch.status,
      toStatus: next,
      requestId,
    });
    if (next === 'ISSUING') {
      // Same transaction as the status change: a crash can never leave an approved batch without its event.
      await tx.outboxEvent.create({ data: { topic: 'batch.approved', payload: { batchId } } });
    }
    return { status: next, approvals: count, needed: cfg.needed };
  });
}

export async function rejectBatch(actor: Actor, batchId: string, reason: string, requestId?: string) {
  return prisma.$transaction(async (tx) => {
    const { batch } = await loadForDecision(tx, actor, batchId);
    await tx.batch.update({
      where: { id: batchId },
      data: { status: 'REJECTED', stageEnteredAt: new Date() },
    });
    await writeAudit(tx, {
      actor,
      action: 'REJECT',
      entityType: 'Batch',
      entityId: batchId,
      batchId,
      fromStatus: batch.status,
      toStatus: 'REJECTED',
      reason,
      requestId,
    });
    return { status: 'REJECTED' as const };
  });
}

export async function sendBackBatch(actor: Actor, batchId: string, reason: string, requestId?: string) {
  return prisma.$transaction(async (tx) => {
    const { batch } = await loadForDecision(tx, actor, batchId);
    const updated = await tx.batch.update({
      where: { id: batchId },
      data: {
        status: 'SENT_BACK',
        round: { increment: 1 },
        sendBackReason: reason,
        stageEnteredAt: new Date(),
      },
    });
    await writeAudit(tx, {
      actor,
      action: 'SEND_BACK',
      entityType: 'Batch',
      entityId: batchId,
      batchId,
      fromStatus: batch.status,
      toStatus: 'SENT_BACK',
      reason,
      requestId,
    });
    return { status: updated.status, round: updated.round };
  });
}