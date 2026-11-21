process.env.DATABASE_URL ??= 'postgresql://certiflow:certiflow@localhost:5433/certiflow';
process.env.JWT_SECRET ??= 'dev-only-change-me';
process.env.DEMO_MODE ??= 'true';
process.env.BIG_BATCH_THRESHOLD ??= '50';
process.env.LOG_LEVEL ??= 'silent';