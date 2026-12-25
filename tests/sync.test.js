import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { testEnv, SHEET_ID } from './helpers.js';
import { GoogleSheets, tabTitle } from '../src/sheets.js';
import { drain } from '../src/sync.js';
import { ingest, normalizeEvent } from '../src/line.js';
import { ARCHIVE_KEY, health, one, run, acquireLease, releaseLease } from '../src/store.js';

const envs = [];
afterEach(() => { while (envs.length) envs.pop().DB.close(); });
async function addGroup(env, id, name) {
  await run(env, 'INSERT INTO chat_groups VALUES (?,?,1,?)', id, name, Date.now());
  await run(env, 'INSERT INTO member_profiles VALUES (?,?,?,?)', id, 'u', 'เอ', Date.now() + 86400_000);
}
// In-memory Drive + Sheets. A batch is applied atomically, as Google does.
function fakeGoogle() {
  const files = [];
  const state = { files, writes: 0, loseResponse: false };
  const fail = (status, message) => { const error = new Error(message); error.status = status; throw error; };
  const newBook = (id) => { const file = { id, tabs: new Map([[0, { title: 'Sheet1', rowCount: 1000, rows: new Map() }]]) }; files.push(file); return file; };
  const apply = (tabs, request) => {
    const [kind, body] = Object.entries(request)[0];
    const tab = (id) => tabs.get(id) ?? fail(400, `No tab ${id}`);
    if (kind === 'addSheet') {
      const { sheetId, title, gridProperties } = body.properties;
      if (tabs.has(sheetId) || [...tabs.values()].some((t) => t.title.toLowerCase() === title.toLowerCase())) fail(400, 'Duplicate tab');
      tabs.set(sheetId, { title, rowCount: gridProperties.rowCount, rows: new Map() });
    } else if (kind === 'deleteSheet') { tab(body.sheetId); tabs.delete(body.sheetId); }
    else if (kind === 'appendDimension') tab(body.sheetId).rowCount += body.length;
    else if (kind === 'appendCells') {
      const { rows } = tab(body.sheetId);
      for (const row of body.rows) rows.set(Math.max(0, ...rows.keys()) + 1, row.values.map((c) => c.userEnteredValue.stringValue));
    } else if (kind === 'updateCells') {
      const target = tab(body.start.sheetId);
      if (body.start.rowIndex >= target.rowCount) fail(400, 'Outside grid');
      target.rows.set(body.start.rowIndex + 1, body.rows[0].values.map((c) => c.userEnteredValue.stringValue));
    } else assert.fail(`Unexpected request ${kind}`);
  };
  state.newBook = newBook;
  state.api = async (url, method = 'GET', body) => {
    assert.ok(url.startsWith('https://sheets.googleapis.com/v4/spreadsheets/'), url);
    const id = url.match(/spreadsheets\/([^/:?]+)/)[1];
    const book = files.find((f) => f.id === id) ?? fail(404, 'No file');
    if (url.endsWith(':batchUpdate')) {
      const draft = structuredClone(book.tabs);
      for (const request of body.requests) apply(draft, request);
      book.tabs = draft; state.writes++;
      if (state.loseResponse) { state.loseResponse = false; throw new Error('Simulated response lost AFTER Sheets commit'); }
      return {};
    }
    if (url.endsWith('?fields=sheets(properties)')) return { sheets: [...book.tabs].map(([sheetId, t]) => ({
      properties: { sheetId, title: t.title, gridProperties: { rowCount: t.rowCount } } })) };
    const [, title, row] = decodeURIComponent(url.split('/values/')[1]).match(/^'(.+?)'(?:!A(\d+):A\d+)?$/);
    const tab = [...book.tabs.values()].find((t) => t.title === title) ?? fail(400, 'No tab');
    if (!row) return tab.rows.size ? { values: [...tab.rows.values()] } : {};
    if (Number(row) > tab.rowCount) fail(400, 'Requested range exceeds grid limits');
    const value = tab.rows.get(Number(row));
    return value ? { values: [[value[0]]] } : {};
  };
  return state;
}
async function fixture({ ready = true } = {}) {
  const env = testEnv(); envs.push(env);
  await addGroup(env, 'g', 'ทีมทดสอบ');
  const google = fakeGoogle(); google.newBook(SHEET_ID);
  const sheets = new GoogleSheets(env); sheets.api = google.api;
  const archive = () => google.files.find((f) => f.id === SHEET_ID);
  const tab = (title) => [...archive().tabs.values()].find((t) => t.title === title);
  if (ready) { await sheets.groupTarget('g'); google.writes = 0; }
  const send = async (id, type = 'message', text = '=SUM(1,2)', timestamp = Date.now(), groupId = 'g', messageId = '9007199254740993') => ingest(env, normalizeEvent({
    type, webhookEventId: id, timestamp, source: { type: 'group', groupId, userId: 'u' },
    message: { type: 'text', id: messageId, text }, unsend: { messageId },
  }));
  const retryNow = async () => { await run(env, 'UPDATE message_events SET next_attempt_at_ms=0'); return drain(env, { sheets }); };
  return { env, sheets, google, archive, tab, send, retryNow, messages: (title = 'ทีมทดสอบ') => tab(title).rows,
    ledger: () => tab('_archive_events').rows, writes: () => google.writes, loseNextResponse: () => { google.loseResponse = true; } };
}

