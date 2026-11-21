import { createHmac, timingSafeEqual } from 'crypto';

function secret(): string {
  return process.env.LINK_SECRET ?? 'dev-only-change-me-too';
}

function sign(certificateId: string, expiresAt: number): string {
  return createHmac('sha256', secret()).update(`${certificateId}.${expiresAt}`).digest('hex');
}

export function buildDownloadUrl(certificateId: string, ttlSeconds = 7 * 24 * 60 * 60): string {
  const expiresAt = Math.floor(Date.now() / 1000) + ttlSeconds;
  const base = process.env.PUBLIC_BASE_URL ?? 'http://localhost:8080';
  return `${base}/api/download/${certificateId}?e=${expiresAt}&t=${sign(certificateId, expiresAt)}`;
}

export function verifyDownloadToken(certificateId: string, expiresAt: number, token: string): boolean {
  if (!Number.isInteger(expiresAt) || expiresAt < Math.floor(Date.now() / 1000)) return false;
  const expected = Buffer.from(sign(certificateId, expiresAt), 'hex');
  const given = Buffer.from(token, 'hex');
  if (given.length !== expected.length) return false;
  return timingSafeEqual(expected, given);
}