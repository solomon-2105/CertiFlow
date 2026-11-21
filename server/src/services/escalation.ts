import { writeAudit } from '../lib/audit';
import { prisma } from '../lib/db';

// One atomic UPDATE ... RETURNING. A concurrent second worker re-checks the WHERE clause after the
// first commits, sees escalatedRound = round, and skips the row. So escalation fires once per round.
export async function escalateStuckBatches(slaSeconds: number): Promise<string[]> {
  return prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<{ id: string; status: string; round: number }[]>`
      UPDATE "Batch"
      SET "escalatedRound" = "round"
      WHERE status IN ('DISTRICT_REVIEW', 'QUALITY_REVIEW', 'STATE_REVIEW')
        AND "stageEnteredAt" < now() - make_interval(secs => ${slaSeconds}::double precision)
        AND "escalatedRound" < "round"
      RETURNING id, status::text AS status, round`;

    for (const r of rows) {
      await writeAudit(tx, {
        actor: null,
        action: 'ESCALATE',
        entityType: 'Batch',
        entityId: r.id,
        batchId: r.id,
        fromStatus: r.status,
        toStatus: r.status,
        reason: `no decision within ${slaSeconds}s in ${r.status}, round ${r.round}`,
      });
    }
    return rows.map((r) => r.id);
  });
}