test('lost Sheets response keeps one row per event and leaves the original unchanged', async () => {
  const f = await fixture(); await f.send('initial'); f.loseNextResponse();
  await drain(f.env, { sheets: f.sheets });
  assert.equal((await one(f.env, 'SELECT * FROM message_events')).sheets_synced_at_ms, null);
  assert.equal(f.messages().size, 2); assert.equal(f.writes(), 1);
  await run(f.env, 'UPDATE message_events SET next_attempt_at_ms=0');
  await drain(f.env, { sheets: f.sheets });
  assert.equal(f.writes(), 1); assert.equal(f.messages().size, 2);
  assert.ok((await one(f.env, 'SELECT * FROM message_events')).sheets_synced_at_ms);
  await f.send('edit', 'messageEdited', 'แก้ไขแล้ว');
  await drain(f.env, { sheets: f.sheets });
  assert.deepEqual(f.messages().get(2).slice(0, 2), ['เอ', '=SUM(1,2)']);
  assert.equal(f.messages().get(3)[1], 'แก้ไขแล้ว');
  assert.equal(f.messages().get(2)[2].endsWith('+07:00'), true);
  await f.send('unsend', 'unsend'); await drain(f.env, { sheets: f.sheets });
  assert.equal(f.messages().size, 3); assert.equal(f.ledger().size, 2);
});

test('sync cannot overlap, and failure remains durable with retry backoff', async () => {
  const f = await fixture(); await f.send('initial');
  const token = await acquireLease(f.env, 'sheets');
  assert.equal((await drain(f.env, { sheets: f.sheets })).busy, true);
  assert.equal(f.writes(), 0); await releaseLease(f.env, 'sheets', token);
  const failed = { prepareEvent: async () => { const error = new Error('External API: HTTP 429'); error.status = 429; throw error; } };
  await drain(f.env, { sheets: failed });
  const event = await one(f.env, 'SELECT * FROM message_events');
  assert.equal(event.attempts, 1); assert.equal(event.sheets_synced_at_ms, null);
  assert.ok(event.next_attempt_at_ms > Date.now());
  assert.equal(await acquireLease(f.env, 'sheets') !== null, true);
});

test('messages from different months append to the same file in a single batch', async () => {
  const f = await fixture();
  await f.send('jan', 'messageEdited', 'มกราคม', Date.UTC(2024, 0, 1));
  await f.send('feb', 'messageEdited', 'กุมภาพันธ์', Date.UTC(2024, 1, 1));
  assert.equal((await drain(f.env, { sheets: f.sheets })).processed, 2);
  assert.equal(f.writes(), 1);
  assert.deepEqual([f.messages().get(2)[1], f.messages().get(3)[1]], ['มกราคม', 'กุมภาพันธ์']);
});

test('a normal small sync batch stays inside 50 D1 queries per invocation', async () => {
  const f = await fixture(); await f.send('initial'); await f.send('edit', 'messageEdited', 'แก้ไข');
  f.env.DB.resetCount(); await drain(f.env, { sheets: f.sheets });
  assert.ok(f.env.DB.queryCount() <= 50, `D1 queries: ${f.env.DB.queryCount()}`);
});

