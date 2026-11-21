import { randomUUID } from 'crypto';
import cookieParser from 'cookie-parser';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import helmet from 'helmet';
import multer from 'multer';
import { ZodError } from 'zod';
import { HttpError } from './lib/errors';
import { logger } from './lib/logger';
import authRoutes from './routes/auth';
import batchRoutes from './routes/batches';
import certificateRoutes from './routes/certificates';
import { pagesRouter, publicApiRouter } from './routes/public';

export const app = express();

app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(helmet());
app.use(express.json({ limit: '100kb' }));
app.use(cookieParser());

app.use((req, res, next) => {
  req.requestId = randomUUID();
  res.setHeader('X-Request-Id', req.requestId);
  next();
});

app.get('/health', (_req, res) => {
  res.json({ ok: true });
});
app.get('/api/health', (_req, res) => {
  res.json({ ok: true });
});

app.use('/api/auth', authRoutes);
app.use('/api/batches', batchRoutes);
app.use('/api/certificates', certificateRoutes);
app.use('/api', publicApiRouter);
app.use(pagesRouter);

app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'not_found' });
});
// Error handler: must keep all four parameters or Express will not treat it as one.
app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof HttpError) {
    res.status(err.status).json({ error: err.code });
    return;
  }
  if (err instanceof ZodError) {
    res.status(400).json({ error: 'invalid_input', details: err.issues });
    return;
  }
  if (err instanceof multer.MulterError) {
    const status = err.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
    res.status(status).json({ error: 'upload_error', code: err.code });
    return;
  }
  const e = err as { type?: string };
  if (e?.type === 'entity.parse.failed') {
    res.status(400).json({ error: 'invalid_json' });
    return;
  }
  if (e?.type === 'entity.too.large') {
    res.status(413).json({ error: 'payload_too_large' });
    return;
  }
  logger.error({ err, requestId: req.requestId }, 'unhandled error');
  res.status(500).json({ error: 'internal_error' });
});