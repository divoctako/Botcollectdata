import { base64url, hmacKey, readObject, signObject, unbase64, utf8 } from './crypto.js';
import { externalJson, HttpError } from './http.js';

const SCOPE = 'https://www.googleapis.com/auth/spreadsheets';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const SESSION_SECONDS = 30 * 86400;
const MIN_PASSWORD_LENGTH = 12;
export const KEY_ERROR = 'กุญแจ Service Account ใช้ไม่ได้';
const accessCache = new Map();

// ---- Google: the bot writes as a service account, independent of the web page.
function serviceAccount(env) {
  try {
    const { client_email: email, private_key: key } = JSON.parse(env.GOOGLE_SERVICE_ACCOUNT_JSON);
    return typeof email === 'string' && typeof key === 'string' ? { email, key } : null;
  } catch { return null; }
}
// Accept either the bare ID or the whole address copied from the browser.
export function spreadsheetId(env) {
  const value = env.SPREADSHEET_ID?.trim() || '';
  const id = value.match(/\/spreadsheets\/d\/([\w-]+)/)?.[1] ?? value;
  return /^[\w-]{20,}$/.test(id) ? id : null;
}
export function configuration(env) {
  return {
    google: Boolean(serviceAccount(env) && spreadsheetId(env)),
    line: Boolean(env.LINE_CHANNEL_SECRET && env.LINE_CHANNEL_ACCESS_TOKEN),
    web: Boolean(env.DASHBOARD_PASSWORD?.length >= MIN_PASSWORD_LENGTH && env.SESSION_SECRET?.length >= 32),
  };
}
export async function googleToken(env) {
  const account = serviceAccount(env);
  if (!account) throw new Error(KEY_ERROR);
  const cached = accessCache.get(account.key);
  if (cached?.expires > Date.now()) return cached.token;
  let assertion;
  try {
    const pem = account.key.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
    const key = await crypto.subtle.importKey('pkcs8', unbase64(pem),
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
    const now = Math.floor(Date.now() / 1000);
    const encode = (value) => base64url(utf8(JSON.stringify(value)));
    const payload = `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode({
      iss: account.email, scope: SCOPE, aud: TOKEN_URL, iat: now, exp: now + 3600 })}`;
    assertion = `${payload}.${base64url(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, utf8(payload)))}`;
  } catch { throw new Error(KEY_ERROR); }
  const result = await externalJson(TOKEN_URL, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
  });
  accessCache.set(account.key, { token: result.access_token, expires: Date.now() + (result.expires_in - 60) * 1000 });
  return result.access_token;
}

// ---- Web page: one shared password, then a signed cookie.
// Including the password in the signing key ends every session when it changes.
const sessionKey = (env) => `${env.SESSION_SECRET}\n${env.DASHBOARD_PASSWORD}`;
function cookie(env, value, maxAge) {
  return `archive_session=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${env.APP_URL.startsWith('https://') ? '; Secure' : ''}`;
}
export async function hasSession(request, env) {
  if (!configuration(env).web) return false;
  const value = request.headers.get('cookie')?.split(';').map((s) => s.trim())
    .find((s) => s.startsWith('archive_session='))?.slice('archive_session='.length);
  return (await readObject(value, sessionKey(env)))?.purpose === 'session';
}
export async function requireSession(request, env) {
  if (!await hasSession(request, env)) throw new HttpError(401, 'กรุณาใส่รหัสผ่านอีกครั้ง');
}
// Per-isolate only: a D1 counter would let strangers use up the write quota
// that message ingestion depends on. The minimum length does the heavy lifting.
const failures = new Map();
const FAILURE_WINDOW = 15 * 60_000;
const MAX_FAILURES = 10;
export async function login(request, env) {
  if (!configuration(env).web) throw new HttpError(503, 'ยังไม่ได้ตั้งรหัสผ่านหน้าเว็บ หรือรหัสสั้นกว่า 12 ตัวอักษร');
  const ip = request.headers.get('cf-connecting-ip') || 'unknown';
  const now = Date.now();
  let record = failures.get(ip);
  if (!record || record.until < now) record = { count: 0, until: now + FAILURE_WINDOW };
  if (record.count >= MAX_FAILURES) throw new HttpError(429, 'ใส่รหัสผิดหลายครั้ง กรุณารอ 15 นาทีแล้วลองใหม่');
  if (Number(request.headers.get('content-length') || 0) > 2000) throw new HttpError(413, 'ข้อมูลใหญ่เกินกำหนด');
  let password;
  try { ({ password } = await request.json()); } catch { /* handled below */ }
  if (typeof password !== 'string') throw new HttpError(400, 'กรุณาใส่รหัสผ่าน');
  // HMAC verification compares in constant time.
  const key = await hmacKey(env.SESSION_SECRET);
  const expected = await crypto.subtle.sign('HMAC', key, utf8(env.DASHBOARD_PASSWORD));
  if (!await crypto.subtle.verify('HMAC', key, expected, utf8(password))) {
    if (failures.size > 1000) failures.clear();
    record.count++; failures.set(ip, record);
    throw new HttpError(401, 'รหัสผ่านไม่ถูกต้อง');
  }
  failures.delete(ip);
  const session = await signObject({ purpose: 'session', exp: now + SESSION_SECONDS * 1000 }, sessionKey(env));
  return new Response(null, { status: 204, headers: { 'set-cookie': cookie(env, session, SESSION_SECONDS), 'cache-control': 'no-store' } });
}
export function logout(env) {
  return new Response(null, { status: 204, headers: { 'set-cookie': cookie(env, '', 0), 'cache-control': 'no-store' } });
}
