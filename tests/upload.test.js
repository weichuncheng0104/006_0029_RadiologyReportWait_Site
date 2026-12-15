import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  UPLOAD_SCHEMA, UPLOAD_COLUMNS, UploadFormatError, parseUploadJson, parseRisJson,
  computeActual, shouldReplaceActual, mergeForSave, buildNextData, validateData,
} from '../core.js';

// Synthetic data only.
const NOW = new Date('2026-12-15T01:00:00.000Z');
const BASE_ROWS = [
  ['2026/11/03 08:12:00', '檢查畢 已發送', 'CHEST PA\nKUB'],
  ['2026/11/04 09:00:00', '檢查畢 尚未處理', '腹部超音波'],
  ['2026/11/05', '檢查畢 編輯中', 'MRI L-SPINE'],
];
function mk(over = {}) {
  const rows = over.rows ?? BASE_ROWS.map((r) => [...r]);
  return {
    schema: UPLOAD_SCHEMA,
    captured_at: '2026-12-15T00:42:10.840Z',
    query: { 起迄日期: '2026/11/03~2026/12/15', 醫師: '--All--', 狀態: '--All--', 檢查別: '--All--' },
    columns: [...UPLOAD_COLUMNS],
    reported_total: rows.length, harvested: rows.length, rows, warnings: [],
    ...over,
  };
}
function reasonOf(obj, now = NOW) {
  try { parseUploadJson(obj, now); } catch (e) {
    assert.ok(e instanceof UploadFormatError); return e.reason;
  }
  return null;
}

test('constants are exact', () => {
  assert.equal(UPLOAD_SCHEMA, 'rrw-upload/1');
  assert.deepEqual(UPLOAD_COLUMNS, ['檢查日', '狀態', '檢查項目']);
});

test('parseUploadJson accepts valid payload', () => {
  const r = parseUploadJson(mk(), NOW);
  assert.equal(r.records.length, 3);
  assert.deepEqual(r.records[0].items, ['CHEST PA', 'KUB']);
  assert.equal(r.records[0].examDate, '2026-11-03');
  assert.equal(r.capturedAt.toISOString(), '2026-12-15T00:42:10.840Z');
});

const REJECTS = [
  ['schema', () => mk({ schema: 'x' })],
  ['columns', () => mk({ columns: ['檢查日', '狀態', '檢查項目', '病歷號'] })],
  ['columns', () => mk({ columns: ['檢查日', '狀態'] })],
  ['columns', () => mk({ columns: ['狀態', '檢查日', '檢查項目'] })],
  ['count_mismatch', () => mk({ harvested: 2 })],
  ['count_mismatch', () => mk({ reported_total: 5 })],
  ['row_format', () => mk({ rows: [['2026-11-03 08:12:00', '檢查畢 已發送', 'CHEST PA']] })],
  ['row_format', () => mk({ rows: [['2026/02/30', '檢查畢 已發送', 'CHEST PA']] })],
  ['warnings', () => mk({ warnings: ['w'] })],
  ['captured_at', () => mk({ captured_at: '2026-12-15T00:42:10.840' })],
  ['captured_at', () => mk({ captured_at: '2026-12-15T01:06:00.000Z' })],
  ['query_range', () => mk({ query: { 起迄日期: '2026/11/04~2026/12/15', 醫師: '--All--', 狀態: '--All--', 檢查別: '--All--' } })],
  ['query_select', () => mk({ query: { 起迄日期: '2026/11/03~2026/12/15', 醫師: 'X', 狀態: '--All--', 檢查別: '--All--' } })],
  ['row_format', () => mk({ rows: [['2026/11/03', '檢查畢 已發送']] })],
  ['row_format', () => mk({ rows: [['2026/11/03 08:12:00x', '檢查畢 已發送', 'CHEST PA']] })],
  ['row_format', () => mk({ rows: [['2026/11/03 24:00:00', '檢查畢 已發送', 'CHEST PA']] })],
  ['row_format', () => mk({ rows: [['2026/11/03 08:60:00', '檢查畢 已發送', 'CHEST PA']] })],
  ['row_format', () => mk({ rows: [['2026/11/03 08:00:60', '檢查畢 已發送', 'CHEST PA']] })],
  ['unknown_status', () => mk({ rows: [['2026/11/03', 'XX', 'CHEST PA']] })],
  ['unknown_status', () => mk({ rows: [['2026/11/03', ' 檢查畢 已發送', 'CHEST PA']] })],
  ['no_examined', () => mk({ rows: [['2026/11/03', '尚未處理', 'CHEST PA']] })],
  ['no_records', () => mk({ rows: [] })],
];
for (const [reason, build] of REJECTS) {
  test(`parseUploadJson rejects -> ${reason}`, () => {
    assert.equal(reasonOf(build()), reason);
  });
}

