# CertiFlow

## Requirements note
The brief left numbers open. These are my decisions:
- Big batch: 50 or more candidates, decided at submit time. It gets an extra Quality review (Neha) after district.
- District approval: 2 distinct officers of the batch's district. Quality: 1. State: 1.
- One reject or send-back by a reviewer at the current stage stops the batch.
- Send-back voids earlier approvals: the batch gets a new round, old approvals stay in history, only current-round approvals count. Reason: the content changed, so old approvals no longer apply.
- Re-upload replaces all candidates of a DRAFT or SENT_BACK batch. Upload is all-or-nothing.
- One certificate per candidate (UNIQUE candidateId). Certificate numbers are PSM-<year>-<6-digit DB sequence> with a UNIQUE constraint.
- Stuck SLA: 48h in production, 120s in the demo (SLA_SECONDS). Escalation fires once per round.
- Out-of-scope batch access returns 404, so ids cannot be probed. Wrong role or wrong step returns 403.
- Public verify returns only masked name, course, issue date and status.

## Architecture
API (Express) and worker run from one image in two roles, with Postgres, Redis and a WhatsApp mock.
- Postgres row lock (SELECT ... FOR UPDATE) serialises concurrent approvals; a unique key on (batch, round, stage, officer) is the backstop.
- Transactional outbox: the final approval writes the batch.approved event in the same transaction as the status change, so a crash cannot strand an approved batch. The worker polls with FOR UPDATE SKIP LOCKED, so several workers are safe.
- BullMQ on Redis: issue and deliver queues, deterministic job ids, retries with exponential backoff (10 attempts for delivery). Chosen over Kafka because one broker I already run is enough.
- Idempotency: the WhatsApp call carries Idempotency-Key = certificate id, so a retry after a timeout does not send a second message.
- Redis also caches verify lookups for 60s; cancel deletes the key after commit.
- Download links are HMAC-signed and expire; each link opens only its own certificate.
- Escalation is one atomic UPDATE ... RETURNING, so two workers escalate a batch once.

## How the moments and never-rules are tested (npm test, 45 tests)
- Moment 1 bad rows, nothing saved: step3 upload tests.
- Moment 2 simultaneous approvals: step4 concurrency tests.
- Moment 3 60 candidates, one certificate each, 50% failing provider: step5 tests.
- Moment 4 cancel then verify: step6 cancel test.
- Moment 5 escalation once per round: step6 stuck-batch test.
- Moment 6 send-back and resubmit: step4 send-back test.
- Never rules: wrong role (403), cross-centre and cross-district (404), forged cookie (401), duplicate number (DB constraint test), cancelled shown valid, tampered download link (403).

## Demo access
POST /api/auth/demo-login {"userId":"u_anika"} sets a signed cookie. This is an intentional hole, enabled only when DEMO_MODE=true. Identity is never read from headers or body. Users: u_anika, u_dev, u_meera, u_kabir, u_neha, u_farah.

## AI usage
AI wrote most of the code. I verified it by running the test suite, the concurrency race tests, and an end-to-end script (samples/e2e-smoke.js), and by fixing the failures they exposed.

## Known limitations
- No React UI. I cut it deliberately: depth over breadth, and the time went to correctness and tests. Public verify pages are server-rendered.
- No live updates (SSE not built). A UI would poll.
- No dedicated stuck-batch panel: escalation is visible in the audit log and escalatedRound.
- A verify request racing a cancel can re-cache VALID for up to 60s [inferred].
- If Redis fails during cancel, a stale VALID answer lives at most 60s.
- No manual retry button for FAILED deliveries; re-running issuance re-queues them.
- Certificates are stored on a local volume, not S3.
- Next step: React app on this API, SSE, S3 with signed URLs.