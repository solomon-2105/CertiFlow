import { Queue, Worker } from 'bullmq';
import { prisma } from './lib/db';
import { logger } from './lib/logger';
import { redisConnection } from './lib/redis';
import { deliverCertificate, issueBatch } from './services/issuance';
import { pollOutboxOnce } from './services/outbox';
import { escalateStuckBatches } from './services/escalation';

const connection = redisConnection();
const issueQueue = new Queue('issue', { connection });
const deliverQueue = new Queue('deliver', { connection });

const DELIVER_ATTEMPTS = 10;

async function enqueueDeliveries(certificateIds: string[]): Promise<void> {
  if (certificateIds.length === 0) return;
  await deliverQueue.addBulk(
    certificateIds.map((id) => ({
      name: 'deliver',
      data: { certificateId: id },
      opts: {
        jobId: `deliver-${id}`,
        attempts: DELIVER_ATTEMPTS,
        backoff: { type: 'exponential', delay: 1000 },
        removeOnComplete: { age: 3600 },
        removeOnFail: false,
      },
    })),
  );
}

const issueWorker = new Worker(
  'issue',
  async (job) => {
    if (job.name !== 'batch.approved') return;
    const ids = await issueBatch(job.data.batchId as string);
    await enqueueDeliveries(ids);
    logger.info({ batchId: job.data.batchId, deliveries: ids.length }, 'batch issued');
  },
  { connection, concurrency: 2 },
);

const deliverWorker = new Worker(
  'deliver',
  async (job) => {
    const isFinal = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
    await deliverCertificate(job.data.certificateId as string, isFinal);
  },
  { connection, concurrency: 5 },
);

issueWorker.on('failed', (job, err) => logger.error({ jobId: job?.id, err: err.message }, 'issue job failed'));
deliverWorker.on('failed', (job, err) =>
  logger.warn({ jobId: job?.id, attempt: job?.attemptsMade, err: err.message }, 'deliver attempt failed'),
);

let stopping = false;

async function pollLoop(): Promise<void> {
  while (!stopping) {
    try {
      await pollOutboxOnce(async (topic, payload, jobId) => {
        await issueQueue.add(topic, payload as object, {
          jobId,
          attempts: 5,
          backoff: { type: 'exponential', delay: 1000 },
          removeOnComplete: { age: 3600 },
          removeOnFail: false,
        });
      });
    } catch (err) {
      logger.error({ err }, 'outbox poll failed');
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}

async function shutdown(): Promise<void> {
  stopping = true;
  await Promise.allSettled([issueWorker.close(), deliverWorker.close(), issueQueue.close(), deliverQueue.close()]);
  await prisma.$disconnect();
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

logger.info('worker started');
void pollLoop();

const SLA_SECONDS = Number(process.env.SLA_SECONDS ?? 120);

async function escalationLoop(): Promise<void> {
  while (!stopping) {
    try {
      const ids = await escalateStuckBatches(SLA_SECONDS);
      if (ids.length > 0) logger.warn({ batchIds: ids }, 'batches escalated');
    } catch (err) {
      logger.error({ err }, 'escalation failed');
    }
    await new Promise((resolve) => setTimeout(resolve, 30_000));
  }
}
void escalationLoop();