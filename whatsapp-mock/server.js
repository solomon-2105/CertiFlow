const express = require('express');
const crypto = require('crypto');

const app = express();
app.use(express.json());

const config = {
  failRate: Number(process.env.FAIL_RATE ?? 0.3),
  timeoutRate: Number(process.env.TIMEOUT_RATE ?? 0.1),
  timeoutMs: Number(process.env.TIMEOUT_MS ?? 10000),
};
const messages = new Map(); // idempotency key -> messageId

const validRate = (v) => typeof v === 'number' && v >= 0 && v <= 1;

app.get('/health', (_req, res) => res.json({ ok: true }));
app.get('/config', (_req, res) => res.json(config));
app.post('/config', (req, res) => {
  const { failRate, timeoutRate } = req.body ?? {};
  if (validRate(failRate)) config.failRate = failRate;
  if (validRate(timeoutRate)) config.timeoutRate = timeoutRate;
  res.json(config);
});
app.get('/stats', (_req, res) => res.json({ uniqueMessages: messages.size }));

app.post('/messages', (req, res) => {
  const key = req.get('Idempotency-Key');
  if (!key) return res.status(400).json({ error: 'missing_idempotency_key' });

  if (messages.has(key)) {
    return res.json({ messageId: messages.get(key), duplicate: true });
  }

  const roll = Math.random();
  if (roll < config.failRate) {
    return res.status(500).json({ error: 'provider_error' });
  }

  const messageId = 'wamid_' + crypto.randomUUID();
  messages.set(key, messageId);

  if (roll < config.failRate + config.timeoutRate) {
    // Message is recorded as delivered, but the response arrives too late for the caller.
    setTimeout(() => res.json({ messageId }), config.timeoutMs);
    return;
  }
  res.json({ messageId });
});

app.listen(5000, () => console.log('whatsapp-mock listening on 5000'));