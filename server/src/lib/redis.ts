import Redis from 'ioredis';
import type { ConnectionOptions } from 'bullmq';
import { logger } from './logger';

// Plain options (not an ioredis instance) so BullMQ uses its own bundled ioredis without type conflicts.
export function redisConnection(): ConnectionOptions {
  const u = new URL(process.env.REDIS_URL ?? 'redis://localhost:6379');
  return {
    host: u.hostname,
    port: Number(u.port || 6379),
    password: u.password || undefined,
    maxRetriesPerRequest: null,
  };
}

// Shared client for the verify cache. Cache failures must never break verification.
let client: Redis | null = null;

export function cache(): Redis {
  if (!client) {
    client = new Redis(process.env.REDIS_URL ?? 'redis://localhost:6379', { maxRetriesPerRequest: 1 });
    client.on('error', (err) => logger.warn({ err: err.message }, 'cache connection error'));
  }
  return client;
}

export async function closeCache(): Promise<void> {
  if (client) {
    await client.quit().catch(() => undefined);
    client = null;
  }
}