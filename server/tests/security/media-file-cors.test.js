// =============================================================================
// Public media-library files are loaded with <img src="/api/website/media/file/...">.
// Browsers send no Origin on that request. In production the CORS delegate
// used to answer 403 "CORS: Origin header required", so sponsor logos and
// other library images failed on staging (local storage). Production R2
// URLs never hit this route.
//
// The exemption is GET and HEAD of /api/website/media/file/<key> only.
// A disallowed Origin is still rejected. Other methods on that path, and
// every other route, still require an allowlisted Origin in production.
// The dev-proxy exemption (NODE_ENV !== 'production') is unchanged.
//
// This boots a tiny Express app with the same delegate index.js mounts.
// It does not load .env and does not open a database.
//
// Run:  node server/tests/security/media-file-cors.test.js
// =============================================================================
const fs = require('fs');
const path = require('path');
const express = require('express');
const cors = require('cors');
const request = require('supertest');
const { createCorsDelegate } = require('../../src/corsOrigin');
const errorHandler = require('../../src/middleware/errorHandler');

const ALLOWED = 'http://localhost:5220';
const FILE_PATH = '/api/website/media/file/media/library/2020-01-01/0123456789abcdef0123456789abcdef01234567.png';

function buildApp(nodeEnv) {
  const app = express();
  app.use(cors(createCorsDelegate({ allowedOrigins: [ALLOWED], nodeEnv })));
  app.get('/api/health', (_req, res) => res.json({ status: 'ok' }));
  app.get('/api/roles', (_req, res) => res.json({ ok: true }));
  app.get('/api/website/media', (_req, res) => res.json([]));
  app.post('/api/payments/webhook/authnet', (_req, res) => res.status(400).json({ error: 'bad signature' }));
  app.get('/api/website/media/file/*', (_req, res) => res.type('image/png').send('img'));
  app.post('/api/website/media/file/*', (_req, res) => res.status(201).json({ ok: true }));
  app.use(errorHandler);
  return app;
}

function isCorsReject(res) {
  return res.status === 403 && /CORS/.test(res.body?.error || '');
}

let pass = 0;
let fail = 0;
async function check(name, fn) {
  try {
    await fn();
    console.log(`  PASS  ${name}`);
    pass++;
  } catch (e) {
    console.log(`  FAIL  ${name}\n        ${e.message}`);
    fail++;
  }
}

(async () => {
  console.log('== media file CORS (GET/HEAD, that path only) ==');
  const prod = buildApp('production');
  const dev = buildApp('development');

  await check('index.js mounts the shared delegate', async () => {
    const src = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'index.js'), 'utf8');
    if (!src.includes('createCorsDelegate(')) {
      throw new Error('server/src/index.js does not call createCorsDelegate');
    }
  });

  await check('production GET of a media file with NO Origin is not a CORS 403', async () => {
    const res = await request(prod).get(FILE_PATH);
    if (isCorsReject(res)) throw new Error(res.body.error);
    if (res.status !== 200) throw new Error(`expected 200, got ${res.status}`);
  });

  await check('production HEAD of a media file with NO Origin is not a CORS 403', async () => {
    const res = await request(prod).head(FILE_PATH);
    if (isCorsReject(res)) throw new Error('HEAD was rejected by CORS');
    if (res.status !== 200) throw new Error(`expected 200, got ${res.status}`);
  });

  await check('production GET of a media file with an allowlisted Origin still works', async () => {
    const res = await request(prod).get(FILE_PATH).set('Origin', ALLOWED);
    if (isCorsReject(res)) throw new Error(res.body.error);
    if (res.status !== 200) throw new Error(`expected 200, got ${res.status}`);
  });

  await check('production GET of a media file with a DISALLOWED Origin is still 403', async () => {
    const res = await request(prod).get(FILE_PATH).set('Origin', 'https://evil.example.com');
    if (res.status !== 403) throw new Error(`expected 403, got ${res.status}`);
  });

  await check('production POST of a media file with NO Origin is still rejected', async () => {
    const res = await request(prod).post(FILE_PATH).send({});
    if (!isCorsReject(res)) throw new Error(`expected CORS 403, got ${res.status}: ${JSON.stringify(res.body)}`);
  });

  await check('production OPTIONS of a media file with NO Origin is still rejected', async () => {
    const res = await request(prod).options(FILE_PATH);
    if (!isCorsReject(res)) throw new Error(`expected CORS 403, got ${res.status}: ${JSON.stringify(res.body)}`);
  });

  await check('production GET /api/website/media (the library list) with NO Origin is still rejected', async () => {
    const res = await request(prod).get('/api/website/media');
    if (!isCorsReject(res)) throw new Error(`expected CORS 403, got ${res.status}: ${JSON.stringify(res.body)}`);
  });

  await check('production GET of /api/website/media/file with no key is still rejected', async () => {
    const bare = await request(prod).get('/api/website/media/file');
    const slash = await request(prod).get('/api/website/media/file/');
    if (!isCorsReject(bare)) throw new Error(`bare path was not rejected: ${bare.status}`);
    if (!isCorsReject(slash)) throw new Error(`trailing-slash path was not rejected: ${slash.status}`);
  });

  await check('production GET /api/roles with NO Origin is still rejected', async () => {
    const res = await request(prod).get('/api/roles');
    if (!isCorsReject(res)) throw new Error(`expected CORS 403, got ${res.status}: ${JSON.stringify(res.body)}`);
  });

  await check('production /api/health and webhook paths still allow a missing Origin', async () => {
    const health = await request(prod).get('/api/health');
    const hook = await request(prod).post('/api/payments/webhook/authnet');
    if (health.status !== 200) throw new Error(`health ${health.status}`);
    if (isCorsReject(hook)) throw new Error('webhook was rejected by CORS');
  });

  await check('development GET /api/roles with NO Origin is still allowed (Vite proxy)', async () => {
    const res = await request(dev).get('/api/roles');
    if (isCorsReject(res)) throw new Error(res.body.error);
    if (res.status !== 200) throw new Error(`expected 200, got ${res.status}`);
  });

  console.log(`\n${pass}/${pass + fail} passed`);
  process.exit(fail ? 1 : 0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
