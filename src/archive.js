// Reading and clearing messages for the web page. The spreadsheet is the source
// of truth: D1 only holds about a week, and the owner may edit rows by hand.
import { configuration, spreadsheetId } from './auth.js';
import { HttpError } from './http.js';
import { GoogleSheets } from './sheets.js';
import { ARCHIVE_KEY, acquireLease, one, releaseLease, rows, run } from './store.js';

const GROUPS_PER_PAGE = 20;
const MESSAGES_PER_PAGE = 50;
const DAY = 86400_000;
const isTime = (value) => /^\d{4}-\d{2}-\d{2}T/.test(value);

function dateParam(value, name) {
  if (!value) return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(value))
    || new Date(value).toISOString().slice(0, 10) !== value) throw new HttpError(400, `${name}ไม่ถูกต้อง`);
  return value;
}
function dateRange(input) {
  const from = dateParam(input.from, 'วันที่เริ่ม');
  const to = dateParam(input.to, 'วันที่สิ้นสุด');
  if (from && to && from > to) throw new HttpError(400, 'วันที่เริ่มต้องไม่อยู่หลังวันที่สิ้นสุด');
  return { from, to };
}
const offsetParam = (value) => {
  const offset = Number(value || 0);
  if (!Number.isSafeInteger(offset) || offset < 0) throw new HttpError(400, 'ตำแหน่งรายการไม่ถูกต้อง');
  return offset;
};
async function friendly(work) {
  try { return await work(); }
  catch (error) {
    if (error instanceof HttpError) throw error;
    if (error.status === 429) throw new HttpError(503, 'Google Sheets จำกัดจำนวนครั้งชั่วคราว รอประมาณ 1 นาทีแล้วลองใหม่');
    if (error.message?.startsWith('External API') || error.message?.startsWith('กุญแจ')) {
      throw new HttpError(502, 'อ่านหรือแก้ไข Google Sheets ไม่สำเร็จ ตรวจสถานะระบบแล้วลองใหม่');
    }
    throw error;
  }
}

// group_id -> tab ID, limited to tabs that still exist in the configured file.
async function openTabs(env, sheets) {
  const id = configuration(env).google ? spreadsheetId(env) : null;
  const book = id && await one(env, 'SELECT spreadsheet_id FROM workbooks WHERE month=? AND spreadsheet_id=?', ARCHIVE_KEY, id);
  if (!book) return { id, tabs: new Map() };
  const existing = new Set((await sheets.sheetProperties(id)).map(({ sheetId }) => sheetId));
  const targets = await rows(env, "SELECT group_id,sheet_id FROM sheet_targets WHERE month=? AND kind='messages'", ARCHIVE_KEY);
  return { id, tabs: new Map(targets.filter((t) => existing.has(t.sheet_id)).map((t) => [t.group_id, t.sheet_id])) };
}
// Time column only, so a long history stays cheap to read. `row` is zero-based.
async function readTimes(sheets, id, sheetIds) {
  const columns = await sheets.readGrid(id, sheetIds.map((sheetId) =>
    ({ sheetId, startRowIndex: 1, startColumnIndex: 2, endColumnIndex: 3 })), 'COLUMNS');
  return columns.map(({ firstRow, values }) => {
    const entries = [];
    (values[0] || []).forEach((time, i) => { if (isTime(time)) entries.push({ row: firstRow + i, time }); });
    return entries;
  });
}
const inRange = ({ from, to }) => ({ time }) => (!from || time.slice(0, 10) >= from) && (!to || time.slice(0, 10) <= to);
const newestFirst = (a, b) => (a.time < b.time ? 1 : a.time > b.time ? -1 : b.row - a.row);

function runs(sortedRows) {
  const result = [];
  for (const row of sortedRows) {
    const last = result.at(-1);
    if (last && last.end === row) last.end++; else result.push({ start: row, end: row + 1 });
  }
  return result;
}
async function readMessages(sheets, id, wanted) {
  if (!wanted.length) return [];
  const found = new Map();
  const bySheet = Map.groupBy(wanted, ({ sheetId }) => sheetId);
  const ranges = [...bySheet].flatMap(([sheetId, items]) =>
    runs(items.map(({ row }) => row).sort((a, b) => a - b)).map(({ start, end }) =>
      ({ sheetId, startRowIndex: start, endRowIndex: end, startColumnIndex: 0, endColumnIndex: 3 })));
  (await sheets.readGrid(id, ranges, 'ROWS')).forEach(({ firstRow, values }, i) => values.forEach((cells, n) =>
    found.set(`${ranges[i].sheetId}:${firstRow + n}`, { sender: cells[0] || '', text: cells[1] || '', time: cells[2] || '' })));
  return wanted.map(({ sheetId, row }) => found.get(`${sheetId}:${row}`) ?? null);
}

