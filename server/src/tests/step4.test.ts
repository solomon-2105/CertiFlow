import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '../lib/db';
import { createBatch, goodRows, loginAs, makeCsv, resetData, uploadCsv } from './helpers';

beforeEach(async () => {
  await resetData();
});

afterAll(async () => {
  await resetData();
  await prisma.$disconnect();
});

async function submittedBatch(n: number) {
  const anika = await loginAs('u_anika');
  const batch = await createBatch(anika);
  await uploadCsv(anika, batch.id, makeCsv(goodRows(n))).expect(201);
  await anika.post(`/api/batches/${batch.id}/submit`).expect(200);
  return { anika, id: batch.id };
}

function auditCount(batchId: string, action: string) {
  return prisma.auditLog.count({ where: { batchId, action } });
}

describe('approval flow', () => {
  it('small batch: 2 district approvals, then state approval, and one outbox event', async () => {
    const { id } = await submittedBatch(5);
    const dev = await loginAs('u_dev');
    const meera = await loginAs('u_meera');
    const farah = await loginAs('u_farah');

    const r1 = await dev.post(`/api/batches/${id}/approve`).expect(200);
    expect(r1.body).toMatchObject({ status: 'DISTRICT_REVIEW', approvals: 1, needed: 2 });

    const r2 = await meera.post(`/api/batches/${id}/approve`).expect(200);
    expect(r2.body.status).toBe('STATE_REVIEW');

    const r3 = await farah.post(`/api/batches/${id}/approve`).expect(200);
    expect(r3.body.status).toBe('ISSUING');

    const events = await prisma.outboxEvent.findMany({ where: { topic: 'batch.approved' } });
    expect(events).toHaveLength(1);
    expect(events[0].payload).toEqual({ batchId: id });
    expect(await auditCount(id, 'APPROVE')).toBe(3);
    expect(await auditCount(id, 'TRANSITION')).toBe(2);
  });

  it('big batch (60) goes through quality before state', async () => {
    const { id } = await submittedBatch(60);
    const dev = await loginAs('u_dev');
    const meera = await loginAs('u_meera');
    const neha = await loginAs('u_neha');
    const farah = await loginAs('u_farah');

    await dev.post(`/api/batches/${id}/approve`).expect(200);
    const r2 = await meera.post(`/api/batches/${id}/approve`).expect(200);
    expect(r2.body.status).toBe('QUALITY_REVIEW');

    await farah.post(`/api/batches/${id}/approve`).expect(403);

    const r3 = await neha.post(`/api/batches/${id}/approve`).expect(200);
    expect(r3.body.status).toBe('STATE_REVIEW');

    const r4 = await farah.post(`/api/batches/${id}/approve`).expect(200);
    expect(r4.body.status).toBe('ISSUING');
  });
});