test('retry expands reserved coordinates before reading after an interrupted grid expansion', async () => {
  const f = await fixture();
  await run(f.env, 'UPDATE sheet_targets SET next_row=101');
  await f.send('initial'); f.loseNextResponse();
  await drain(f.env, { sheets: f.sheets });
  assert.equal((await one(f.env, 'SELECT * FROM message_events')).sheets_synced_at_ms, null);
  await run(f.env, 'UPDATE message_events SET next_attempt_at_ms=0');
  await drain(f.env, { sheets: f.sheets });
  assert.ok((await one(f.env, 'SELECT * FROM message_events')).sheets_synced_at_ms);
  assert.equal(f.messages().get(2)[1], '=SUM(1,2)');
  assert.equal(f.ledger().get(101)[0], 'initial');
  assert.equal(f.messages().size, 2);
});

test('a retry does not restore a manually deleted message', async () => {
  const f = await fixture();
  await f.send('initial'); f.loseNextResponse();
  await drain(f.env, { sheets: f.sheets });
  f.messages().delete(2);
  await run(f.env, 'UPDATE message_events SET next_attempt_at_ms=0');
  assert.equal((await drain(f.env, { sheets: f.sheets })).processed, 1);
  assert.equal(f.writes(), 1);
  assert.equal(f.messages().has(2), false);
});

test('every group gets its own tab in one shared file, written in one batch', async () => {
  const f = await fixture({ ready: false }); await addGroup(f.env, 'g2', 'ทีมทดสอบ');
  await f.send('a', 'message', 'จากกลุ่มแรก');
  await f.send('b', 'message', 'จากกลุ่มสอง', Date.now(), 'g2', 'm2');
  f.env.DB.resetCount();
  assert.equal((await drain(f.env, { sheets: f.sheets })).processed, 2);
  assert.ok(f.env.DB.queryCount() <= 50, `D1 queries: ${f.env.DB.queryCount()}`);
  assert.deepEqual([...f.archive().tabs.values()].map((t) => t.title).sort(), ['_archive_events', 'ทีมทดสอบ', 'ทีมทดสอบ (2)'].sort());
  assert.deepEqual(f.messages().get(1), ['คนส่ง', 'ข้อความที่ส่ง', 'เวลา']);
  assert.equal(f.messages().get(2)[1], 'จากกลุ่มแรก');
  assert.equal(f.messages('ทีมทดสอบ (2)').get(2)[1], 'จากกลุ่มสอง');
  assert.deepEqual([f.ledger().get(2)[0], f.ledger().get(3)[0]], ['a', 'b']);
  assert.equal(f.writes(), 3); // two tab setups + one message batch
});

test('a tab created with a lost response is adopted instead of duplicated', async () => {
  const f = await fixture({ ready: false }); await f.send('initial'); f.loseNextResponse();
  await drain(f.env, { sheets: f.sheets });
  assert.equal((await f.retryNow()).processed, 1);
  assert.equal(f.archive().tabs.size, 2); assert.equal(f.messages().size, 2);
});

test('deleting one group tab does not block others, and the tab is recreated', async () => {
  const f = await fixture(); await addGroup(f.env, 'g2', 'อีกกลุ่ม'); await f.sheets.groupTarget('g2');
  const [deleted] = [...f.archive().tabs].find(([, t]) => t.title === 'ทีมทดสอบ');
  f.archive().tabs.delete(deleted);
  await f.send('a'); await f.send('b', 'message', 'ยังลงได้', Date.now(), 'g2', 'm2');
  assert.equal((await drain(f.env, { sheets: f.sheets })).processed, 1);
  assert.equal(f.messages('อีกกลุ่ม').get(2)[1], 'ยังลงได้');
  assert.equal((await f.retryNow()).processed, 1);
  assert.equal(f.messages().size, 2); assert.equal(f.archive().tabs.has(deleted), false);
});

