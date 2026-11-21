import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { COOKIE_NAME, currentUser, requireAuth, signSession } from '../lib/auth';
import { config } from '../lib/config';
import { prisma } from '../lib/db';
import { HttpError, wrap } from '../lib/errors';

const router = Router();

router.use(
  rateLimit({
    windowMs: 60_000,
    limit: process.env.NODE_ENV === 'test' ? 100_000 : 100,
    standardHeaders: true,
    legacyHeaders: false,
  }),
);
const loginSchema = z.object({ userId: z.string().min(1).max(64) });

// INTENTIONAL, FLAG-GATED DEMO HOLE: lets reviewers switch persona. Disabled unless DEMO_MODE=true.
router.get(
  '/personas',
  wrap(async (_req, res) => {
    if (!config.demoMode) throw new HttpError(404, 'not_found');
    const users = await prisma.user.findMany({
      where: { id: { startsWith: 'u_' } },
      select: { id: true, name: true, role: true },
      orderBy: { id: 'asc' },
    });
    res.json({ personas: users });
  }),
);

router.post(
  '/demo-login',
  wrap(async (req, res) => {
    if (!config.demoMode) throw new HttpError(404, 'not_found');
    const { userId } = loginSchema.parse(req.body);
    const user = await prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new HttpError(404, 'unknown_user');

    const actor = {
      id: user.id,
      name: user.name,
      role: user.role,
      districtId: user.districtId,
      centreId: user.centreId,
    };
    res.cookie(COOKIE_NAME, signSession(actor), {
      httpOnly: true,
      sameSite: 'lax',
      secure: false, // local demo runs on http; set true behind HTTPS in production
      maxAge: 8 * 60 * 60 * 1000,
      path: '/',
    });
    res.json(actor);
  }),
);

router.get('/me', requireAuth, (req, res) => {
  res.json(currentUser(req));
});

router.post('/logout', (_req, res) => {
  res.clearCookie(COOKIE_NAME, { path: '/' });
  res.json({ ok: true });
});

export default router;