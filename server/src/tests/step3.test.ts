import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { app } from '../app';
import { COOKIE_NAME } from '../lib/auth';
import { prisma } from '../lib/db';
import { createBatch, goodRows, loginAs, makeCsv, resetData, uploadCsv } from './helpers';

const OTHER = {
  district: 'd_test_other',
  centre: 'c_test_other',
  centreUser: 'u_test_centre',
  officer: 'u_test_officer',
};

beforeAll(async () => {
  await prisma.district.upsert({
    where: { id: OTHER.district },
    update: {},
    create: { id: OTHER.district, name: 'Other District' },
  });
  await prisma.centre.upsert({
    where: { id: OTHER.centre },
    update: {},
    create: { id: OTHER.centre, name: 'Other Centre', districtId: OTHER.district },
  });
  await prisma.user.upsert({
    where: { id: OTHER.centreUser },
    update: {},
    create: {
      id: OTHER.centreUser,
      name: 'Other Centre User',
      role: 'CENTRE',
      districtId: OTHER.district,
      centreId: OTHER.centre,
    },
  });
  await prisma.user.upsert({
    where: { id: OTHER.officer },
    update: {},
    create: { id: OTHER.officer, name: 'Other Officer', role: 'DISTRICT_OFFICER', districtId: OTHER.district },
  });
});

beforeEach(async () => {
  await resetData();
});

afterAll(async () => {
  await resetData();
  await prisma.user.deleteMany({ where: { id: { in: [OTHER.centreUser, OTHER.officer] } } });
  await prisma.centre.deleteMany({ where: { id: OTHER.centre } });
  await prisma.district.deleteMany({ where: { id: OTHER.district } });
  await prisma.$disconnect();
});

describe('auth', () => {
  it('demo login sets a session and /me returns that user', async () => {
    const anika = await loginAs('u_anika');
    const me = await anika.get('/api/auth/me').expect(200);
    expect(me.body.id).toBe('u_anika');
    expect(me.body.role).toBe('CENTRE');
  });

  it('rejects a request with no cookie', async () => {
    await request(app).get('/api/auth/me').expect(401);
  });

  it('rejects a garbage cookie and a cookie signed with another secret', async () => {
    await request(app).get('/api/auth/me').set('Cookie', `${COOKIE_NAME}=garbage`).expect(401);
    const forged = jwt.sign(
      { id: 'u_farah', name: 'Farah', role: 'STATE', districtId: null, centreId: null },
      'wrong-secret',
    );
    await request(app).get('/api/auth/me').set('Cookie', `${COOKIE_NAME}=${forged}`).expect(401);
  });

  it('ignores identity supplied in headers', async () => {
    const anika = await loginAs('u_anika');
    const me = await anika.get('/api/auth/me').set('x-user-id', 'u_farah').expect(200);
    expect(me.body.id).toBe('u_anika');
  });

  it('demo login for an unknown user is 404', async () => {
    await request(app).post('/api/auth/demo-login').send({ userId: 'nobody' }).expect(404);
  });
});

describe('roles and scope', () => {
  it('an officer cannot create a batch (403)', async () => {
    const dev = await loginAs('u_dev');
    await dev.post('/api/batches').send({ courseName: 'Welding Basics' }).expect(403);
  });

  it('another centre cannot see Anika batch (404)', async () => {
    const anika = await loginAs('u_anika');
    const batch = await createBatch(anika);
    const other = await loginAs(OTHER.centreUser);
    await other.get(`/api/batches/${batch.id}`).expect(404);
    await uploadCsv(other, batch.id, makeCsv(goodRows(2))).expect(404);
    await other.post(`/api/batches/${batch.id}/submit`).expect(404);
  });

  it('officers never see DRAFT batches, and other districts never see submitted ones', async () => {
    const anika = await loginAs('u_anika');
    const batch = await createBatch(anika);

    const dev = await loginAs('u_dev');
    await dev.get(`/api/batches/${batch.id}`).expect(404);

    await uploadCsv(anika, batch.id, makeCsv(goodRows(3))).expect(201);
    await anika.post(`/api/batches/${batch.id}/submit`).expect(200);

    await dev.get(`/api/batches/${batch.id}`).expect(200);
    const list = await dev.get('/api/batches').expect(200);
    expect(list.body.batches.map((b: { id: string }) => b.id)).toContain(batch.id);

    const otherOfficer = await loginAs(OTHER.officer);
    await otherOfficer.get(`/api/batches/${batch.id}`).expect(404);
    const otherList = await otherOfficer.get('/api/batches').expect(200);
    expect(otherList.body.batches).toHaveLength(0);
  });
});

