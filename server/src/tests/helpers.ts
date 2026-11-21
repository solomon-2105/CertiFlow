import request from 'supertest';
import { app } from '../app';
import { prisma } from '../lib/db';

export async function loginAs(userId: string) {
  const agent = request.agent(app);
  await agent.post('/api/auth/demo-login').send({ userId }).expect(200);
  return agent;
}

// WARNING: wipes all batch data in the Compose database.
export async function resetData() {
  await prisma.$transaction([
    prisma.delivery.deleteMany(),
    prisma.certificate.deleteMany(),
    prisma.approval.deleteMany(),
    prisma.candidate.deleteMany(),
    prisma.batch.deleteMany(),
    prisma.auditLog.deleteMany(),
    prisma.outboxEvent.deleteMany(),
  ]);
}

export function makeCsv(rows: string[][], header: string[] = ['name', 'phone', 'score']) {
  return [header, ...rows].map((r) => r.join(',')).join('\n');
}

export function goodRows(n: number): string[][] {
  return Array.from({ length: n }, (_, i) => [
    `Candidate ${i + 1}`,
    `+91987651${String(i + 1).padStart(4, '0')}`,
    String(50 + (i % 50)),
  ]);
}

type Agent = ReturnType<typeof request.agent>;

export function uploadCsv(agent: Agent, batchId: string, text: string, filename = 'candidates.csv') {
  return agent
    .post(`/api/batches/${batchId}/candidates`)
    .attach('file', Buffer.from(text), { filename, contentType: 'text/csv' });
}

export async function createBatch(agent: Agent, courseName = 'Welding Basics') {
  const res = await agent.post('/api/batches').send({ courseName }).expect(201);
  return res.body as { id: string; status: string };
}