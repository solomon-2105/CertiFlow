# Deployment plan

## Load
100k users, 10k daily active. Peak: 500 batches approved in an hour = 30,000 PDFs and 30,000 WhatsApp messages, about 8 per second. Verification: thousands of lookups a day in bursts.

## Architecture
Browser -> CDN/load balancer -> API instances (stateless) -> Postgres (primary + read replica), Redis.
API writes batch.approved to the outbox in Postgres -> outbox poller -> BullMQ (Redis) -> issue workers -> deliver workers -> PDF to S3, message to WhatsApp provider. Verify reads Redis first, then Postgres.

## Hosting and why
- API and workers: containers on AWS ECS Fargate, because they scale by task count and are stateless.
- Postgres: managed RDS Multi-AZ, because decisions and audit data must survive failures.
- Redis: managed ElastiCache with persistence, for queues and cache.
- PDFs: S3 private bucket, served by short-lived pre-signed URLs.
- Public verify: behind CloudFront with rate limiting and WAF.

## Scaling
- Horizontal: API tasks, issue workers, deliver workers.
- Limits at peak: WhatsApp provider rate limit and Postgres write throughput, not PDF generation (8 PDFs/s is small for a few workers).
- Backlog: queue depth drives worker autoscaling; deliveries are idempotent so extra workers are safe; throttle sends to the provider limit.
- Verify: Redis cache absorbs bursts; read replica behind it.

## Failure handling
- Worker crash: BullMQ re-delivers the job; issuance and delivery are idempotent; the outbox row is only marked published after enqueue.
- Redis restart: AOF persistence; the outbox in Postgres re-publishes unprocessed events; verify falls back to Postgres.
- WhatsApp outage: retries with exponential backoff, then FAILED status and an alert; re-running issuance re-queues.
- Slow database: connection pool limits, statement timeouts, API returns 503 rather than queueing unbounded work, verify served from cache.

## Certificate storage and access
Private S3 bucket, encryption at rest, pre-signed URLs that expire (the app already signs and expires download links). No public listing.

## Monitoring and alerting
Structured JSON logs with request ids; metrics: queue depth and age, delivery failure rate, outbox lag, API p95, DB connections. Alerts: queue age above 10 min, FAILED deliveries above 1%, outbox lag, 5xx rate, escalations.

## Rough monthly cost (assumption, not measured)
Fargate API + workers ~ $150, RDS ~ $200, ElastiCache ~ $50, S3 + CloudFront ~ $30, WhatsApp provider fees dominate: ~8,000 certificates a month at provider per-message pricing. Trade-off: managed services cost more than self-hosting but remove operations work.