export const listGroups = (env, query) => friendly(async () => {
  const offset = offsetParam(query.offset);
  const groups = await rows(env, `SELECT group_id,display_name,active FROM chat_groups
    ORDER BY active DESC,display_name IS NULL,display_name,group_id LIMIT ? OFFSET ?`, GROUPS_PER_PAGE + 1, offset);
  const page = groups.slice(0, GROUPS_PER_PAGE);
  const sheets = new GoogleSheets(env);
  const { id, tabs } = page.length ? await openTabs(env, sheets) : { tabs: new Map() };
  const withTab = page.filter((group) => tabs.has(group.group_id));
  const times = withTab.length ? await readTimes(sheets, id, withTab.map((group) => tabs.get(group.group_id))) : [];
  const summary = new Map(withTab.map((group, i) => [group.group_id,
    { count: times[i].length, latest: times[i].reduce((best, item) => (best && newestFirst(best, item) < 0 ? best : item), undefined) }]));
  const newest = [...summary].filter(([, { latest }]) => latest);
  const latest = new Map((await readMessages(sheets, id, newest.map(([groupId, item]) =>
    ({ sheetId: tabs.get(groupId), row: item.latest.row })))).map((message, i) => [newest[i][0], message]));
  return {
    groups: page.map((group) => {
      const message = latest.get(group.group_id);
      return { id: group.group_id, name: group.display_name, active: Boolean(group.active),
        count: summary.get(group.group_id)?.count ?? 0,
        latest: message ? { ...message, text: Array.from(message.text).slice(0, 200).join('') } : null };
    }),
    next: groups.length > GROUPS_PER_PAGE ? offset + GROUPS_PER_PAGE : null,
  };
});

async function findGroup(env, groupId) {
  const group = typeof groupId === 'string' && await one(env, 'SELECT group_id,display_name,active FROM chat_groups WHERE group_id=?', groupId);
  if (!group) throw new HttpError(404, 'ไม่พบกลุ่มนี้');
  return group;
}
export const listMessages = (env, query) => friendly(async () => {
  const offset = offsetParam(query.offset);
  const range = dateRange(query);
  const group = await findGroup(env, query.group);
  const sheets = new GoogleSheets(env);
  const { id, tabs } = await openTabs(env, sheets);
  const sheetId = tabs.get(group.group_id);
  const matched = sheetId === undefined ? []
    : (await readTimes(sheets, id, [sheetId]))[0].filter(inRange(range)).sort(newestFirst);
  const page = matched.slice(offset, offset + MESSAGES_PER_PAGE);
  return {
    group: { id: group.group_id, name: group.display_name, active: Boolean(group.active) },
    total: matched.length,
    messages: (await readMessages(sheets, id, page.map(({ row }) => ({ sheetId, row })))).filter(Boolean),
    next: matched.length > offset + MESSAGES_PER_PAGE ? offset + MESSAGES_PER_PAGE : null,
  };
});

export const deleteMessages = (env, input) => friendly(async () => {
  const range = dateRange(input);
  if (!range.from || !range.to) throw new HttpError(400, 'กรุณาเลือกวันที่เริ่มและวันที่สิ้นสุด');
  if (!Number.isSafeInteger(input.expected) || input.expected < 1) throw new HttpError(400, 'ไม่มีข้อความให้ลบในช่วงนี้');
  const group = await findGroup(env, input.group);
  // Hold the writer lease so no message is appended while row numbers are in use.
  let lease;
  for (let i = 0; i < 8 && !(lease = await acquireLease(env, 'sheets')); i++) await new Promise((done) => setTimeout(done, 600));
  if (!lease) throw new HttpError(409, 'ระบบกำลังบันทึกข้อความอยู่ รอสักครู่แล้วลองใหม่');
  try {
    const sheets = new GoogleSheets(env, lease);
    const { id, tabs } = await openTabs(env, sheets);
    const sheetId = tabs.get(group.group_id);
    const all = sheetId === undefined ? [] : (await readTimes(sheets, id, [sheetId]))[0];
    const matched = all.filter(inRange(range));
    // The owner confirmed a specific number: never delete anything else.
    if (matched.length !== input.expected) {
      throw new HttpError(409, `จำนวนข้อความเปลี่ยนเป็น ${matched.length} ข้อความ ยังไม่ได้ลบอะไร ตรวจรายการแล้วลองใหม่`);
    }
    await sheets.batch(id, [
      // Google refuses to delete every row below the frozen header.
      ...(matched.length === all.length ? [{ appendDimension: { sheetId, dimension: 'ROWS', length: 1 } }] : []),
      // Bottom to top, so earlier deletions do not move the remaining ranges.
      ...runs(matched.map(({ row }) => row)).reverse().map(({ start, end }) =>
        ({ deleteDimension: { range: { sheetId, dimension: 'ROWS', startIndex: start, endIndex: end } } })),
    ]);
    // Drop the short-lived copy too. Anything beyond the limit expires within CACHE_DAYS.
    const start = Date.parse(`${range.from}T00:00:00+07:00`);
    const end = Date.parse(`${range.to}T00:00:00+07:00`) + DAY;
    await run(env, `DELETE FROM message_events WHERE rowid IN (SELECT rowid FROM message_events
      WHERE group_id=? AND event_at_ms>=? AND event_at_ms<? AND sheets_synced_at_ms IS NOT NULL LIMIT 500)`, group.group_id, start, end);
    await run(env, `DELETE FROM messages WHERE rowid IN (SELECT m.rowid FROM messages m
      WHERE m.group_id=? AND m.sent_at_ms>=? AND m.sent_at_ms<? AND NOT EXISTS (SELECT 1 FROM message_events e
        WHERE e.group_id=m.group_id AND e.message_id=m.message_id) LIMIT 500)`, group.group_id, start, end);
    return { deleted: matched.length };
  } finally { await releaseLease(env, 'sheets', lease); }
});
