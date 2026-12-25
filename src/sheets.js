import { googleToken, spreadsheetId } from './auth.js';
import { externalJson } from './http.js';
import { ARCHIVE_KEY, one, rows, run, setting, setSetting, stmt } from './store.js';
import { thaiTime } from './projection.js';
import { enrichOriginal, groupName } from './line.js';

const LEDGER_TITLE = '_archive_events';
const LEDGER_GROUP = '*'; // The hidden receipt tab is shared by every group.
const HEADERS = ['คนส่ง', 'ข้อความที่ส่ง', 'เวลา'];

const ROOT = 'https://sheets.googleapis.com/v4/spreadsheets';
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const quote = (title) => `'${title.replaceAll("'", "''")}'`;

// Stable per group, so a tab whose creation response was lost can be recognized.
export function groupSheetId(groupId) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < groupId.length; i++) hash = Math.imul(hash ^ groupId.charCodeAt(i), 0x01000193);
  return 1000 + ((hash >>> 0) % 2_000_000_000);
}
export function tabTitle(name, usedTitles) {
  const used = new Set(usedTitles.map((title) => title.toLowerCase()));
  const plain = name.replace(/[\[\]*?:/\\\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').replace(/^[' ]+|[' ]+$/g, '');
  // Google allows 100 UTF-16 units; 45 characters leaves room for emoji and a suffix.
  const clean = Array.from(plain).slice(0, 45).join('') || 'กลุ่ม LINE';
  let title = clean;
  for (let i = 2; used.has(title.toLowerCase()); i++) title = `${clean} (${i})`;
  return title;
}

export class GoogleSheets {
  constructor(env, leaseToken) { this.env = env; this.leaseToken = leaseToken; }
  async api(url, method = 'GET', body, { write = method !== 'GET' } = {}) {
    if (this.env._budget?.sql >= 34) {
      throw new Error('แบ่งงานต่อรอบถัดไปเพื่อรักษาโควตา Cloudflare Free');
    }
    if (write) {
      if (this.leaseToken) {
        const now = Date.now();
        const lease = await one(this.env, `UPDATE leases SET expires_at_ms=?
          WHERE name='sheets' AND token=? AND expires_at_ms>? RETURNING token`, now + 90_000, this.leaseToken, now);
        if (!lease) throw new Error('หมดสิทธิ์การเขียนรอบนี้ ระบบจะลองใหม่');
      }
      // All writers share the sync lease. Persist throttle across isolates/runs.
      const next = Number(await setting(this.env, 'next_google_write_at') || 0);
      await wait(Math.max(0, Math.min(1500, next - Date.now())));
      await setSetting(this.env, 'next_google_write_at', Date.now() + 1300);
    }
    const token = await googleToken(this.env);
    return externalJson(url, {
      method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  }
  async values(id, range) {
    return (await this.api(`${ROOT}/${id}/values/${encodeURIComponent(range)}`)).values || [];
  }
  // Reads by tab ID, so renamed tabs keep working. `firstRow` is zero-based.
  async readGrid(id, gridRanges, majorDimension) {
    const response = await this.api(`${ROOT}/${id}/values:batchGetByDataFilter`, 'POST',
      { majorDimension, dataFilters: gridRanges.map((gridRange) => ({ gridRange })) }, { write: false });
    const key = (range) => `${range?.sheetId ?? 0}:${range?.startRowIndex ?? 0}`;
    const found = new Map((response.valueRanges || []).map(({ valueRange, dataFilters }) => [key(dataFilters?.[0]?.gridRange), valueRange]));
    return gridRanges.map((range) => {
      const result = found.get(key(range));
      // Deletion relies on these row numbers: trust the range Google reports.
      const row = result?.range?.match(/!?[A-Z]+(\d+)(?::[A-Z]+\d*)?$/)?.[1];
      if (!row) throw new Error('External API sheets.googleapis.com: unexpected range');
      return { firstRow: Number(row) - 1, values: result.values || [] };
    });
  }
  async batch(id, requests) { return this.api(`${ROOT}/${id}:batchUpdate`, 'POST', { requests }); }
  cellRequest(target, row, values) {
    return { updateCells: {
      start: { sheetId: target.sheet_id, rowIndex: row - 1, columnIndex: 0 },
      rows: [{ values: values.map((value) => ({ userEnteredValue:
        typeof value === 'number' ? { numberValue: value } : { stringValue: String(value ?? '') } })) }],
      fields: 'userEnteredValue',
    } };
  }
  // Receipts belong to one physical file. When the owner points the bot at a
  // different file, set the old file's bookkeeping aside (and restore it on return).
  async useConfiguredFile() {
    if (this.fileChecked) return;
    const id = spreadsheetId(this.env);
    const current = await one(this.env, 'SELECT spreadsheet_id FROM workbooks WHERE month=?', ARCHIVE_KEY);
    if (current && current.spreadsheet_id !== id) {
      const move = (from, to) => ['workbooks', 'sheet_targets', 'sheet_rows'].map((table) =>
        stmt(this.env, `UPDATE ${table} SET month=? WHERE month=?`, to, from));
      await this.env.DB.batch([
        ...move(ARCHIVE_KEY, `${ARCHIVE_KEY}:${current.spreadsheet_id}`),
        ...move(`${ARCHIVE_KEY}:${id}`, ARCHIVE_KEY),
      ]);
    }
    this.fileChecked = true;
  }
  async groupTarget(groupId, knownSheets) {
    const known = await one(this.env, `SELECT w.spreadsheet_id, m.sheet_id AS message_sheet_id,
      h.sheet_id AS ledger_sheet_id, h.title AS ledger_title, h.capacity AS ledger_capacity
      FROM workbooks w JOIN sheet_targets h ON h.month=w.month AND h.kind='history' AND h.group_id=?
      LEFT JOIN sheet_targets m ON m.month=w.month AND m.kind='messages' AND m.group_id=?
      WHERE w.month=?`, LEDGER_GROUP, groupId, ARCHIVE_KEY);
    const oldId = known?.message_sheet_id ?? null;
    if (oldId !== null && (!knownSheets || knownSheets.some(({ sheetId }) => sheetId === oldId))) return known;

    const bookId = known?.spreadsheet_id ?? spreadsheetId(this.env);
    const sheets = knownSheets || await this.sheetProperties(bookId);
    const ledger = sheets.find(({ title }) => title === LEDGER_TITLE);
    const taken = new Set((await rows(this.env,
      'SELECT sheet_id FROM sheet_targets WHERE month=? AND group_id<>?', ARCHIVE_KEY, groupId)).map((r) => r.sheet_id));
    // A deleted tab gets the next ID rather than reusing one Google has retired.
    let messageId = oldId === null ? groupSheetId(groupId) : oldId + 1;
    while (taken.has(messageId) || ledger?.sheetId === messageId) messageId++;

    const requests = [];
    let title = sheets.find(({ sheetId }) => sheetId === messageId)?.title;
    if (!title) {
      const name = await groupName(this.env, groupId);
      if (name) await run(this.env, 'UPDATE chat_groups SET display_name=? WHERE group_id=? AND display_name IS NULL', name, groupId);
      title = tabTitle(name || groupId, [LEDGER_TITLE, ...sheets.map((sheet) => sheet.title)]);
      requests.push(
        { addSheet: { properties: { sheetId: messageId, title,
          gridProperties: { rowCount: 100, columnCount: HEADERS.length, frozenRowCount: 1 } } } },
        this.cellRequest({ sheet_id: messageId }, 1, HEADERS),
      );
    }
    let ledgerId = known?.ledger_sheet_id ?? ledger?.sheetId;
    if (ledgerId === undefined) {
      ledgerId = 101;
      while (ledgerId === messageId || sheets.some(({ sheetId }) => sheetId === ledgerId)) ledgerId++;
      requests.push({ addSheet: { properties: { sheetId: ledgerId, title: LEDGER_TITLE, hidden: true,
        gridProperties: { rowCount: 100, columnCount: 1 } } } });
      // Remove the default tab of a new file, but never one that has content.
      if (sheets.length === 1 && sheets[0].sheetId === 0
        && !(await this.values(bookId, quote(sheets[0].title))).length) requests.push({ deleteSheet: { sheetId: 0 } });
    }
    if (requests.length) await this.batch(bookId, requests);

    const capacity = known?.ledger_capacity ?? ledger?.gridProperties.rowCount ?? 100;
    await this.env.DB.batch([
      stmt(this.env, `INSERT INTO workbooks(month,spreadsheet_id,created_at_ms) VALUES (?,?,?)
        ON CONFLICT(month) DO NOTHING`, ARCHIVE_KEY, bookId, Date.now()),
      // An adopted ledger may already hold receipts: continue after its last row.
      stmt(this.env, `INSERT INTO sheet_targets(month,group_id,kind,sheet_id,title,next_row,capacity)
        VALUES (?,?,'history',?,?,?,?) ON CONFLICT(month,group_id,kind) DO NOTHING`,
      ARCHIVE_KEY, LEDGER_GROUP, ledgerId, LEDGER_TITLE, ledger ? capacity + 1 : 2, capacity),
      stmt(this.env, `INSERT INTO sheet_targets(month,group_id,kind,sheet_id,title) VALUES (?,?,'messages',?,?)
        ON CONFLICT(month,group_id,kind) DO UPDATE SET sheet_id=excluded.sheet_id,title=excluded.title`,
      ARCHIVE_KEY, groupId, messageId, title),
    ]);
    return { spreadsheet_id: bookId, message_sheet_id: messageId, ledger_sheet_id: ledgerId,
      ledger_title: LEDGER_TITLE, ledger_capacity: capacity };
  }
  async sheetProperties(bookId) {
    return ((await this.api(`${ROOT}/${bookId}?fields=sheets(properties)`)).sheets || []).map(({ properties }) => properties);
  }
  async writtenToOldFile(event, reference) {
    // An event left pending by an earlier version may already be in its old file.
    const reserved = await rows(this.env, `SELECT r.row_number, t.title, w.spreadsheet_id
      FROM sheet_rows r JOIN sheet_targets t ON t.month=r.month AND t.group_id IN (r.group_id,'${LEDGER_GROUP}') AND t.kind='history'
      JOIN workbooks w ON w.month=r.month
      WHERE r.group_id=? AND r.month<>? AND w.expired=0
        AND ((r.kind='history' AND r.reference_id=?) OR (r.kind='messages' AND r.reference_id=?))`,
    event.group_id, ARCHIVE_KEY, event.webhook_event_id, reference);
    for (const old of reserved) {
      const cell = `A${old.row_number}`;
      try {
        const value = await this.values(old.spreadsheet_id, `${quote(old.title)}!${cell}:${cell}`);
        if (value[0]?.[0] === event.webhook_event_id) return true;
      } catch (error) {
        // The old row or file may be gone, or the old file is not shared with the bot.
        // Prefer a possible duplicate over losing the message.
        if (![400, 403, 404, 410].includes(error.status)) throw error;
      }
    }
    return false;
  }
  async prepareEvent(event) {
    if (event.event_type === 'unsent') return null;
    await this.useConfiguredFile();
    const reference = `event:${event.webhook_event_id}`;
    let row = (await one(this.env, `SELECT row_number FROM sheet_rows
      WHERE group_id=? AND kind='messages' AND reference_id=? AND month=?`,
    event.group_id, reference, ARCHIVE_KEY))?.row_number;
    if (!row && await this.writtenToOldFile(event, reference)) return null;

    let target = await this.groupTarget(event.group_id);
    if (row) {
      const sheets = await this.sheetProperties(target.spreadsheet_id);
      const ledger = sheets.find(({ sheetId }) => sheetId === target.ledger_sheet_id);
      if (!ledger) throw new Error('ไม่พบแท็บระบบสำหรับตรวจรายการซ้ำ');
      if (row <= ledger.gridProperties.rowCount) {
        const cell = `A${row}`;
        const value = await this.values(target.spreadsheet_id, `${quote(ledger.title)}!${cell}:${cell}`);
        if (value[0]?.[0] === event.webhook_event_id) return null;
        if (value[0]?.[0]) throw new Error('แถวระบบมีเหตุการณ์อื่นอยู่แล้ว');
      }
      // Recreate the group's tab if the owner deleted it.
      target = await this.groupTarget(event.group_id, sheets);
    } else {
      const counter = await one(this.env, "SELECT next_row FROM sheet_targets WHERE month=? AND group_id=? AND kind='history'",
        ARCHIVE_KEY, LEDGER_GROUP);
      row = counter.next_row;
      await this.env.DB.batch([
        stmt(this.env, `INSERT INTO sheet_rows(group_id,kind,reference_id,month,row_number,recorded_at_ms)
          VALUES (?,'messages',?,?,?,?) ON CONFLICT(group_id,kind,reference_id) DO UPDATE SET
          month=excluded.month,row_number=excluded.row_number,recorded_at_ms=excluded.recorded_at_ms`,
        event.group_id, reference, ARCHIVE_KEY, row, Date.now()),
        stmt(this.env, "UPDATE sheet_targets SET next_row=next_row+1 WHERE month=? AND group_id=? AND kind='history'",
          ARCHIVE_KEY, LEDGER_GROUP),
      ]);
    }

    const original = await enrichOriginal(this.env, await one(this.env,
      'SELECT * FROM messages WHERE group_id=? AND message_id=?', event.group_id, event.message_id));
    return {
      bookId: target.spreadsheet_id, target, row, eventId: event.webhook_event_id,
      values: [original?.sender_display_name || original?.sender_id || 'ไม่ทราบผู้ส่ง', event.text, thaiTime(event.event_at_ms)],
    };
  }
  async writePrepared(bookId, prepared) {
    const { target } = prepared[0];
    const requests = [];
    const maxRow = Math.max(...prepared.map(({ row }) => row));
    let capacity = target.ledger_capacity;
    if (maxRow > capacity) {
      const ledger = (await this.sheetProperties(bookId)).find(({ sheetId }) => sheetId === target.ledger_sheet_id);
      if (!ledger) throw new Error('ไม่พบแท็บระบบสำหรับตรวจรายการซ้ำ');
      const actual = ledger.gridProperties.rowCount;
      capacity = Math.max(actual, Math.ceil(maxRow / 100) * 100);
      if (capacity > actual) requests.push({ appendDimension: {
        sheetId: target.ledger_sheet_id, dimension: 'ROWS', length: capacity - actual,
      } });
    }
    const byTab = Map.groupBy(prepared, (item) => item.target.message_sheet_id);
    for (const [sheetId, items] of byTab) requests.push({ appendCells: {
      sheetId,
      rows: items.map(({ values }) => ({ values: values.map((value) => ({
        userEnteredValue: { stringValue: value },
      })) })),
      fields: 'userEnteredValue',
    } });
    for (const { row, eventId } of prepared) {
      requests.push(this.cellRequest({ sheet_id: target.ledger_sheet_id }, row, [eventId]));
    }
    // The visible append and the hidden receipt commit together. Deleting visible
    // rows does not change receipt coordinates or cause a replay to restore them.
    await this.batch(bookId, requests);
    if (capacity > target.ledger_capacity) {
      await run(this.env, "UPDATE sheet_targets SET capacity=? WHERE month=? AND group_id=? AND kind='history'",
        capacity, ARCHIVE_KEY, LEDGER_GROUP);
    }
  }
}
