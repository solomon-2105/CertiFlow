import fs from 'fs';
import os from 'os';
import path from 'path';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { app } from '../app';
import { prisma } from '../lib/db';
import { buildDownloadUrl } from '../lib/links';
import { closeCache } from '../lib/redis';
import { escalateStuckBatches } from '../services/escalation';
import { issueBatch } from '../services/issuance';
import { certDir, generateCertificatePdf } from '../services/pdf';
import { createBatch, goodRows, loginAs, makeCsv, resetData, uploadCsv } from './helpers';

let tmpDir = '';

beforeAll(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'certiflow-s6-'));
  process.env.CERT_DIR = tmpDir;
});

beforeEach(async () => {
  await resetData();
});

afterAll(async () => {
  await resetData();
  await closeCache();
  await prisma.$disconnect();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

async function issuedCertificate() {
  const anika = await loginAs('u_anika');
  const batch = await createBatch(anika);
  await uploadCsv(anika, batch.id, makeCsv(goodRows(3))).expect(201);
  await anika.post(`/api/batches/${batch.id}/submit`).expect(200);
  for (const userId of ['u_dev', 'u_meera', 'u_farah']) {
    const agent = await loginAs(userId);
    await agent.post(`/api/batches/${batch.id}/approve`).expect(200);
  }
  await issueBatch(batch.id);
  const cert = await prisma.certificate.findFirstOrThrow({
    where: { batchId: batch.id },
    include: { candidate: true },
  });
  return { cert, number: cert.number as string };
}

describe('public verify', () => {
  it('unknown and malformed numbers are not found', async () => {
    const a = await request(app).get('/api/verify/PSM-2026-999999').expect(404);
    const b = await request(app).get('/api/verify/not-a-number').expect(404);
    expect(a.body).toEqual({ status: 'NOT_FOUND' });
    expect(b.body).toEqual({ status: 'NOT_FOUND' });
  });

  it('valid certificate shows only masked name, course, date and status', async () => {
    const { cert, number } = await issuedCertificate();
    const res = await request(app).get(`/api/verify/${number}`).expect(200);
    expect(Object.keys(res.body).sort()).toEqual(['course', 'issuedAt', 'maskedName', 'status']);
    expect(res.body.status).toBe('VALID');
    const text = JSON.stringify(res.body);
    expect(text).not.toContain(cert.candidate.name);
    expect(text).not.toContain(cert.candidate.phone);
  });

  it('the HTML page renders VALID for a real number', async () => {
    const { number } = await issuedCertificate();
    const res = await request(app).get(`/verify/${number}`).expect(200);
    expect(res.text).toContain('VALID');
  });
});

describe('cancel (moment 4)', () => {
  it('a cancelled certificate verifies as CANCELLED immediately, even with a warm cache', async () => {
    const { cert, number } = await issuedCertificate();
    expect((await request(app).get(`/api/verify/${number}`).expect(200)).body.status).toBe('VALID');
    expect((await request(app).get(`/api/verify/${number}`).expect(200)).body.status).toBe('VALID');

    const farah = await loginAs('u_farah');
    await farah.post(`/api/certificates/${cert.id}/cancel`).send({ reason: 'Issued in error' }).expect(200);

    expect((await request(app).get(`/api/verify/${number}`).expect(200)).body.status).toBe('CANCELLED');
    expect(
      await prisma.auditLog.count({ where: { entityType: 'Certificate', entityId: cert.id, action: 'CANCEL' } }),
    ).toBe(1);
  });

  it('only the state office can cancel, and a reason is required', async () => {
    const { cert } = await issuedCertificate();
    await (await loginAs('u_dev')).post(`/api/certificates/${cert.id}/cancel`).send({ reason: 'nope nope' }).expect(403);
    await (await loginAs('u_anika')).post(`/api/certificates/${cert.id}/cancel`).send({ reason: 'nope nope' }).expect(403);
    await request(app).post(`/api/certificates/${cert.id}/cancel`).send({ reason: 'nope nope' }).expect(401);
    const farah = await loginAs('u_farah');
    await farah.post(`/api/certificates/${cert.id}/cancel`).send({}).expect(400);
  });

  it('cancelling twice at once changes the row once', async () => {
    const { cert } = await issuedCertificate();
    const farah = await loginAs('u_farah');
    const [a, b] = await Promise.all([
      farah.post(`/api/certificates/${cert.id}/cancel`).send({ reason: 'Fake certificate' }),
      farah.post(`/api/certificates/${cert.id}/cancel`).send({ reason: 'Fake certificate' }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect(await prisma.auditLog.count({ where: { entityId: cert.id, action: 'CANCEL' } })).toBe(1);
  });
});

describe('download links', () => {
  it('serves the PDF for a valid link and rejects tampered, expired, swapped and cancelled links', async () => {
    const { cert } = await issuedCertificate();
    await generateCertificatePdf(certDir(), {
      number: cert.number as string,
      name: cert.candidate.name,
      course: 'Welding Basics',
      score: cert.candidate.score,
      issuedAt: cert.issuedAt,
      verifyUrl: `http://localhost:4000/verify/${cert.number}`,
    });

    const url = new URL(buildDownloadUrl(cert.id));
    const ok = await request(app).get(url.pathname + url.search).expect(200);
    expect(ok.headers['content-type']).toContain('application/pdf');

    const e = url.searchParams.get('e');
    await request(app).get(`${url.pathname}?e=${e}&t=${'a'.repeat(64)}`).expect(403);
    await request(app).get(url.pathname).expect(403);

    const expired = new URL(buildDownloadUrl(cert.id, -10));
    await request(app).get(expired.pathname + expired.search).expect(403);

    // A valid token for one certificate must not open another.
    const other = await prisma.certificate.findFirstOrThrow({ where: { id: { not: cert.id } } });
    await request(app).get(`/api/download/${other.id}${url.search}`).expect(403);

    const farah = await loginAs('u_farah');
    await farah.post(`/api/certificates/${cert.id}/cancel`).send({ reason: 'Issued in error' }).expect(200);
    await request(app).get(url.pathname + url.search).expect(404);
  });
});

describe('stuck batches (moment 5)', () => {
  it('escalates an idle batch once per round, even with two workers at once', async () => {
    const anika = await loginAs('u_anika');
    const batch = await createBatch(anika);
    await uploadCsv(anika, batch.id, makeCsv(goodRows(3))).expect(201);
    await anika.post(`/api/batches/${batch.id}/submit`).expect(200);
    const makeIdle = () =>
      prisma.batch.update({ where: { id: batch.id }, data: { stageEnteredAt: new Date(Date.now() - 10 * 60_000) } });
    const escalations = () => prisma.auditLog.count({ where: { batchId: batch.id, action: 'ESCALATE' } });

    expect(await escalateStuckBatches(120)).toEqual([]); // just submitted, not stuck

    await makeIdle();
    const [a, b] = await Promise.all([escalateStuckBatches(120), escalateStuckBatches(120)]);
    expect([...a, ...b]).toEqual([batch.id]);
    expect(await escalateStuckBatches(120)).toEqual([]);
    expect(await escalations()).toBe(1);

    const dev = await loginAs('u_dev');
    await dev.post(`/api/batches/${batch.id}/send-back`).send({ reason: 'Please recheck names' }).expect(200);
    await anika.post(`/api/batches/${batch.id}/submit`).expect(200);
    await makeIdle();
    expect(await escalateStuckBatches(120)).toEqual([batch.id]);
    expect(await escalations()).toBe(2);
  });
});