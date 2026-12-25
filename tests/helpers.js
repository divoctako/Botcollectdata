import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { generateKeyPairSync } from 'node:crypto';

// Throwaway key generated per run; never a real credential.
export const testKey = generateKeyPairSync('rsa', { modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
export const SHEET_ID = 'test-spreadsheet-id-0001';

export function database({ initialize = true } = {}) {
  const db = new DatabaseSync(':memory:');
  if (initialize) for (const name of ['0001_chat_messages.sql', '0002_runtime.sql', '0003_cleanup_indexes.sql']) {
    db.exec(readFileSync(new URL(`../migrations/${name}`, import.meta.url), 'utf8'));
  }
  let queries = 0;
  const prepare = (sql, args = []) => ({
    bind: (...values) => prepare(sql, values),
    first: async (column) => { queries++; const row = db.prepare(sql).get(...args) ?? null; return column ? row?.[column] ?? null : row; },
    all: async () => { queries++; return { results: db.prepare(sql).all(...args), success: true }; },
    run: async () => { queries++; const result = db.prepare(sql).run(...args); return { meta: { changes: Number(result.changes) }, success: true }; },
  });
  return {
    prepare,
    batch: async (statements) => {
      db.exec('BEGIN');
      try { const results = []; for (const statement of statements) results.push(await statement.run()); db.exec('COMMIT'); return results; }
      catch (error) { db.exec('ROLLBACK'); throw error; }
    },
    exec: (sql) => db.exec(sql), close: () => db.close(),
    queryCount: () => queries, resetCount: () => { queries = 0; },
  };
}
export const testEnv = () => ({
  DB: database(), APP_URL: 'https://archive.example',
  SESSION_SECRET: 'test-session-secret-with-more-than-32-bytes',
  DASHBOARD_PASSWORD: 'correct horse battery',
  LINE_CHANNEL_SECRET: 'line-secret', LINE_CHANNEL_ACCESS_TOKEN: 'not-real',
  SPREADSHEET_ID: SHEET_ID, CACHE_DAYS: '7',
  GOOGLE_SERVICE_ACCOUNT_JSON: JSON.stringify({ client_email: 'bot@example.iam.gserviceaccount.com', private_key: testKey.privateKey }),
  ASSETS: { fetch: async () => new Response('static', { headers: { 'content-type': 'text/html' } }) },
});
export const context = () => {
  const pending = [];
  return { waitUntil: (promise) => pending.push(promise), finish: () => Promise.all(pending) };
};
