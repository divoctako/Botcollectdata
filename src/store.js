// Single live spreadsheet. Older 'group:<id>' and 'YYYY-MM' files are read-only history.
export const ARCHIVE_KEY = 'archive';
export const stmt = (env, sql, ...args) => {
  if (env._budget) env._budget.sql++;
  return env.DB.prepare(sql).bind(...args);
};
export const one = (env, sql, ...args) => stmt(env, sql, ...args).first();
export async function rows(env, sql, ...args) { return (await stmt(env, sql, ...args).all()).results; }
export const run = (env, sql, ...args) => stmt(env, sql, ...args).run();
export async function setting(env, key) { return (await one(env, 'SELECT value FROM settings WHERE key = ?', key))?.value ?? null; }
export const setSetting = (env, key, value) => run(env,
  'INSERT INTO settings(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', key, String(value));

export async function acquireLease(env, name, ttl = 90_000) {
  const token = crypto.randomUUID();
  const now = Date.now();
  const result = await stmt(env, `INSERT INTO leases(name,token,expires_at_ms) VALUES (?,?,?)
    ON CONFLICT(name) DO UPDATE SET token=excluded.token, expires_at_ms=excluded.expires_at_ms
    WHERE leases.expires_at_ms < ? RETURNING token`, name, token, now + ttl, now).first();
  return result?.token === token ? token : null;
}
export const releaseLease = (env, name, token) => run(env, 'DELETE FROM leases WHERE name=? AND token=?', name, token);

// Only what the status page shows. No group names, message text or file links.
export async function health(env, configured) {
  const pending = await one(env, `SELECT COUNT(*) AS count, MIN(received_at_ms) AS oldest
    FROM message_events WHERE sheets_synced_at_ms IS NULL`);
  const error = (await one(env, `SELECT last_error FROM message_events
    WHERE sheets_synced_at_ms IS NULL AND last_error IS NOT NULL ORDER BY next_attempt_at_ms DESC LIMIT 1`))?.last_error || '';
  let problem = null;
  if (!configured.line) problem = 'ยังไม่ได้ตั้งค่า LINE ใน Cloudflare';
  else if (!configured.google) problem = 'ยังไม่ได้ตั้งค่า GOOGLE_SERVICE_ACCOUNT_JSON หรือ SPREADSHEET_ID หรือค่าไม่ถูกต้อง';
  else if (error.startsWith('กุญแจ') || error.includes('oauth2.googleapis.com')) problem = 'กุญแจ Service Account ใช้ไม่ได้ ตรวจค่า GOOGLE_SERVICE_ACCOUNT_JSON';
  else if (error.includes('HTTP 403')) problem = 'บอตไม่มีสิทธิ์เขียนชีต ตรวจว่าแชร์ไฟล์ให้อีเมล Service Account เป็น Editor และเปิด Google Sheets API แล้ว';
  else if (error.includes('HTTP 404')) problem = 'ไม่พบไฟล์ชีต ตรวจค่า SPREADSHEET_ID';
  else if (error.startsWith('ไม่พบแท็บระบบ')) problem = 'แท็บระบบ _archive_events หายไปจากไฟล์ชีต กู้คืนจากประวัติเวอร์ชันของไฟล์';
  else if (pending.oldest && pending.oldest < Date.now() - 10 * 60_000) problem = 'มีรายการค้างนานเกิน 10 นาที ระบบยังลองส่งใหม่อัตโนมัติ';
  return {
    healthy: !problem, problem, pending: pending.count,
    lastSyncAt: Number(await setting(env, 'last_sync_at') || 0) || null,
  };
}
