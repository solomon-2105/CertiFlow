import type { Actor } from './auth';
import type { Tx } from './db';

export interface AuditInput {
  actor: Actor | null;
  action: string;
  entityType: string;
  entityId: string;
  batchId?: string;
  fromStatus?: string;
  toStatus?: string;
  reason?: string;
  requestId?: string;
}

// Always called inside the same transaction as the change it records.
export async function writeAudit(tx: Tx, e: AuditInput): Promise<void> {
  await tx.auditLog.create({
    data: {
      actorId: e.actor?.id ?? null,
      actorRole: e.actor?.role ?? null,
      action: e.action,
      entityType: e.entityType,
      entityId: e.entityId,
      batchId: e.batchId ?? null,
      fromStatus: e.fromStatus ?? null,
      toStatus: e.toStatus ?? null,
      reason: e.reason ?? null,
      requestId: e.requestId ?? null,
    },
  });
}