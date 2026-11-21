import { Prisma, PrismaClient } from '@prisma/client';
import { HttpError } from './errors';

export const prisma = new PrismaClient();

export type Tx = Prisma.TransactionClient;

// Row lock: concurrent transactions on the same batch run one at a time.
export async function lockBatch(tx: Tx, batchId: string): Promise<void> {
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Batch" WHERE id = ${batchId} FOR UPDATE`;
  if (rows.length === 0) throw new HttpError(404, 'not_found');
}