// Only the public projection crosses origins. Management always stays on its own host.
export const SERVICE = 'https://rrw-upload-api.vercel.app';

export async function requestBoard(send = fetch) {
  const response = await send(SERVICE + '/board', { credentials: 'omit', cache: 'no-store', redirect: 'error' });
  if (!response.ok) throw new Error('公告載入失敗');
  return response.json();
}

export async function requestAdmin(action, body, send = fetch) {
  const options = { cache: 'no-store', credentials: 'same-origin', redirect: 'error',
    headers: { 'X-RRW-Admin': '1' } };
  if (body !== undefined) {
    options.method = 'POST';
    options.headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify(body);
  }
  const res = await send('/manage/' + action, options);
  if (!res.ok) throw Object.assign(new Error('管理服務暫時無法使用'), { status: res.status });
  return res;
}

// Build a new aggregate from known fields. Never serialize a parser result directly.
export function saveBody(weeksById, version, ris) {
  const payload = { weeksById, version, ris: null };
  if (!ris) return payload;
  const { capturedAt, captureDate, records, result } = ris;
  const summary = (field) => Object.fromEntries(Object.keys(weeksById).map((id) => [id, result[field][id]]));
  payload.ris = {
    capturedAt, captureDate, records: records.length,
    result: {
      days: summary('days'), counts: summary('counts'), done: summary('done'),
      pendingTotal: result.pendingTotal, examStart: result.examStart, examEnd: result.examEnd,
    },
  };
  return payload;
}

// Keep the operation ID during an uncertain save. Reset after confirmation or reload.
export function makeOperation() {
  let key, id;
  return (body) => {
    const encoded = JSON.stringify(body);
    if (encoded !== key) {
      id = crypto.randomUUID();
      key = encoded;
    }
    return { ...body, operationId: id };
  };
}
