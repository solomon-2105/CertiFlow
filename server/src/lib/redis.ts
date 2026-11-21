import type { ConnectionOptions } from 'bullmq';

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