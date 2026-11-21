import { prisma } from '../lib/db';

export type Enqueue = (topic: string, payload: unknown, jobId: string) => Promise<void>;

// Claims up to 50 unpublished events. SKIP LOCKED lets several workers poll at once without overlap.
// If the process dies after enqueue but before commit, the event is re-sent with the same jobId,
// and BullMQ ignores the duplicate. The handlers are idempotent anyway.
export async function pollOutboxOnce(enqueue: Enqueue): Promise<number> {
  return prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<{ id: bigint; topic: string; payload: unknown }[]>`
      SELECT id, topic, payload FROM "OutboxEvent"
      WHERE "publishedAt" IS NULL
      ORDER BY id
      LIMIT 50
      FOR UPDATE SKIP LOCKED`;
    for (const row of rows) {
      await enqueue(row.topic, row.payload, `outbox-${row.id}`);
      await tx.outboxEvent.update({ where: { id: row.id }, data: { publishedAt: new Date() } });
    }
    return rows.length;
  });
}