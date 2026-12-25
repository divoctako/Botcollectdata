import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { testEnv, context, SHEET_ID } from './helpers.js';
import worker from '../src/worker.js';
import { ARCHIVE_KEY, acquireLease, one, run } from '../src/store.js';

const realFetch = globalThis.fetch;
let env; let tabs; let cookie; let reads; let failWith;
const at = (day, time = '10:00:00') => `2026-12-${day}T${time}.000+07:00`;
const column = (i) => 'ABC'[i];

// Speaks the Sheets wire format, so range handling is tested as sent.
async function google(url, init = {}) {
  url = String(url);
  if (url.startsWith('https://oauth2.googleapis.com/')) return Response.json({ access_token: 't', expires_in: 3600 });
  assert.ok(url.startsWith(`https://sheets.googleapis.com/v4/spreadsheets/${SHEET_ID}`), url);
  if (failWith) return new Response('private provider detail', { status: failWith });
  const body = init.body && JSON.parse(init.body);
  if (url.includes('?fields=')) return Response.json({ sheets: [...tabs].map(([sheetId, t]) => ({ properties: { sheetId, title: t.title } })) });
  if (url.endsWith('/values:batchGetByDataFilter')) {
    reads.push(body);
    // Google does not promise to keep the order and drops zero values.
    return Response.json({ valueRanges: body.dataFilters.map(({ gridRange: g }) => {
      const tab = tabs.get(g.sheetId); const end = Math.min(g.endRowIndex ?? tab.rows.length, tab.rows.length);
      const cells = tab.rows.slice(g.startRowIndex, end).map((r) => r.slice(g.startColumnIndex, g.endColumnIndex));
      const values = body.majorDimension === 'COLUMNS' ? [cells.map(([v]) => v ?? '')] : cells;
      return { valueRange: { range: `'${tab.title}'!${column(g.startColumnIndex)}${g.startRowIndex + 1}:${column(g.endColumnIndex - 1)}${end}`,
        ...(cells.length ? { values } : {}) }, dataFilters: [{ gridRange: g }] };
    }).reverse() });
  }
  assert.ok(url.endsWith(':batchUpdate'), url);
  const draft = structuredClone(tabs);
  for (const request of body.requests) {
    if (request.appendDimension) { draft.get(request.appendDimension.sheetId).blank = true; continue; }
    const { sheetId, startIndex, endIndex } = request.deleteDimension.range; const tab = draft.get(sheetId);
    assert.ok(startIndex >= 1, 'header must survive');
    tab.rows.splice(startIndex, endIndex - startIndex);
    if (tab.rows.length === 1 && !tab.blank) return new Response('cannot delete all non-frozen rows', { status: 400 });
  }
  tabs = draft;
  return Response.json({});
}
const call = async (path, { body, headers = {}, auth = cookie } = {}) => {
  const response = await worker.fetch(new Request(`${env.APP_URL}${path}`, { method: body ? 'POST' : 'GET',
    headers: { ...(auth ? { cookie: auth } : {}), ...(body ? { origin: env.APP_URL, 'content-type': 'application/json' } : {}), ...headers },
    ...(body ? { body: JSON.stringify(body) } : {}) }), env, context());
  return { status: response.status, data: response.status === 204 ? null : await response.json(), response };
};
const remove = (body, options) => call('/api/messages/delete', { body, ...options });
const texts = (id) => tabs.get(id).rows.slice(1).map((r) => r[1]);

beforeEach(async () => {
  env = testEnv(); reads = []; failWith = null; globalThis.fetch = google;
  const header = ['คนส่ง', 'ข้อความ', 'เวลา'];
  tabs = new Map([
    [11, { title: 'ทีม A', rows: [header, ['เอ', 'a1', at('01')], ['บี', 'a2', at('02', '00:00:00')], ['เอ', 'a5', at('05')],
      ['บี', 'a2-late', at('02', '23:59:59')], ['เอ', 'a3', at('03')], ['', 'note by owner', '']] }],
    [22, { title: 'ทีม B', rows: [header, ['ซี', 'b2', at('02')]] }],
  ]);
  for (const [id, name, active] of [['a', 'ทีม A', 1], ['b', 'ทีม B', 1], ['new', null, 1], ['gone', 'กลุ่มเก่า', 0]]) {
    await run(env, 'INSERT INTO chat_groups VALUES (?,?,?,?)', id, name, active, 1);
  }
  await run(env, 'INSERT INTO workbooks(month,spreadsheet_id,created_at_ms) VALUES (?,?,1)', ARCHIVE_KEY, SHEET_ID);
  for (const [id, sheet] of [['a', 11], ['b', 22], ['gone', 99]]) {
    await run(env, "INSERT INTO sheet_targets(month,group_id,kind,sheet_id,title) VALUES (?,?,'messages',?,?)", ARCHIVE_KEY, id, sheet, id);
  }
  const login = await call('/auth/login', { body: { password: env.DASHBOARD_PASSWORD }, auth: null });
  cookie = login.response.headers.get('set-cookie').split(';')[0];
});
afterEach(() => { globalThis.fetch = realFetch; env.DB.close(); });

