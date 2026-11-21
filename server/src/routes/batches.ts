import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { currentUser, requireAuth, requireRole } from '../lib/auth';
import { prisma } from '../lib/db';
import { HttpError, wrap } from '../lib/errors';
import { approveBatch, rejectBatch, sendBackBatch } from '../services/approvals';
import { createBatch, getScopedBatch, replaceCandidates, scopeWhere, submitBatch } from '../services/batches';
import { parseUpload } from '../services/upload';

const router = Router();
router.use(requireAuth);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2 * 1024 * 1024, files: 1 },
});

const createSchema = z.object({ courseName: z.string().trim().min(2).max(120) });
const reasonSchema = z.object({ reason: z.string().trim().min(3).max(500) });
const reviewers = requireRole('DISTRICT_OFFICER', 'QUALITY', 'STATE');

router.post(
  '/',
  requireRole('CENTRE'),
  wrap(async (req, res) => {
    const { courseName } = createSchema.parse(req.body);
    const batch = await createBatch(currentUser(req), courseName, req.requestId);
    res.status(201).json(batch);
  }),
);

router.get(
  '/',
  wrap(async (req, res) => {
    const batches = await prisma.batch.findMany({
      where: scopeWhere(currentUser(req)),
      orderBy: { createdAt: 'desc' },
      take: 200,
      include: { _count: { select: { candidates: true } } },
    });
    res.json({ batches });
  }),
);

router.get(
  '/:id',
  wrap(async (req, res) => {
    const batch = await getScopedBatch(currentUser(req), req.params.id);
    const deliveryScope = { certificate: { batchId: batch.id } };
    const [candidates, approvals, audit, deliveryGroups, attemptSum] = await Promise.all([
      prisma.candidate.findMany({ where: { batchId: batch.id }, orderBy: { name: 'asc' } }),
      prisma.approval.findMany({ where: { batchId: batch.id }, orderBy: { createdAt: 'asc' } }),
      prisma.auditLog.findMany({ where: { batchId: batch.id }, orderBy: { id: 'asc' } }),
      prisma.delivery.groupBy({ by: ['status'], where: deliveryScope, _count: { _all: true } }),
      prisma.delivery.aggregate({ where: deliveryScope, _sum: { attempts: true } }),
    ]);
    const delivery = { SENT: 0, PENDING: 0, FAILED: 0, attempts: attemptSum._sum.attempts ?? 0 };
    for (const g of deliveryGroups) delivery[g.status] = g._count._all;
    res.json({
      batch,
      candidates,
      approvals,
      // BigInt cannot be serialised to JSON, so ids go out as strings.
      audit: audit.map((a) => ({ ...a, id: a.id.toString() })),
      delivery,
    });
  }),
);
router.post(
  '/:id/candidates',
  requireRole('CENTRE'),
  upload.single('file'),
  wrap(async (req, res) => {
    const actor = currentUser(req);
    await getScopedBatch(actor, req.params.id); // 404 before any parsing work
    if (!req.file) throw new HttpError(400, 'file_required');

    const parsed = await parseUpload(req.file.originalname, req.file.buffer);
    if (parsed === null) throw new HttpError(400, 'unsupported_file_type');
    if (parsed.errors.length > 0) {
      res.status(422).json({ error: 'validation_failed', errors: parsed.errors });
      return;
    }

    const result = await replaceCandidates(actor, req.params.id, parsed.rows, req.requestId);
    res.status(201).json(result);
  }),
);

router.post(
  '/:id/submit',
  requireRole('CENTRE'),
  wrap(async (req, res) => {
    const result = await submitBatch(currentUser(req), req.params.id, req.requestId);
    res.json(result);
  }),
);

router.post(
  '/:id/approve',
  reviewers,
  wrap(async (req, res) => {
    const result = await approveBatch(currentUser(req), req.params.id, req.requestId);
    res.json(result);
  }),
);

router.post(
  '/:id/reject',
  reviewers,
  wrap(async (req, res) => {
    const { reason } = reasonSchema.parse(req.body);
    const result = await rejectBatch(currentUser(req), req.params.id, reason, req.requestId);
    res.json(result);
  }),
);

router.get(
  '/:id',
  wrap(async (req, res) => {
    const batch = await getScopedBatch(currentUser(req), req.params.id);
    const deliveryScope = { certificate: { batchId: batch.id } };
    const [candidates, approvals, audit, deliveryGroups, attemptSum] = await Promise.all([
      prisma.candidate.findMany({ where: { batchId: batch.id }, orderBy: { name: 'asc' } }),
      prisma.approval.findMany({ where: { batchId: batch.id }, orderBy: { createdAt: 'asc' } }),
      prisma.auditLog.findMany({ where: { batchId: batch.id }, orderBy: { id: 'asc' } }),
      prisma.delivery.groupBy({ by: ['status'], where: deliveryScope, _count: { _all: true } }),
      prisma.delivery.aggregate({ where: deliveryScope, _sum: { attempts: true } }),
    ]);
    const delivery = { SENT: 0, PENDING: 0, FAILED: 0, attempts: attemptSum._sum.attempts ?? 0 };
    for (const g of deliveryGroups) delivery[g.status] = g._count._all;
    res.json({
      batch,
      candidates,
      approvals,
      // BigInt cannot be serialised to JSON, so ids go out as strings.
      audit: audit.map((a) => ({ ...a, id: a.id.toString() })),
      delivery,
    });
  }),
);

router.post(
  '/:id/send-back',
  reviewers,
  wrap(async (req, res) => {
    const { reason } = reasonSchema.parse(req.body);
    const result = await sendBackBatch(currentUser(req), req.params.id, reason, req.requestId);
    res.json(result);
  }),
);
export default router;