describe('concurrency (moment 2)', () => {
  it('two officers approving at the same moment move the batch once', async () => {
    const { id } = await submittedBatch(5);
    const [dev, meera] = await Promise.all([loginAs('u_dev'), loginAs('u_meera')]);

    const [a, b] = await Promise.all([
      dev.post(`/api/batches/${id}/approve`),
      meera.post(`/api/batches/${id}/approve`),
    ]);

    expect([a.status, b.status]).toEqual([200, 200]);
    expect([a.body.status, b.body.status].sort()).toEqual(['DISTRICT_REVIEW', 'STATE_REVIEW']);

    const batch = await prisma.batch.findUniqueOrThrow({ where: { id } });
    expect(batch.status).toBe('STATE_REVIEW');
    expect(await prisma.approval.count({ where: { batchId: id } })).toBe(2);
    expect(await auditCount(id, 'APPROVE')).toBe(2);
    expect(await auditCount(id, 'TRANSITION')).toBe(1);
  });

  it('the same officer cannot approve twice (409)', async () => {
    const { id } = await submittedBatch(5);
    const dev = await loginAs('u_dev');
    await dev.post(`/api/batches/${id}/approve`).expect(200);
    const again = await dev.post(`/api/batches/${id}/approve`).expect(409);
    expect(again.body.error).toBe('already_approved');
  });

  it('the same officer double-clicking at once counts once', async () => {
    const { id } = await submittedBatch(5);
    const dev = await loginAs('u_dev');
    const [a, b] = await Promise.all([
      dev.post(`/api/batches/${id}/approve`),
      dev.post(`/api/batches/${id}/approve`),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect(await prisma.approval.count({ where: { batchId: id } })).toBe(1);
  });
});

describe('who may act', () => {
  it('a centre user cannot approve (403) and state cannot act at the district step (403)', async () => {
    const { anika, id } = await submittedBatch(5);
    await anika.post(`/api/batches/${id}/approve`).expect(403);
    const farah = await loginAs('u_farah');
    const res = await farah.post(`/api/batches/${id}/approve`).expect(403);
    expect(res.body.error).toBe('not_your_step');
  });

  it('an officer cannot act at the state step (403)', async () => {
    const { id } = await submittedBatch(5);
    const dev = await loginAs('u_dev');
    const meera = await loginAs('u_meera');
    await dev.post(`/api/batches/${id}/approve`).expect(200);
    await meera.post(`/api/batches/${id}/approve`).expect(200);
    await dev.post(`/api/batches/${id}/approve`).expect(403);
    await meera.post(`/api/batches/${id}/reject`).send({ reason: 'not allowed here' }).expect(403);
  });

  it('quality cannot touch a small batch (404)', async () => {
    const { id } = await submittedBatch(5);
    const neha = await loginAs('u_neha');
    await neha.post(`/api/batches/${id}/approve`).expect(404);
  });
});

describe('reject and send back', () => {
  it('reject needs a reason, ends the batch, and blocks further approvals', async () => {
    const { id } = await submittedBatch(5);
    const dev = await loginAs('u_dev');
    const meera = await loginAs('u_meera');

    await dev.post(`/api/batches/${id}/reject`).send({}).expect(400);

    const res = await dev.post(`/api/batches/${id}/reject`).send({ reason: 'Fraudulent attendance' }).expect(200);
    expect(res.body.status).toBe('REJECTED');

    await meera.post(`/api/batches/${id}/approve`).expect(409);

    const audit = await prisma.auditLog.findMany({ where: { batchId: id, action: 'REJECT' } });
    expect(audit).toHaveLength(1);
    expect(audit[0].reason).toBe('Fraudulent attendance');
    expect(audit[0].actorId).toBe('u_dev');
  });

  it('send back voids approvals through a new round and allows resubmit (moment 6)', async () => {
    const { anika, id } = await submittedBatch(5);
    const dev = await loginAs('u_dev');
    const meera = await loginAs('u_meera');

    await dev.post(`/api/batches/${id}/approve`).expect(200);
    const sb = await meera
      .post(`/api/batches/${id}/send-back`)
      .send({ reason: 'Phone numbers need rechecking' })
      .expect(200);
    expect(sb.body).toMatchObject({ status: 'SENT_BACK', round: 2 });

    const sent = await prisma.batch.findUniqueOrThrow({ where: { id } });
    expect(sent.sendBackReason).toBe('Phone numbers need rechecking');
    // Old approval stays in history, tagged with round 1.
    expect(await prisma.approval.count({ where: { batchId: id, round: 1 } })).toBe(1);

    await uploadCsv(anika, id, makeCsv(goodRows(4))).expect(201);
    const resub = await anika.post(`/api/batches/${id}/submit`).expect(200);
    expect(resub.body).toMatchObject({ status: 'DISTRICT_REVIEW', round: 2 });

    const detail = await dev.get(`/api/batches/${id}`).expect(200);
    const round2 = detail.body.approvals.filter((a: { round: number }) => a.round === 2);
    expect(round2).toHaveLength(0);

    // Dev approved in round 1, so this only works if round 2 counts from zero.
    const again = await dev.post(`/api/batches/${id}/approve`).expect(200);
    expect(again.body.approvals).toBe(1);
    const done = await meera.post(`/api/batches/${id}/approve`).expect(200);
    expect(done.body.status).toBe('STATE_REVIEW');

    const audit = await prisma.auditLog.findMany({ where: { batchId: id, action: 'SEND_BACK' } });
    expect(audit).toHaveLength(1);
    expect(audit[0].reason).toBe('Phone numbers need rechecking');
  });

  it('send back needs a reason of at least 3 characters', async () => {
    const { id } = await submittedBatch(5);
    const dev = await loginAs('u_dev');
    await dev.post(`/api/batches/${id}/send-back`).send({}).expect(400);
    await dev.post(`/api/batches/${id}/send-back`).send({ reason: 'ab' }).expect(400);
  });
});