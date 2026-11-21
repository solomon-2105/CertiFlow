import { Router } from 'express';
import { z } from 'zod';
import { currentUser, requireAuth, requireRole } from '../lib/auth';
import { prisma } from '../lib/db';
import { wrap } from '../lib/errors';
import { cancelCertificate } from '../services/verify';

const router = Router();
router.use(requireAuth, requireRole('STATE'));

const cancelSchema = z.object({ reason: z.string().trim().min(3).max(500) });

router.get(
  '/',
  wrap(async (req, res) => {
    const batchId = typeof req.query.batchId === 'string' ? req.query.batchId : undefined;
    const number = typeof req.query.number === 'string' ? req.query.number : undefined;
    const certificates = await prisma.certificate.findMany({
      where: { ...(batchId ? { batchId } : {}), ...(number ? { number } : {}) },
      orderBy: { seq: 'asc' },
      take: 200,
      select: {
        id: true,
        number: true,
        status: true,
        batchId: true,
        issuedAt: true,
        candidate: { select: { name: true } },
      },
    });
    res.json({ certificates });
  }),
);

router.post(
  '/:id/cancel',
  wrap(async (req, res) => {
    const { reason } = cancelSchema.parse(req.body);
    const result = await cancelCertificate(currentUser(req), req.params.id, reason, req.requestId);
    res.json(result);
  }),
);

export default router;