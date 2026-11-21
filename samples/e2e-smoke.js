const fs = require('fs');
const path = require('path');

const BASE = process.env.API ?? 'http://localhost:4000/api';

async function login(userId) {
  const res = await fetch(`${BASE}/auth/demo-login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ userId }),
  });
  if (!res.ok) throw new Error(`login ${userId} failed: ${res.status}`);
  return res.headers.getSetCookie()[0].split(';')[0];
}

async function call(cookie, method, url, body) {
  const isForm = body instanceof FormData;
  const res = await fetch(`${BASE}${url}`, {
    method,
    headers: { Cookie: cookie, ...(body && !isForm ? { 'Content-Type': 'application/json' } : {}) },
    body: isForm ? body : body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${method} ${url} -> ${res.status} ${JSON.stringify(json)}`);
  return json;
}

(async () => {
  const anika = await login('u_anika');
  const batch = await call(anika, 'POST', '/batches', { courseName: 'Welding Basics' });

  const form = new FormData();
  const buf = fs.readFileSync(path.join(__dirname, 'good-60.csv'));
  form.append('file', new Blob([buf], { type: 'text/csv' }), 'good-60.csv');
  await call(anika, 'POST', `/batches/${batch.id}/candidates`, form);
  await call(anika, 'POST', `/batches/${batch.id}/submit`);

  for (const user of ['u_dev', 'u_meera', 'u_neha', 'u_farah']) {
    const cookie = await login(user);
    const r = await call(cookie, 'POST', `/batches/${batch.id}/approve`);
    console.log(user, '->', r.status);
  }

  const farah = await login('u_farah');
  const start = Date.now();
  while (Date.now() - start < 120000) {
    const d = await call(farah, 'GET', `/batches/${batch.id}`);
    console.log(d.batch.status, JSON.stringify(d.delivery));
    if (d.delivery && d.delivery.SENT === 60) {
      console.log('DONE: 60 of 60 delivered');
      return;
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  console.log('TIMEOUT: not all delivered');
})().catch((e) => {
  console.error(e.message);
  process.exit(1);
});