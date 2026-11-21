import fs from 'fs';
import path from 'path';
import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { prisma } from '../lib/db';
import { HttpError, wrap } from '../lib/errors';
import { verifyDownloadToken } from '../lib/links';
import { certDir } from '../services/pdf';
import { verifyCertificate } from '../services/verify';

const limiter = rateLimit({
  windowMs: 60_000,
  limit: process.env.NODE_ENV === 'test' ? 100_000 : 60,
  standardHeaders: true,
  legacyHeaders: false,
});

// Mounted at /api. Rate limit is per route so it never touches the authenticated routes.
export const publicApiRouter = Router();

publicApiRouter.get(
  '/verify/:number',
  limiter,
  wrap(async (req, res) => {
    const result = await verifyCertificate(req.params.number);
    res.status(result.status === 'NOT_FOUND' ? 404 : 200).json(result);
  }),
);

// Signed, expiring link: the HMAC covers certificate id + expiry, so a link opens only its own certificate.
publicApiRouter.get(
  '/download/:id',
  limiter,
  wrap(async (req, res) => {
    const expiresAt = Number(req.query.e);
    const token = typeof req.query.t === 'string' ? req.query.t : '';
    if (!verifyDownloadToken(req.params.id, expiresAt, token)) throw new HttpError(403, 'invalid_link');

    const cert = await prisma.certificate.findUnique({ where: { id: req.params.id } });
    if (!cert || !cert.number || cert.status !== 'VALID') throw new HttpError(404, 'not_found');

    const file = path.resolve(certDir(), `${cert.number}.pdf`);
    if (!fs.existsSync(file)) throw new HttpError(404, 'not_ready');

    res.type('application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${cert.number}.pdf"`);
    res.sendFile(file);
  }),
);

// Minimal server-rendered pages (no client JavaScript, so the default helmet CSP is fine).
const ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => ESC[c]);

const page = (body: string): string =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>CertiFlow</title><style>body{font-family:system-ui,sans-serif;max-width:560px;margin:48px auto;padding:0 16px}input{padding:8px;width:70%}button{padding:8px 14px}.badge{font-size:40px;font-weight:700;padding:16px;border-radius:8px;color:#fff;text-align:center}</style></head><body>${body}</body></html>`;

export const pagesRouter = Router();

pagesRouter.get('/', (_req, res) => {
  res.type('html').send(
    page(
      '<h1>CertiFlow</h1><p>Verify a certificate</p><form action="/verify" method="get"><input name="number" placeholder="PSM-2026-000001" required> <button>Verify</button></form>',
    ),
  );
});

pagesRouter.get('/verify', limiter, (req, res) => {
  const n = typeof req.query.number === 'string' ? req.query.number.trim() : '';
  res.redirect(n ? `/verify/${encodeURIComponent(n)}` : '/');
});

pagesRouter.get(
  '/verify/:number',
  limiter,
  wrap(async (req, res) => {
    const r = await verifyCertificate(req.params.number);
    const label = r.status === 'VALID' ? 'VALID' : r.status === 'CANCELLED' ? 'REVOKED' : 'NOT FOUND';
    const color = r.status === 'VALID' ? '#1a7f37' : r.status === 'CANCELLED' ? '#cf222e' : '#6e7781';
    const details =
      r.status === 'NOT_FOUND'
        ? '<p>No certificate with this number exists.</p>'
        : `<p>Name: ${esc(r.maskedName ?? '')}</p><p>Course: ${esc(r.course ?? '')}</p><p>Issued: ${esc(r.issuedAt ?? '')}</p>`;
    res
      .status(r.status === 'NOT_FOUND' ? 404 : 200)
      .type('html')
      .send(
        page(
          `<h1>Certificate ${esc(req.params.number)}</h1><div class="badge" style="background:${color}">${label}</div>${details}<p><a href="/">Check another</a></p>`,
        ),
      );
  }),
);