import { configuration } from './auth.js';
import { GoogleSheets } from './sheets.js';
import { acquireLease, releaseLease, rows, stmt } from './store.js';

export async function drain(env, options = {}) {
  if (!configuration(env).google) return { processed: 0, waitingForGoogle: true };
  const token = await acquireLease(env, 'sheets');
  if (!token) return { processed: 0, busy: true };
  const deadline = Date.now() + 22_000;
  const sheets = options.sheets || new GoogleSheets(env, token);
  let processed = 0;
  try {
    const events = await rows(env, `SELECT * FROM message_events WHERE sheets_synced_at_ms IS NULL
      AND next_attempt_at_ms <= ? ORDER BY received_at_ms, event_at_ms, webhook_event_id LIMIT 4`, Date.now());
    let attempted = 0;
    let blocked = false;
    const pendingByBook = new Map();
    // One shared file: missing access or a missing file affects every event.
    const serviceBlocked = (error) => [401, 403, 404, 429].includes(error.status);
    const retry = async (items, error) => {
      const now = Date.now();
      await env.DB.batch(items.map((event) => {
        const attempts = event.attempts + 1;
        const delay = Math.min(600_000, 15_000 * 2 ** Math.min(attempts, 8));
        return stmt(env, `UPDATE message_events SET attempts=?,last_error=?,next_attempt_at_ms=?
          WHERE webhook_event_id=?`, attempts, error.message.slice(0, 240), now + delay, event.webhook_event_id);
      }));
      blocked = serviceBlocked(error);
    };
    const complete = async (items, wroteToSheet) => {
      const now = Date.now();
      await env.DB.batch([
        stmt(env, `UPDATE message_events SET sheets_synced_at_ms=?,last_error=NULL
          WHERE webhook_event_id IN (${items.map(() => '?').join(',')})`, now,
        ...items.map(({ webhook_event_id }) => webhook_event_id)),
        stmt(env, `INSERT INTO settings(key,value) VALUES ('synced_events',?)
          ON CONFLICT(key) DO UPDATE SET value=CAST(CAST(value AS INTEGER)+CAST(excluded.value AS INTEGER) AS TEXT)`,
        String(items.length)),
        ...(wroteToSheet ? [
          stmt(env, `INSERT INTO settings(key,value) VALUES ('last_sync_at',?)
            ON CONFLICT(key) DO UPDATE SET value=excluded.value`, String(now)),
          // This write proves access works, so older access errors are out of date:
          // stop reporting them and send that backlog now instead of after its delay.
          stmt(env, `UPDATE message_events SET last_error=NULL,next_attempt_at_ms=0
            WHERE sheets_synced_at_ms IS NULL AND (last_error LIKE 'กุญแจ%' OR last_error LIKE '%Google%'
              OR last_error LIKE 'External API oauth2.googleapis.com%'
              OR last_error LIKE 'External API %.googleapis.com: HTTP 401'
              OR last_error LIKE 'External API %.googleapis.com: HTTP 403'
              OR last_error LIKE 'External API %.googleapis.com: HTTP 404')`),
        ] : []),
      ]);
      processed += items.length;
    };

    const completeWithoutWriting = [];
    for (const event of events) {
      if (Date.now() >= deadline || blocked || env._budget?.sql >= 23) break;
      attempted++;
      try {
        const prepared = await sheets.prepareEvent(event);
        if (!prepared) {
          completeWithoutWriting.push(event);
          continue;
        }
        const items = pendingByBook.get(prepared.bookId) || [];
        items.push({ event, prepared });
        pendingByBook.set(prepared.bookId, items);
      } catch (error) {
        await retry([event], error);
      }
    }
    if (completeWithoutWriting.length) await complete(completeWithoutWriting, false);
    const send = async (bookId, items) => {
      if (Date.now() >= deadline || blocked || env._budget?.sql >= 30) return;
      try {
        await sheets.writePrepared(bookId, items.map(({ prepared }) => prepared));
      } catch (error) {
        // Sheets applies a batch atomically. Isolate a rejected row when possible.
        if (error.status === 400 && items.length > 1) {
          for (const item of items) await send(bookId, [item]);
        } else {
          await retry(items.map(({ event }) => event), error);
        }
        return;
      }
      await complete(items.map(({ event }) => event), true);
    };
    for (const [bookId, items] of pendingByBook) await send(bookId, items);
    return { processed, attempted, blocked };
  } finally { await releaseLease(env, 'sheets', token); }
}
