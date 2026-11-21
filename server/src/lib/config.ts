export const config = {
  jwtSecret: process.env.JWT_SECRET ?? 'dev-only-change-me',
  demoMode: process.env.DEMO_MODE === 'true',
  bigBatchThreshold: Number(process.env.BIG_BATCH_THRESHOLD ?? 50),
};