test('exam time upper bound 23:59:59 is accepted', () => {
  assert.equal(reasonOf(mk({ rows: [['2026/11/03 23:59:59', '檢查畢 已發送', 'CHEST PA']] })), null);
});

test('query end uses Taipei date', () => {
  const at = '2026-12-14T17:30:00Z';
  assert.equal(reasonOf(mk({ captured_at: at }), NOW), null);
  const q = { 起迄日期: '2026/11/02~2026/12/14', 醫師: '--All--', 狀態: '--All--', 檢查別: '--All--' };
  assert.equal(reasonOf(mk({ captured_at: at, query: q }), NOW), 'query_range');
});

test('parseUploadJson matches parseRisJson', () => {
  const cols16 = ['seq', 'report_index', '檢查日', '病歷號', '會診單號', '姓名', '性別', '年齡', '狀態', '音', '診別', '科別', '檢查地', '檢查項目', '報告醫師', '改派者'];
  const rows16 = BASE_ROWS.map(([d, s, it], i) => {
    const r = Array(16).fill('x'); r[2] = d; r[8] = s; r[13] = it; r[0] = String(i); return r;
  });
  const legacy = parseRisJson({
    schema: 'mjb3w001-list/1', captured_at: '2026-12-15T00:42:10.840Z', columns: cols16,
    reported_total: 3, harvested: 3, rows: rows16, warnings: [],
  });
  const up = parseUploadJson(mk(), NOW).records;
  const ids = ['xray', 'mri', 'abd_us'];
  assert.deepEqual(computeActual(up, '2026-12-15', ids), computeActual(legacy, '2026-12-15', ids));
});

const DATA = { lastUpdate: null, items: [{ id: 'xray', name: 'X', weeks: 1 }] };
const RIS = (capturedAt) => ({
  days: { xray: 3 }, counts: { xray: 1 }, done: { xray: 1 }, captureDate: '2026-12-15',
  examStart: '2026-11-03', examEnd: '2026-12-15', capturedAt,
});

test('shouldReplaceActual', () => {
  assert.equal(shouldReplaceActual(DATA, '2026-12-15T00:00:00Z'), true);
  assert.equal(shouldReplaceActual({ ...DATA, actual: { captureDate: 'x' } }, '2026-12-15T00:00:00Z'), true);
  const d = { ...DATA, actual: { captureDate: 'x', capturedAt: '2026-12-15T00:00:00.000Z' } };
  assert.equal(shouldReplaceActual(d, '2026-12-15T00:00:00.000Z'), true);
  assert.equal(shouldReplaceActual(d, '2026-12-14T23:59:59.000Z'), false);
});

test('mergeForSave keeps newer actual', () => {
  const fresh = { ...DATA, actual: { captureDate: 'c', capturedAt: '2026-12-15T05:00:00.000Z' }, items: [{ id: 'xray', name: 'X', weeks: 4 }] };
  const out = mergeForSave(fresh, { xray: 2 }, RIS('2026-12-15T00:00:00.000Z'), '2026-12-15T06:00:00.000Z');
  assert.deepEqual(out.actual, fresh.actual);
  assert.equal(out.items[0].weeks, 2);
  const out2 = mergeForSave(DATA, { xray: 2 }, RIS('2026-12-15T00:00:00.000Z'), 'n');
  assert.equal(out2.actual.capturedAt, '2026-12-15T00:00:00.000Z');
  assert.equal(out2.items[0].actualDays, 3);
});

test('buildNextData omits capturedAt when absent', () => {
  const r = RIS(undefined); delete r.capturedAt;
  assert.equal(Object.hasOwn(buildNextData(DATA, { xray: 1 }, r, 'n').actual, 'capturedAt'), false);
});

test('validateData rejects bad capturedAt', () => {
  const ok = { ...DATA, actual: { captureDate: 'c', capturedAt: '2026-12-15T00:00:00.000Z' } };
  assert.equal(validateData(ok).ok, true);
  assert.equal(validateData({ ...ok, actual: { captureDate: 'c', capturedAt: 'x' } }).ok, false);
});
