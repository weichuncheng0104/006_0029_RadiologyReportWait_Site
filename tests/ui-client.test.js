import { test } from 'node:test';
import assert from 'node:assert/strict';
import { saveBody, requestAdmin, requestBoard, makeOperation } from '../ui-client.js';

test('save emits only the aggregate whitelist including category keys', () => {
  const weeksById = { ct: 3, xray: 4 };
  const values = { ct: 1, xray: 2, injected: 'PRIVATE' };
  const ris = {
    capturedAt: '2026-12-26T01:00:12Z', captureDate: '2026-12-25',
    records: [{ items: ['PRIVATE'] }], fileTime: 'PRIVATE',
    result: { days: values, counts: values, done: values, pendingTotal: 1,
      examStart: '2026-12-23', examEnd: '2026-12-24', matched: { ct: 'PRIVATE' }, unclassified: { PRIVATE: 1 } },
  };
  const body = saveBody(weeksById, 7, ris);
  const cats = { ct: 1, xray: 2 };
  assert.deepEqual(body, { weeksById, version: 7, ris: {
    capturedAt: ris.capturedAt, captureDate: ris.captureDate, records: 1,
    result: { days: cats, counts: cats, done: cats, pendingTotal: 1, examStart: '2026-12-23', examEnd: '2026-12-24' },
  } });
  assert.equal(saveBody(weeksById, 7, null).ris, null);
});

test('same operation can be retried without reusing an ID for a different body', () => {
  const next = makeOperation();
  const body = saveBody({ ct: 3 }, 2, null);
  const first = next(body);
  assert.match(first.operationId, /^[a-f0-9-]{36}$/);
  assert.equal(next({ ...body }).operationId, first.operationId);
  assert.notEqual(next({ ...body, version: 3 }).operationId, first.operationId);
  assert.notEqual(makeOperation()(body).operationId, first.operationId);
});

test('anonymous board read and authenticated requests use separate credentials and reject redirects', async () => {
  const calls = [];
  const send = async (url, init) => { calls.push({ url, ...init }); return Response.json({ ok: true }); };
  await requestBoard(send);
  await requestAdmin('state', undefined, send);
  await requestAdmin('save', { version: 1 }, send);
  assert.equal(calls[0].url, 'https://rrw-upload-api.vercel.app/board');
  assert.equal(calls[0].credentials, 'omit');
  assert.equal(calls[1].url, '/manage/state');
  assert.equal(calls[1].credentials, 'same-origin');
  assert.equal(calls[2].method, 'POST');
  assert.equal(calls[2].headers['X-RRW-Admin'], '1');
  assert.equal(calls[2].headers['Content-Type'], 'application/json');
  assert.deepEqual(JSON.parse(calls[2].body), { version: 1 });
  for (const init of calls) {
    assert.equal(init.cache, 'no-store');
    assert.equal(init.redirect, 'error');
  }
});

test('private error payloads are never echoed', async () => {
  for (const status of [401, 403, 409, 429, 502]) {
    await assert.rejects(requestAdmin('state', undefined, async () => new Response('PRIVATE', { status })),
      (e) => e.status === status && !e.message.includes('PRIVATE'));
  }
});
