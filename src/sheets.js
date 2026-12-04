import { googleToken } from './auth.js';
import { externalJson } from './http.js';
import { one, rows, run, setting, setSetting, stmt } from './store.js';
import { thaiTime } from './projection.js';
import { enrichOriginal } from './line.js';

export const groupWorkbookKey = (groupId) => `group:${groupId}`;
const LEDGER_TITLE = '_archive_events';
const HEADERS = ['คนส่ง', 'ข้อความที่ส่ง', 'เวลา'];

const ROOT = 'https://sheets.googleapis.com/v4/spreadsheets';
const DRIVE = 'https://www.googleapis.com/drive/v3/files';
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const quote = (title) => `'${title.replaceAll("'", "''")}'`;
const qEscape = (value) => value.replaceAll('\\', '\\\\').replaceAll("'", "\\'");

export class GoogleSheets {
  constructor(env, leaseToken) { this.env = env; this.leaseToken = leaseToken; }
  async api(url, method = 'GET', body) {
    if (this.env._budget?.sql >= 34) {
      throw new Error('แบ่งงานต่อรอบถัดไปเพื่อรักษาโควตา Cloudflare Free');
    }
    if (method !== 'GET') {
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
  async batch(id, requests) { return this.api(`${ROOT}/${id}:batchUpdate`, 'POST', { requests }); }
  cellRequest(target, row, values) {
    return { updateCells: {
      start: { sheetId: target.sheet_id, rowIndex: row - 1, columnIndex: 0 },
      rows: [{ values: values.map((value) => ({ userEnteredValue:
        typeof value === 'number' ? { numberValue: value } : { stringValue: String(value ?? '') } })) }],
      fields: 'userEnteredValue',
    } };
  }
  async findFile(key, mimeType = 'application/vnd.google-apps.spreadsheet') {
    const namespace = this.env.ARCHIVE_NAMESPACE || new URL(this.env.APP_URL).origin;
    const q = `trashed=false and mimeType='${mimeType}' and appProperties has { key='archiveKey' and value='${qEscape(key)}' } and appProperties has { key='archiveNamespace' and value='${qEscape(namespace)}' }`;
    const response = await this.api(`${DRIVE}?${new URLSearchParams({ q, fields: 'files(id,name)', pageSize: '10' })}`);
    return response.files?.[0]?.id;
  }
  async file(key, title, mimeType = 'application/vnd.google-apps.spreadsheet', parent) {
    return await this.findFile(key, mimeType) || (await this.api(DRIVE, 'POST', {
      name: title, mimeType, appProperties: { archiveKey: key, archiveNamespace: this.env.ARCHIVE_NAMESPACE || new URL(this.env.APP_URL).origin }, ...(parent ? { parents: [parent] } : {}),
    })).id;
  }
  async groupTarget(groupId) {
    const key = groupWorkbookKey(groupId);
    const existing = await one(this.env, `SELECT w.spreadsheet_id, m.sheet_id AS message_sheet_id,
      h.sheet_id AS ledger_sheet_id, h.title AS ledger_title, h.capacity AS ledger_capacity
      FROM workbooks w JOIN sheet_targets m ON m.month=w.month AND m.kind='messages'
      JOIN sheet_targets h ON h.month=w.month AND h.kind='history' WHERE w.month=?`, key);
    if (existing) return existing;

    const group = await one(this.env, 'SELECT display_name FROM chat_groups WHERE group_id=?', groupId);
    let folder = await setting(this.env, 'folder_id');
    if (!folder) {
      folder = await this.file('line-archive-folder', 'LINE Archive', 'application/vnd.google-apps.folder');
      await setSetting(this.env, 'folder_id', folder);
    }
    const bookId = await this.file(key, group?.display_name || `LINE Archive — ${groupId}`, undefined, folder);
    const meta = await this.api(`${ROOT}/${bookId}?fields=sheets(properties)`);
    const sheets = (meta.sheets || []).map(({ properties }) => properties);
    const ledger = sheets.find(({ title }) => title === LEDGER_TITLE);
    const messages = sheets.find(({ title }) => title === 'ข้อความ') || sheets.find(({ sheetId }) => sheetId !== ledger?.sheetId);
    const messageId = messages?.sheetId ?? 100;
    let ledgerId = ledger?.sheetId ?? 101;
    while (!ledger && (ledgerId === messageId || sheets.some(({ sheetId }) => sheetId === ledgerId))) ledgerId++;
    if (!ledger) {
      const properties = { sheetId: messageId, title: 'ข้อความ', gridProperties: { frozenRowCount: 1, columnCount: HEADERS.length } };
      await this.batch(bookId, [
        messages ? { updateSheetProperties: { properties, fields: 'title,gridProperties.frozenRowCount,gridProperties.columnCount' } }
          : { addSheet: { properties } },
        this.cellRequest({ sheet_id: messageId }, 1, HEADERS),
        { addSheet: { properties: { sheetId: ledgerId, title: LEDGER_TITLE, hidden: true,
          gridProperties: { rowCount: 100, columnCount: 1 } } } },
      ]);
    }
    await this.env.DB.batch([
      stmt(this.env, 'INSERT INTO workbooks(month,spreadsheet_id,created_at_ms) VALUES (?,?,?)', key, bookId, Date.now()),
      ...[['messages', messageId, 'ข้อความ'], ['history', ledgerId, LEDGER_TITLE]].map(([kind, id, title]) =>
        stmt(this.env, 'INSERT INTO sheet_targets(month,group_id,kind,sheet_id,title) VALUES (?,?,?,?,?)',
          key, groupId, kind, id, title)),
    ]);
    return { spreadsheet_id: bookId, message_sheet_id: messageId, ledger_sheet_id: ledgerId, ledger_title: LEDGER_TITLE, ledger_capacity: 100 };
  }
  async prepareEvent(event) {
    if (event.event_type === 'unsent') return null;
    const key = groupWorkbookKey(event.group_id);
    const reference = `event:${event.webhook_event_id}`;
    let row = (await one(this.env, `SELECT row_number FROM sheet_rows
      WHERE group_id=? AND kind='messages' AND reference_id=? AND month=?`,
    event.group_id, reference, key))?.row_number;

    if (!row) {
      // A pending event from the previous writer may already exist in a monthly file.
      const legacy = await one(this.env, `SELECT r.row_number, t.title, w.spreadsheet_id
        FROM sheet_rows r JOIN sheet_targets t USING(month,group_id,kind)
        JOIN workbooks w USING(month)
        WHERE r.group_id=? AND r.kind='history' AND r.reference_id=? AND w.expired=0`,
      event.group_id, event.webhook_event_id);
      if (legacy) {
        const cell = `A${legacy.row_number}`;
        try {
          const value = await this.values(legacy.spreadsheet_id, `${quote(legacy.title)}!${cell}:${cell}`);
          if (value[0]?.[0] === event.webhook_event_id) return null;
        } catch (error) {
          // A reserved row may be outside the old grid or the user may have removed the old file.
          if (![400, 404, 410].includes(error.status)) throw error;
        }
      }
    }

    const target = await this.groupTarget(event.group_id);
    if (row) {
      const meta = await this.api(`${ROOT}/${target.spreadsheet_id}?fields=sheets(properties)`);
      const ledger = meta.sheets.find(({ properties }) => properties.sheetId === target.ledger_sheet_id)?.properties;
      if (!ledger) throw new Error('ไม่พบแท็บระบบสำหรับตรวจรายการซ้ำ');
      if (row <= ledger.gridProperties.rowCount) {
        const cell = `A${row}`;
        const value = await this.values(target.spreadsheet_id, `${quote(ledger.title)}!${cell}:${cell}`);
        if (value[0]?.[0] === event.webhook_event_id) return null;
        if (value[0]?.[0]) throw new Error('แถวระบบมีเหตุการณ์อื่นอยู่แล้ว');
      }
    } else {
      const counter = await one(this.env, "SELECT next_row FROM sheet_targets WHERE month=? AND kind='history'", key);
      row = counter.next_row;
      await this.env.DB.batch([
        stmt(this.env, `INSERT INTO sheet_rows(group_id,kind,reference_id,month,row_number,recorded_at_ms)
          VALUES (?,'messages',?,?,?,?)`, event.group_id, reference, key, row, Date.now()),
        stmt(this.env, "UPDATE sheet_targets SET next_row=next_row+1 WHERE month=? AND kind='history'", key),
      ]);
    }

    const original = await enrichOriginal(this.env, await one(this.env,
      'SELECT * FROM messages WHERE group_id=? AND message_id=?', event.group_id, event.message_id));
    return {
      bookId: target.spreadsheet_id, target, row, groupId: event.group_id, eventId: event.webhook_event_id,
      values: [original?.sender_display_name || original?.sender_id || 'ไม่ทราบผู้ส่ง', event.text, thaiTime(event.event_at_ms)],
    };
  }
  async writePrepared(bookId, prepared) {
    const { target } = prepared[0];
    const requests = [];
    const maxRow = Math.max(...prepared.map(({ row }) => row));
    let capacity = target.ledger_capacity;
    if (maxRow > capacity) {
      const meta = await this.api(`${ROOT}/${bookId}?fields=sheets(properties)`);
      const ledger = meta.sheets.find(({ properties }) => properties.sheetId === target.ledger_sheet_id)?.properties;
      if (!ledger) throw new Error('ไม่พบแท็บระบบสำหรับตรวจรายการซ้ำ');
      const actual = ledger.gridProperties.rowCount;
      capacity = Math.max(actual, Math.ceil(maxRow / 100) * 100);
      if (capacity > actual) requests.push({ appendDimension: {
        sheetId: target.ledger_sheet_id, dimension: 'ROWS', length: capacity - actual,
      } });
    }
    requests.push({ appendCells: {
      sheetId: target.message_sheet_id,
      rows: prepared.map(({ values }) => ({ values: values.map((value) => ({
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
      await run(this.env, "UPDATE sheet_targets SET capacity=? WHERE month=? AND kind='history'",
        capacity, groupWorkbookKey(prepared[0].groupId));
    }
  }
}
