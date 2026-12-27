// The public Pages copy only redirects. The management host validates each request.
import {
  WEEK_OPTIONS, weekStyle, validateData, formatLastUpdate, decryptToken,
  parseRisText, parseRisJson, parseCapturedAt, computeActual, actualStyle, completionRate, formatRate,
  taipeiDateString, taipeiDateTimeString,
} from './core.js?v=20261227a';
import { SERVICE, requestAdmin, saveBody, makeOperation } from './ui-client.js?v=20261227a';

const $ = (id) => document.getElementById(id);
let current = null;
let ris = null;
let busy = false;
let generation = 0;
let operation = makeOperation();
let bmUrl = null;
let risGen = 0;
let expiryTimer;
let expiresAt = 0;

function lock(value) {
  busy = value;
  for (const el of document.querySelectorAll('#editor button, #editor input, #editor select')) el.disabled = value;
}

function enableSave() {
  $('save-btn').disabled = busy;
}

function show(id) {
  for (const s of ['login', 'editor']) $(s).hidden = s !== id;
}

function setMsg(id, text, kind) {
  $(id).textContent = text;
  $(id).className = `msg ${kind ?? ''}`;
}

function errorText(e) {
  switch (e.status) {
    case 400: return '資料格式或日期錯誤，請確認內容';
    case 401: return '登入已失效，請重新登入';
    case 403: return '未獲授權，請從原管理頁面操作';
    case 409: return '資料已變更，請按「重新載入」後確認週數並重新選檔';
    case 429: return '操作次數過多，請稍後再試';
    default: return '無法確認操作結果，請稍後重試';
  }
}

function reset(message = '') {
  ++generation;
  clearTimeout(expiryTimer);
  expiresAt = 0;
  current = null;
  operation = makeOperation();
  if (bmUrl) URL.revokeObjectURL(bmUrl);
  bmUrl = null;
  $('bm-link').removeAttribute('href');
  $('bm-link').hidden = true;
  $('pw').value = '';
  lock(false);
  clearRis();
  $('rows').replaceChildren();
  $('last-update').textContent = '—';
  setMsg('save-msg', '');
  setMsg('bm-msg', '');
  setMsg('login-msg', message, 'err');
  show('login');
}

// Also clear the local preview and revoke its Blob when the server session times out.
function checkExpiry() {
  if (expiresAt && Date.now() >= expiresAt) reset('登入已失效，請重新登入');
}

function showFailure(e) {
  if (e.status === 401) reset(errorText(e));
  else setMsg('save-msg', errorText(e), 'err');
}

function isValidWeeks(w) {
  return WEEK_OPTIONS.some((o) => o.value === w);
}

function paint(sel) {
  const s = weekStyle(Number(sel.value));
  sel.style.background = s.bg;
  sel.style.color = s.fg;
}

function renderEditor() {
  const { data } = current;
  $('last-update').textContent = formatLastUpdate(data.lastUpdate);
  $('rows').replaceChildren(...data.items.map((it) => {
    const tr = document.createElement('tr');
    tr.className = 'admin-row';
    const name = document.createElement('td');
    name.textContent = it.name;
    const cell = document.createElement('td');
    const sel = document.createElement('select');
    sel.dataset.id = it.id;
    if (!isValidWeeks(it.weeks)) sel.add(new Option('—（請選擇）', ''));
    for (const o of WEEK_OPTIONS) sel.add(new Option(o.label, String(o.value)));
    sel.value = isValidWeeks(it.weeks) ? String(it.weeks) : '';
    sel.addEventListener('change', () => paint(sel));
    paint(sel);
    cell.append(sel);
    tr.append(name, cell);
    return tr;
  }));
  show('editor');
}

