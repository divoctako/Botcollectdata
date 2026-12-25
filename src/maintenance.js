import { configuration } from './auth.js';
import { ARCHIVE_KEY, acquireLease, releaseLease, run, setSetting } from './store.js';

export async function maintain(env) {
  if (!configuration(env).google) return;
  const lock = await acquireLease(env, 'sheets');
  if (!lock) return;
  try {
    const now = Date.now();
    const cacheCutoff = now - Number(env.CACHE_DAYS || 7) * 86400_000;
    // Bound D1 deletion per minute; never delete an unacknowledged event.
    await run(env, `DELETE FROM message_events WHERE webhook_event_id IN
      (SELECT webhook_event_id FROM message_events WHERE sheets_synced_at_ms < ? LIMIT 100)`, cacheCutoff);
    await run(env, `DELETE FROM messages WHERE rowid IN (SELECT m.rowid FROM messages m
      WHERE received_at_ms < ? AND NOT EXISTS (SELECT 1 FROM message_events e
        WHERE e.group_id=m.group_id AND e.message_id=m.message_id) LIMIT 100)`, cacheCutoff);
    await run(env, `DELETE FROM sheet_rows WHERE rowid IN (SELECT r.rowid FROM sheet_rows r
      WHERE recorded_at_ms < ? AND month NOT LIKE 'group:%' AND month NOT LIKE '${ARCHIVE_KEY}%'
        AND (r.kind <> 'history' OR NOT EXISTS (SELECT 1 FROM message_events e
          WHERE e.webhook_event_id=r.reference_id AND e.sheets_synced_at_ms IS NULL))
        AND (r.kind <> 'messages' OR NOT EXISTS (SELECT 1 FROM message_events e
          WHERE e.group_id=r.group_id AND e.message_id=r.reference_id AND e.sheets_synced_at_ms IS NULL))
      LIMIT 200)`, cacheCutoff);
    await run(env, `DELETE FROM member_profiles WHERE rowid IN (SELECT rowid FROM member_profiles WHERE expires_at_ms < ? LIMIT 100)`, cacheCutoff);
    await setSetting(env, 'last_maintenance_at', now);
    await setSetting(env, 'maintenance_error', '');
  } catch (error) {
    await setSetting(env, 'maintenance_error', error.message.slice(0, 240));
  } finally { await releaseLease(env, 'sheets', lock); }
}
