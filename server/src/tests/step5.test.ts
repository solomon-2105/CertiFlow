import fs from 'fs';
import http from 'http';
import type { AddressInfo } from 'net';
import os from 'os';
import path from 'path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '../lib/db';
import { deliverCertificate, issueBatch } from '../services/issuance';
import { pollOutboxOnce } from '../services/outbox';
import { createBatch, goodRows, loginAs, makeCsv, resetData, uploadCsv } from './helpers';

let certDir = '';

beforeAll(() => {
  certDir = fs.mkdtempSync(path.join(os.tmpdir(), 'certiflow-'));
  process.env.CERT_DIR = certDir;
});

beforeEach(async () => {
  await resetData();
});

afterAll(async () => {
  await resetData();
  await prisma.$disconnect();
  fs.rmSync(certDir, { recursive: true, force: true });
});

// Stand-in WhatsApp provider: random 500s, and the same message id for a repeated idempotency key.
function startFakeProvider(failRate: number) {
  const seen = new Map<string, string>();
  const server = http.createServer((req, res) => {
    req.on('data', () => {});
    req.on('end', () => {
      const key = req.headers['idempotency-key'];
      res.setHeader('content-type', 'application/json');
      if (typeof key !== 'string') {
        res.writeHead(400);
        res.end('{}');
        return;
      }
      if (seen.has(key)) {
        res.writeHead(200);
        res.end(JSON.stringify({ messageId: seen.get(key), duplicate: true }));
        return;
      }
      if (Math.random() < failRate) {
        res.writeHead(500);
        res.end('{}');
        return;
      }
      const id = `wamid_${seen.size + 1}`;
      seen.set(key, id);
      res.writeHead(200);
      res.end(JSON.stringify({ messageId: id }));
    });
  });
  return new Promise<{ url: string; uniqueMessages: () => number; close: () => Promise<void> }>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const port = (server.address() as AddressInfo).port;
      resolve({
        url: `http://127.0.0.1:${port}`,
        uniqueMessages: () => seen.size,
        close: () => new Promise<void>((r) => server.close(() => r())),
      });
    });
  });
}

async function approvedBatch(n: number): Promise<string> {
  const anika = await loginAs('u_anika');
  const batch = await createBatch(anika);
  await uploadCsv(anika, batch.id, makeCsv(goodRows(n))).expect(201);
  await anika.post(`/api/batches/${batch.id}/submit`).expect(200);
  const approvers = ['u_dev', 'u_meera', ...(n >= 50 ? ['u_neha'] : []), 'u_farah'];
  for (const userId of approvers) {
    const agent = await loginAs(userId);
    await agent.post(`/api/batches/${batch.id}/approve`).expect(200);
  }
  return batch.id;
}

describe('outbox', () => {
  it('publishes an approved batch exactly once', async () => {
    const batchId = await approvedBatch(5);
    const sent: { topic: string; payload: unknown; jobId: string }[] = [];
    const enqueue = async (topic: string, payload: unknown, jobId: string) => {
      sent.push({ topic, payload, jobId });
    };

    expect(await pollOutboxOnce(enqueue)).toBe(1);
    expect(sent[0].topic).toBe('batch.approved');
    expect(sent[0].payload).toEqual({ batchId });
    expect(sent[0].jobId).toMatch(/^outbox-\d+$/);

    expect(await pollOutboxOnce(enqueue)).toBe(0);
    expect(sent).toHaveLength(1);
    expect(await prisma.outboxEvent.count({ where: { publishedAt: null } })).toBe(0);
  });
});

describe('issuance (moment 3)', () => {
  it('running issuance twice still gives 60 certificates with unique numbers', async () => {
    const batchId = await approvedBatch(60);

    const first = await issueBatch(batchId);
    const second = await issueBatch(batchId);
    expect(first).toHaveLength(60);
    expect(second).toHaveLength(60);

    const certs = await prisma.certificate.findMany({ where: { batchId } });
    expect(certs).toHaveLength(60);
    expect(new Set(certs.map((c) => c.number)).size).toBe(60);
    for (const c of certs) expect(c.number).toMatch(/^PSM-\d{4}-\d{6}$/);
    expect(await prisma.delivery.count({ where: { certificate: { batchId } } })).toBe(60);

    const batch = await prisma.batch.findUniqueOrThrow({ where: { id: batchId } });
    expect(batch.status).toBe('ISSUED');
    expect(await prisma.auditLog.count({ where: { batchId, action: 'ISSUE' } })).toBe(1);
  });

  it('two workers issuing the same batch at once still give 60 certificates', async () => {
    const batchId = await approvedBatch(60);
    await Promise.all([issueBatch(batchId), issueBatch(batchId)]);
    expect(await prisma.certificate.count({ where: { batchId } })).toBe(60);
    expect(await prisma.auditLog.count({ where: { batchId, action: 'ISSUE' } })).toBe(1);
  });

  it('a duplicate certificate number is impossible', async () => {
    const batchId = await approvedBatch(5);
    await issueBatch(batchId);
    const [a, b] = await prisma.certificate.findMany({ where: { batchId }, take: 2 });
    await expect(
      prisma.certificate.update({ where: { id: b.id }, data: { number: a.number } }),
    ).rejects.toThrow();
  });

  it('delivers all 60 despite a 50% failing provider, with one message per candidate', async () => {
    const batchId = await approvedBatch(60);
    const provider = await startFakeProvider(0.5);
    process.env.WHATSAPP_URL = provider.url;
    try {
      const ids = await issueBatch(batchId);

      // Simulates BullMQ retries: keep re-running each delivery until it succeeds.
      for (const id of ids) {
        let ok = false;
        for (let attempt = 0; attempt < 40 && !ok; attempt++) {
          try {
            await deliverCertificate(id, false);
            ok = true;
          } catch {
            // retry
          }
        }
        expect(ok).toBe(true);
      }

      const deliveries = await prisma.delivery.findMany({ where: { certificate: { batchId } } });
      expect(deliveries).toHaveLength(60);
      expect(deliveries.every((d) => d.status === 'SENT')).toBe(true);
      expect(deliveries.reduce((sum, d) => sum + d.attempts, 0)).toBeGreaterThan(60); // retries happened
      expect(provider.uniqueMessages()).toBe(60);
      expect(fs.readdirSync(certDir).filter((f) => f.endsWith('.pdf'))).toHaveLength(60);
    } finally {
      await provider.close();
    }
  }, 120_000);
});