function renderRis() {
  const { records, captureDate } = ris;
  const ids = current.data.items.map((it) => it.id);
  ris.result = computeActual(records, captureDate, ids);
  const { result } = ris;
  const unclassifiedKinds = Object.keys(result.unclassified).length;
  const pendingItems = Object.values(result.counts).reduce((a, b) => a + b, 0)
    + Object.values(result.unclassified).reduce((a, b) => a + b, 0);
  $('ris-summary').textContent = `檔案時間(ID) ${ris.fileTime}；檢查日 ${result.examStart ?? '—'}～${result.examEnd ?? '—'}；紀錄數 ${records.length}；略過 ${ris.skipped} 筆格式錯誤；未打報告 ${result.pendingTotal} 筆、${pendingItems} 項；未分類 ${unclassifiedKinds} 種`;
  $('ris-rows').replaceChildren(...current.data.items.map((it) => {
    const s = actualStyle(result.days[it.id]);
    const tr = document.createElement('tr');
    const rate = formatRate(completionRate(result.done[it.id], result.counts[it.id]));
    const cells = [it.name, String(result.counts[it.id]), result.days[it.id] === null ? '—' : String(result.days[it.id]), s.label,
      String(result.done[it.id]), rate]
      .map((t) => { const td = document.createElement('td'); td.textContent = t; return td; });
    cells[3].style.background = s.bg;
    cells[3].style.color = s.fg;
    tr.append(...cells);
    return tr;
  }));
  const li = ([n, c]) => { const e = document.createElement('li'); e.textContent = `${n}：${c}`; return e; };
  const byCount = (o) => Object.entries(o).sort((a, b) => b[1] - a[1]);
  $('ris-unclassified').replaceChildren(...byCount(result.unclassified).map(li));
  $('ris-matched').replaceChildren(...current.data.items.map((it) => {
    const box = document.createElement('div');
    const h = document.createElement('strong');
    h.textContent = it.name;
    const ul = document.createElement('ul');
    ul.append(...byCount(result.matched[it.id]).map(li));
    box.append(h, ul);
    return box;
  }));
  $('ris-result').hidden = false;
}

function clearRis(msg) {
  risGen += 1; // invalidate any in-flight parse
  ris = null;
  $('ris-result').hidden = true;
  for (const id of ['ris-summary', 'ris-rows', 'ris-unclassified', 'ris-matched']) $(id).replaceChildren();
  $('ris-file').value = '';
  $('ris-date').value = '';
  setMsg('ris-msg', msg ?? '');
  enableSave();
}

async function onRisFile() {
  const gen = ++risGen;
  const file = $('ris-file').files[0];
  ris = null;
  $('ris-result').hidden = true;
  if (!file) { setMsg('ris-msg', ''); enableSave(); return; }
  $('save-btn').disabled = true; // no save while parsing
  try {
    const text = await file.text();
    if (gen !== risGen) return; // a newer selection superseded this one
    const stats = {};
    let records; let when = new Date(file.lastModified);
    if (text.trimStart().startsWith('{')) {
      // Bookmarklet JSON: its own capture timestamp is more accurate than the file's mtime.
      let obj;
      try { obj = JSON.parse(text); } catch { throw new Error('JSON 無法解析，請確認檔案完整'); }
      records = parseRisJson(obj, stats);
      when = parseCapturedAt(obj.captured_at);
    } else {
      records = parseRisText(text, stats);
    }
    if (records.length === 0) { setMsg('ris-msg', '讀不到任何有效紀錄，請確認檔案格式', 'err'); return; }
    $('ris-date').value = taipeiDateString(when);
    ris = {
      records, result: null, captureDate: $('ris-date').value, skipped: stats.skipped,
      fileTime: taipeiDateTimeString(when),
      capturedAt: when.toISOString(), // same source as the history ID; compared with data.actual.capturedAt on save
    };
    setMsg('ris-msg', '已解析（尚未儲存，按下方「儲存」才會發佈）', 'ok');
    renderRis();
    if (ris.captureDate < ris.result.examEnd) onRisDate();
  } catch (e) {
    if (gen === risGen) setMsg('ris-msg', `解析失敗：${e.message}`, 'err');
  } finally {
    if (gen === risGen) enableSave();
  }
}

function onRisDate() {
  if (!ris) return;
  const v = $('ris-date').value;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || v < ris.result.examEnd) {
    ris.captureDate = null; // never keep a stale date
    $('ris-result').hidden = true;
    setMsg('ris-msg', '擷取日不可早於最晚檢查日', 'err');
    return;
  }
  ris.captureDate = v;
  setMsg('ris-msg', '已解析（尚未儲存，按下方「儲存」才會發佈）', 'ok');
  renderRis();
}

function acceptState(state) {
  if (!Number.isSafeInteger(state?.version) || !validateData(state.data).ok) throw new Error('Invalid state');
  current = state;
  operation = makeOperation();
  clearRis();
  renderEditor();
}

async function loadData() {
  if (busy || !current) return;
  const gen = generation;
  lock(true);
  try {
    const state = await (await requestAdmin('state')).json();
    if (gen !== generation) return;
    acceptState(state);
    setMsg('save-msg', '已重新載入，原先選取的檔案已清除。', 'ok');
  } catch (e) {
    if (gen === generation) showFailure(e);
  } finally {
    if (gen === generation) lock(false);
  }
}