describe('upload (moment 1)', () => {
  it('rejects bad rows with row-level errors and saves nothing', async () => {
    const anika = await loginAs('u_anika');
    const batch = await createBatch(anika);

    const csv = makeCsv([
      ['Asha', '+919876510001', '80'],
      ['', '+919876510002', '70'], // row 3: missing name
      ['Ravi', '12345', '70'], // row 4: bad phone
      ['Meena', '+919876510001', '60'], // row 5: duplicate phone
      ['Kiran', '+919876510005', '150'], // row 6: score out of range
    ]);
    const res = await uploadCsv(anika, batch.id, csv).expect(422);

    expect(res.body.errors.map((e: { row: number; field: string }) => `${e.row}:${e.field}`)).toEqual([
      '3:name',
      '4:phone',
      '5:phone',
      '6:score',
    ]);
    expect(await prisma.candidate.count({ where: { batchId: batch.id } })).toBe(0);
  });

  it('rejects a file with a missing required column', async () => {
    const anika = await loginAs('u_anika');
    const batch = await createBatch(anika);
    const csv = makeCsv([['Asha', '+919876510001']], ['name', 'phone']);
    const res = await uploadCsv(anika, batch.id, csv).expect(422);
    expect(res.body.errors[0].field).toBe('score');
  });

  it('rejects unsupported file types', async () => {
    const anika = await loginAs('u_anika');
    const batch = await createBatch(anika);
    await uploadCsv(anika, batch.id, 'x', 'notes.txt').expect(400);
  });

  it('saves good rows, and a second upload replaces the first', async () => {
    const anika = await loginAs('u_anika');
    const batch = await createBatch(anika);

    await uploadCsv(anika, batch.id, makeCsv(goodRows(3))).expect(201);
    expect(await prisma.candidate.count({ where: { batchId: batch.id } })).toBe(3);

    await uploadCsv(anika, batch.id, makeCsv(goodRows(2))).expect(201);
    expect(await prisma.candidate.count({ where: { batchId: batch.id } })).toBe(2);
  });

  it('a failed re-upload leaves the earlier candidates untouched', async () => {
    const anika = await loginAs('u_anika');
    const batch = await createBatch(anika);
    await uploadCsv(anika, batch.id, makeCsv(goodRows(3))).expect(201);
    await uploadCsv(anika, batch.id, makeCsv([['', '+919876510001', '80']])).expect(422);
    expect(await prisma.candidate.count({ where: { batchId: batch.id } })).toBe(3);
  });
});

describe('submit', () => {
  it('60 candidates makes a big batch and writes one SUBMIT audit row', async () => {
    const anika = await loginAs('u_anika');
    const batch = await createBatch(anika);
    await uploadCsv(anika, batch.id, makeCsv(goodRows(60))).expect(201);

    const res = await anika.post(`/api/batches/${batch.id}/submit`).expect(200);
    expect(res.body.status).toBe('DISTRICT_REVIEW');
    expect(res.body.isBig).toBe(true);

    const audit = await prisma.auditLog.findMany({ where: { batchId: batch.id, action: 'SUBMIT' } });
    expect(audit).toHaveLength(1);
    expect(audit[0].actorId).toBe('u_anika');
  });

  it('4 candidates is not a big batch', async () => {
    const anika = await loginAs('u_anika');
    const batch = await createBatch(anika);
    await uploadCsv(anika, batch.id, makeCsv(goodRows(4))).expect(201);
    const res = await anika.post(`/api/batches/${batch.id}/submit`).expect(200);
    expect(res.body.isBig).toBe(false);
  });

  it('cannot submit an empty batch (422)', async () => {
    const anika = await loginAs('u_anika');
    const batch = await createBatch(anika);
    await anika.post(`/api/batches/${batch.id}/submit`).expect(422);
  });

  it('cannot upload after submit (409)', async () => {
    const anika = await loginAs('u_anika');
    const batch = await createBatch(anika);
    await uploadCsv(anika, batch.id, makeCsv(goodRows(3))).expect(201);
    await anika.post(`/api/batches/${batch.id}/submit`).expect(200);
    await uploadCsv(anika, batch.id, makeCsv(goodRows(2))).expect(409);
  });

  it('two simultaneous submits move the batch once', async () => {
    const anika = await loginAs('u_anika');
    const batch = await createBatch(anika);
    await uploadCsv(anika, batch.id, makeCsv(goodRows(3))).expect(201);

    const results = await Promise.all([
      anika.post(`/api/batches/${batch.id}/submit`),
      anika.post(`/api/batches/${batch.id}/submit`),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);

    const audit = await prisma.auditLog.findMany({ where: { batchId: batch.id, action: 'SUBMIT' } });
    expect(audit).toHaveLength(1);
  });
});