test('events pending from the per-group version are checked in the old file before moving', async () => {
  const f = await fixture();
  const old = f.google.newBook('old'); old.tabs.set(101, { title: '_archive_events', rowCount: 100, rows: new Map([[2, ['written']]]) });
  await run(f.env, "INSERT INTO workbooks(month,spreadsheet_id,created_at_ms) VALUES ('group:g','old',0)");
  await run(f.env, "INSERT INTO sheet_targets(month,group_id,kind,sheet_id,title) VALUES ('group:g','g','history',101,'_archive_events')");
  for (const [id, row] of [['written', 2], ['unwritten', 3]]) {
    await f.send(id, 'message', id, Date.now(), 'g', id);
    await run(f.env, "INSERT INTO sheet_rows VALUES ('g','messages',?,'group:g',?,0)", `event:${id}`, row);
  }
  assert.equal((await drain(f.env, { sheets: f.sheets })).processed, 2);
  assert.equal(f.messages().size, 2); assert.equal(f.messages().get(2)[1], 'unwritten');
  assert.equal((await one(f.env, "SELECT month FROM sheet_rows WHERE reference_id='event:unwritten'")).month, ARCHIVE_KEY);
});

test('tab titles are safe, bounded and unique regardless of case', () => {
  assert.equal(tabTitle("'ขาย/บริการ: [A]*?'", []), 'ขาย บริการ A');
  assert.equal(tabTitle('Team', ['team', 'TEAM (2)']), 'Team (3)');
  assert.equal(tabTitle('???', []), 'กลุ่ม LINE');
  assert.ok(tabTitle('😀'.repeat(200), ['😀'.repeat(45)]).length <= 100);
});

test('content the owner already has in the shared file is never removed', async () => {
  const f = await fixture({ ready: false }); f.archive().tabs.get(0).rows.set(1, ['ของฉัน']);
  await f.send('initial'); await drain(f.env, { sheets: f.sheets });
  assert.deepEqual(f.tab('Sheet1').rows.get(1), ['ของฉัน']); assert.equal(f.messages().size, 2);
});

test('pointing the bot at another file starts clean, and returning resumes the first', async () => {
  const f = await fixture(); await f.send('a'); await drain(f.env, { sheets: f.sheets });
  const other = f.google.newBook('another-spreadsheet-id-02');
  const use = async (id) => { f.env.SPREADSHEET_ID = id; const s = new GoogleSheets(f.env); s.api = f.google.api; await drain(f.env, { sheets: s }); };
  await f.send('b', 'message', 'ไฟล์ใหม่', Date.now(), 'g', 'm2'); await use(other.id);
  assert.equal([...other.tabs.values()].find((t) => t.title === 'ทีมทดสอบ').rows.get(2)[1], 'ไฟล์ใหม่');
  await f.send('c', 'message', 'กลับมา', Date.now(), 'g', 'm3'); await use(SHEET_ID);
  assert.equal(f.messages().get(3)[1], 'กลับมา'); assert.equal(f.ledger().get(3)[0], 'c');
});

test('missing access pauses the whole batch and recovers after sharing', async () => {
  const f = await fixture(); await f.send('a'); await f.send('b', 'messageEdited', 'แก้');
  const api = f.sheets.api; let calls = 0;
  f.sheets.api = async () => { calls++; const error = new Error('External API sheets.googleapis.com: HTTP 403'); error.status = 403; throw error; };
  assert.equal((await drain(f.env, { sheets: f.sheets })).blocked, true); assert.equal(calls, 1);
  f.sheets.api = api;
  assert.equal((await f.retryNow()).processed, 2); assert.equal(f.messages().size, 3);
});

test('a successful write clears stale access errors and releases the backlog', async () => {
  const f = await fixture(); const line = { google: true, line: true };
  await f.send('old', 'message', 'ค้างจากระบบเดิม');
  // Left by the previous Google login: waits up to an hour with an OAuth error.
  await run(f.env, "UPDATE message_events SET attempts=9,last_error='External API oauth2.googleapis.com: HTTP 400',next_attempt_at_ms=?", Date.now() + 3600_000);
  assert.match((await health(f.env, line)).problem, /กุญแจ/);
  await f.send('new', 'message', 'ใหม่', Date.now(), 'g', 'm2');
  assert.equal((await drain(f.env, { sheets: f.sheets })).processed, 1);
  const status = await health(f.env, line);
  assert.equal(status.problem, null); assert.equal(status.pending, 1);
  assert.equal((await drain(f.env, { sheets: f.sheets })).processed, 1);
  assert.equal(f.messages().size, 3);
});

test('an unsent event alone does not count as a save to the sheet', async () => {
  const f = await fixture(); await f.send('unsend', 'unsend');
  assert.equal((await drain(f.env, { sheets: f.sheets })).processed, 1);
  assert.equal((await health(f.env, { google: true, line: true })).lastSyncAt, null);
});