test('group and message routes need the password, and deletion needs the same origin', async () => {
  for (const path of ['/api/groups', '/api/messages?group=a']) {
    const { status, data } = await call(path, { auth: null });
    assert.equal(status, 401); assert.deepEqual(Object.keys(data), ['error']);
  }
  const body = { group: 'a', from: '2026-12-01', to: '2026-12-31', expected: 5 };
  assert.equal((await remove(body, { auth: null })).status, 401);
  assert.equal((await remove(body, { headers: { origin: 'https://evil.example' } })).status, 403);
  assert.equal(texts(11).length, 6);
});

test('group list shows count and newest message by time, including groups without a tab', async () => {
  const { groups, next } = (await call('/api/groups')).data;
  assert.equal(next, null);
  const by = Object.fromEntries(groups.map((g) => [g.id, g]));
  assert.equal(by.a.count, 5); assert.deepEqual(by.a.latest, { sender: 'เอ', text: 'a5', time: at('05') });
  assert.equal(by.b.count, 1); assert.equal(by.b.latest.text, 'b2');
  assert.deepEqual([by.new.count, by.new.latest, by.new.name], [0, null, null]);
  assert.equal(by.gone.active, false); assert.equal(by.gone.count, 0); // its tab was deleted
});

test('messages are newest first, filtered by Thai day and paged', async () => {
  const all = (await call('/api/messages?group=a')).data;
  assert.deepEqual(all.messages.map((m) => m.text), ['a5', 'a3', 'a2-late', 'a2', 'a1']);
  const day = (await call('/api/messages?group=a&from=2026-12-02&to=2026-12-02')).data;
  assert.equal(day.total, 2); assert.deepEqual(day.messages.map((m) => m.text), ['a2-late', 'a2']);
  tabs.get(22).rows.push(...Array.from({ length: 60 }, (_, i) => ['ซี', `p${i}`, at('03', `10:${String(i).padStart(2, '0')}:00`)]));
  const first = (await call('/api/messages?group=b')).data; assert.equal(first.messages.length, 50); assert.equal(first.next, 50);
  const second = (await call('/api/messages?group=b&offset=50')).data;
  assert.equal(second.messages.length, 11); assert.equal(second.next, null);
  assert.equal(new Set([...first.messages, ...second.messages].map((m) => m.text)).size, 61);
});

test('deletes only the confirmed range of one group and its short-lived copy', async () => {
  for (const [id, group, day] of [['x2', 'a', '02'], ['x3', 'a', '03'], ['y2', 'b', '02'], ['p2', 'a', '02']]) {
    await run(env, `INSERT INTO messages(group_id,message_id,sender_id,received_at_ms,original_text,sent_at_ms)
      VALUES (?,?,'u',1,'t',?)`, group, id, Date.parse(at(day)));
    await run(env, `INSERT INTO message_events(webhook_event_id,group_id,message_id,event_type,text,event_at_ms,received_at_ms,sheets_synced_at_ms)
      VALUES (?,?,?,'received','t',?,1,?)`, id, group, id, Date.parse(at(day)), id === 'p2' ? null : 1);
  }
  const { status, data } = await remove({ group: 'a', from: '2026-12-02', to: '2026-12-03', expected: 3 });
  assert.equal(status, 200, JSON.stringify(data)); assert.deepEqual(data, { deleted: 3 });
  assert.deepEqual(texts(11), ['a1', 'a5', 'note by owner']); assert.deepEqual(texts(22), ['b2']);
  const left = (await env.DB.prepare('SELECT webhook_event_id id FROM message_events ORDER BY id').all()).results.map((r) => r.id);
  assert.deepEqual(left, ['p2', 'y2']); // unsent queue items and other groups stay
  assert.equal((await one(env, 'SELECT count(*) n FROM messages')).n, 2);
  assert.ok(await acquireLease(env, 'sheets'), 'the writer lease is released');
});

test('a whole tab can be cleared without losing its header', async () => {
  assert.equal((await remove({ group: 'b', from: '2026-12-01', to: '2026-12-31', expected: 1 })).data.deleted, 1);
  assert.deepEqual(tabs.get(22).rows, [['คนส่ง', 'ข้อความ', 'เวลา']]);
});

test('nothing is deleted when the number changed, the range is invalid or the bot is writing', async () => {
  const good = { group: 'a', from: '2026-12-02', to: '2026-12-03', expected: 3 };
  const changed = await remove({ ...good, expected: 2 });
  assert.equal(changed.status, 409); assert.match(changed.data.error, /3 ข้อความ/);
  for (const bad of [{ from: '' }, { to: undefined }, { from: '2026-12-04' }, { from: '2026-02-31' }, { from: ['2026-12-02'] }, { expected: 0 }, { expected: '3' }]) {
    assert.equal((await remove({ ...good, ...bad })).status, 400, JSON.stringify(bad));
  }
  assert.equal((await remove({ ...good, group: 'nope' })).status, 404);
  await acquireLease(env, 'sheets');
  assert.equal((await remove(good)).status, 409);
  assert.equal(texts(11).length, 6);
});

test('Google failures give a safe message', async () => {
  failWith = 403; let result = await call('/api/groups');
  assert.equal(result.status, 502); assert.doesNotMatch(result.data.error, /private|External/);
  failWith = 429; result = await call('/api/messages?group=a');
  assert.equal(result.status, 503); assert.match(result.data.error, /1 นาที/);
});