async function save() {
  if (busy || !current || $('save-btn').disabled) return;
  const sels = [...document.querySelectorAll('#rows select')];
  if (sels.some((s) => !isValidWeeks(Number(s.value)))) {
    setMsg('save-msg', '每一項都要選擇週數', 'err');
    return;
  }
  if ($('ris-file').files.length && (!ris?.captureDate || !ris.result || ris.captureDate < ris.result.examEnd)) {
    setMsg('save-msg', '請檢查檔案格式和擷取日，或先清除所選檔案', 'err');
    return;
  }
  const weeks = Object.fromEntries(sels.map((s) => [s.dataset.id, Number(s.value)]));
  const gen = generation;
  lock(true);
  setMsg('save-msg', '儲存中…');
  try {
    const body = operation(saveBody(weeks, current.version, ris));
    const state = await (await requestAdmin('save', body)).json();
    if (gen !== generation) return;
    acceptState(state);
    setMsg('save-msg', state.staleRis
      ? '已儲存。清單較舊，已記入歷史，公告仍使用較新的實績。' : '已儲存。', 'ok');
  } catch (e) {
    if (gen === generation) showFailure(e);
  } finally {
    if (gen === generation) lock(false);
  }
}

async function downloadCsv(path, filename) {
  if (busy || !current) return;
  const gen = generation;
  lock(true);
  setMsg('save-msg', '下載中…');
  try {
    const res = await requestAdmin(path);
    if (!/^text\/csv\b/i.test(res.headers.get('Content-Type') ?? '')) throw new Error('Invalid CSV');
    const blob = await res.blob();
    if (gen !== generation) return;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setMsg('save-msg', '');
  } catch (e) {
    if (gen === generation) showFailure(e);
  } finally {
    if (gen === generation) lock(false);
  }
}

async function prepareBookmarklet(password, gen) {
  setMsg('bm-msg', '準備中…');
  try {
    const res = await requestAdmin('bookmarklet');
    const html = await decryptToken(await res.json(), password);
    if (gen !== generation) return;
    bmUrl = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }));
    $('bm-link').href = bmUrl;
    $('bm-link').hidden = false;
    setMsg('bm-msg', '');
  } catch (e) {
    if (gen !== generation) return;
    if (e.status === 401) reset(errorText(e));
    else setMsg('bm-msg', '無法載入書籤安裝頁，請聯絡管理者', 'err');
  }
}

async function login() {
  if ($('login-btn').disabled || !$('pw').value) return;
  $('login-btn').disabled = true;
  const gen = ++generation;
  const password = $('pw').value;
  $('pw').value = '';
  $('pw').disabled = true;
  setMsg('login-msg', '驗證中…');
  try {
    const started = Date.now();
    const state = await (await requestAdmin('login', { password })).json();
    if (gen !== generation) return;
    acceptState(state);
    expiresAt = started + 30 * 60 * 1000;
    expiryTimer = setTimeout(checkExpiry, Math.max(0, expiresAt - Date.now()));
    prepareBookmarklet(password, gen);
  } catch (e) {
    if (gen === generation) setMsg('login-msg', e.status === 401 ? '密碼錯誤' : errorText(e), 'err');
  } finally {
    $('login-btn').disabled = false;
    $('pw').disabled = false;
  }
}

async function logout() {
  if (busy || !current) return;
  lock(true);
  try {
    await requestAdmin('logout', {});
    reset();
  } catch (e) {
    if (e.status === 401) reset();
    else setMsg('save-msg', '尚未確認登出，請重新按「登出」。', 'err');
  } finally {
    lock(false);
  }
}

if (location.origin !== SERVICE) {
  location.replace(SERVICE + '/admin.html');
} else {
  $('pw').disabled = false;
  $('login-btn').addEventListener('click', login);
  $('pw').addEventListener('keydown', (e) => { if (e.key === 'Enter') login(); });
  $('save-btn').addEventListener('click', save);
  $('reload-btn').addEventListener('click', loadData);
  $('logout-btn').addEventListener('click', logout);
  $('download-btn').addEventListener('click', () => downloadCsv('history', '每日等待時間分析.csv'));
  $('download-expected-btn').addEventListener('click', () => downloadCsv('expected', '預計等候時間記錄.csv'));
  $('ris-file').addEventListener('change', onRisFile);
  $('ris-date').addEventListener('change', onRisDate);
  window.addEventListener('pagehide', () => reset());
  document.addEventListener('visibilitychange', checkExpiry);
  show('login');
}
