import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/worker.js';
import { base64, hmacKey, signObject, utf8 } from '../src/crypto.js';
import { testEnv, context, testKey } from './helpers.js';
import { normalizeEvent, ingest } from '../src/line.js';
import { one, run } from '../src/store.js';
import { projectMessage, thaiTime } from '../src/projection.js';
import { configuration, googleToken, spreadsheetId } from '../src/auth.js';
import { createVerify } from 'node:crypto';

const envs = [];
function env({ google = false } = {}) {
  const value = testEnv(); if (!google) delete value.GOOGLE_SERVICE_ACCOUNT_JSON; // no background sync
  envs.push(value); return value;
}
afterEach(() => { while (envs.length) envs.pop().DB.close(); });
const textEvent = (extra = {}) => ({ type: 'message', timestamp: Date.now(), webhookEventId: 'e1',
  source: { type: 'group', groupId: 'g1', userId: 'u1' }, message: { id: '9007199254740993', type: 'text', text: '=IMPORTXML("private")', quotedMessageId: 'before-bot' }, ...extra });
async function seedProfiles(e) {
  await run(e, 'INSERT INTO chat_groups VALUES (?,?,1,?)', 'g1', 'ทดสอบ', Date.now());
  await run(e, 'INSERT INTO member_profiles VALUES (?,?,?,?)', 'g1', 'u1', 'คุณเอ', Date.now() + 86400_000);
}

test('LINE signature rejects forged webhook and accepts an empty verification event', async () => {
  const e = env(); const ctx = context();
  let response = await worker.fetch(new Request(`${e.APP_URL}/webhooks/line`, { method: 'POST', body: '{"events":[]}' }), e, ctx);
  assert.equal(response.status, 401);
  const body = JSON.stringify({ events: [] });
  const signature = base64(await crypto.subtle.sign('HMAC', await hmacKey(e.LINE_CHANNEL_SECRET), utf8(body)));
  response = await worker.fetch(new Request(`${e.APP_URL}/webhooks/line`, { method: 'POST', body, headers: { 'x-line-signature': signature } }), e, ctx);
  assert.equal(response.status, 200); await ctx.finish();
});

test('signed Thai webhook is durable before acknowledgement and redelivery does not duplicate it', async () => {
  const e = env(); await seedProfiles(e); const ctx = context();
  const body = JSON.stringify({ events: [textEvent()] });
  const signature = base64(await crypto.subtle.sign('HMAC', await hmacKey(e.LINE_CHANNEL_SECRET), utf8(body)));
  for (let i = 0; i < 2; i++) {
    const response = await worker.fetch(new Request(`${e.APP_URL}/webhooks/line`, { method: 'POST', body, headers: { 'x-line-signature': signature } }), e, ctx);
    assert.equal(response.status, 200);
  }
  await ctx.finish();
  const row = await one(e, 'SELECT * FROM messages');
  assert.equal(row.sender_display_name, 'คุณเอ'); assert.equal(row.replied_to_message_id, 'before-bot');
  assert.equal(row.original_text, '=IMPORTXML("private")');
  assert.equal((await one(e, 'SELECT COUNT(*) AS n FROM message_events')).n, 1);
});

test('non-text and one-to-one events are ignored', () => {
  assert.equal(normalizeEvent(textEvent({ message: { type: 'image', id: '1' } })), null);
  assert.equal(normalizeEvent(textEvent({ source: { type: 'user', userId: '1' } })), null);
});

test('out-of-order edits and unsend preserve original identity and source time', async () => {
  const e = env(); await seedProfiles(e);
  await ingest(e, normalizeEvent(textEvent({ type: 'messageEdited', webhookEventId: 'e2', message: { type: 'text', id: '9007199254740993', text: 'ใหม่' } })));
  await ingest(e, normalizeEvent(textEvent()));
  await ingest(e, normalizeEvent({ ...textEvent(), type: 'unsend', webhookEventId: 'e3', unsend: { messageId: '9007199254740993' } }));
  const result = await one(e, 'SELECT * FROM message_current');
  assert.equal(result.current_text, 'ใหม่'); assert.equal(result.message_status, 'unsent');
  assert.equal(result.version_count, 2); assert.equal(result.sender_id, 'u1');
});

const post = (e, path, body, headers = {}) => worker.fetch(new Request(`${e.APP_URL}${path}`, { method: 'POST',
  headers: { origin: e.APP_URL, 'content-type': 'application/json', ...headers }, body: body && JSON.stringify(body) }), e, context());
const status = async (e, cookie) => (await worker.fetch(new Request(`${e.APP_URL}/api/status`, { headers: cookie ? { cookie } : {} }), e, context())).json();

test('status needs the password and never exposes groups, text or file links', async () => {
  const e = env({ google: true }); await seedProfiles(e); await ingest(e, normalizeEvent(textEvent()));
  assert.deepEqual(await status(e), { authenticated: false, ready: true });
  assert.equal((await post(e, '/auth/login', { password: 'wrong' })).status, 401);
  assert.equal((await post(e, '/auth/login', {})).status, 400);
  assert.equal((await post(e, '/auth/login', { password: e.DASHBOARD_PASSWORD }, { origin: 'https://evil.example' })).status, 403);
  const response = await post(e, '/auth/login', { password: e.DASHBOARD_PASSWORD });
  assert.equal(response.status, 204); assert.equal(response.headers.get('x-frame-options'), 'DENY');
  assert.match(response.headers.get('set-cookie'), /HttpOnly; SameSite=Strict; Max-Age=2592000; Secure/);
  const cookie = response.headers.get('set-cookie').split(';')[0];
  assert.deepEqual(await status(e, cookie), { authenticated: true, healthy: true, problem: null, pending: 1, lastSyncAt: null });
  // Changing the password ends existing sessions; other signed tokens are not sessions.
  assert.equal((await status({ ...e, DASHBOARD_PASSWORD: 'another long password' }, cookie)).authenticated, false);
  const internal = await signObject({ purpose: 'internal-drain', exp: Date.now() + 60_000 }, e.SESSION_SECRET);
  assert.equal((await status(e, `archive_session=${internal}`)).authenticated, false);
});

test('short passwords are refused and repeated guesses are slowed down', async () => {
  const e = env(); const short = { ...e, DASHBOARD_PASSWORD: 'short' };
  assert.equal((await status(short)).ready, false);
  assert.equal((await post(short, '/auth/login', { password: 'short' })).status, 503);
  const ip = { 'cf-connecting-ip': '203.0.113.9' };
  for (let i = 0; i < 10; i++) assert.equal((await post(e, '/auth/login', { password: `no-${i}` }, ip)).status, 401);
  assert.equal((await post(e, '/auth/login', { password: e.DASHBOARD_PASSWORD }, ip)).status, 429);
  assert.equal((await post(e, '/auth/login', { password: e.DASHBOARD_PASSWORD }, { 'cf-connecting-ip': '203.0.113.10' })).status, 204);
});

test('removed Google login and retry routes are gone', async () => {
  const e = env();
  assert.equal((await post(e, '/api/retry')).status, 404);
  assert.equal((await worker.fetch(new Request(`${e.APP_URL}/auth/google`), e, context())).status, 404);
});

test('status explains configuration and sharing problems', async () => {
  const e = env({ google: true }); await seedProfiles(e); await ingest(e, normalizeEvent(textEvent()));
  const cookie = (await post(e, '/auth/login', { password: e.DASHBOARD_PASSWORD })).headers.get('set-cookie').split(';')[0];
  await run(e, "UPDATE message_events SET last_error='External API sheets.googleapis.com: HTTP 403'");
  let result = await status(e, cookie); assert.equal(result.healthy, false); assert.match(result.problem, /Editor/);
  await run(e, "UPDATE message_events SET last_error=NULL,received_at_ms=1");
  assert.match((await status(e, cookie)).problem, /10 นาที/);
  assert.match((await status({ ...e, SPREADSHEET_ID: '' }, cookie)).problem, /SPREADSHEET_ID/);
});

test('service account signs a valid token request and reuses the token', async (t) => {
  const e = env({ google: true }); let calls = 0;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls++; assert.equal(String(url), 'https://oauth2.googleapis.com/token');
    const [head, body, signature] = init.body.get('assertion').split('.');
    assert.ok(createVerify('RSA-SHA256').update(`${head}.${body}`).verify(testKey.publicKey, signature, 'base64url'));
    const claims = JSON.parse(Buffer.from(body, 'base64url'));
    assert.equal(claims.iss, 'bot@example.iam.gserviceaccount.com');
    assert.equal(claims.scope, 'https://www.googleapis.com/auth/spreadsheets'); assert.equal(claims.exp - claims.iat, 3600);
    return Response.json({ access_token: 'token', expires_in: 3600 });
  });
  assert.equal(await googleToken(e), 'token'); assert.equal(await googleToken(e), 'token'); assert.equal(calls, 1);
  const broken = { ...e, GOOGLE_SERVICE_ACCOUNT_JSON: '{"client_email":"a","private_key":"secret-broken"}' };
  await assert.rejects(() => googleToken(broken), (error) => !error.message.includes('secret-broken'));
});

test('spreadsheet setting accepts an ID or a pasted address', () => {
  const id = '1AbCdEfGhIjKlMnOpQrStUvWxYz_-0123456789';
  assert.equal(spreadsheetId({ SPREADSHEET_ID: ` ${id} ` }), id);
  assert.equal(spreadsheetId({ SPREADSHEET_ID: `https://docs.google.com/spreadsheets/d/${id}/edit?gid=0#gid=0` }), id);
  assert.equal(spreadsheetId({ SPREADSHEET_ID: 'https://example.com/' }), null);
  assert.equal(configuration({ SPREADSHEET_ID: id, GOOGLE_SERVICE_ACCOUNT_JSON: 'not json' }).google, false);
});

test('projection uses event time, maintains one identity and keeps unsent text', () => {
  const original = { group_id: 'g', message_id: 'm', sent_at_ms: 64_800_123, original_text: 'เดิม' };
  let current = projectMessage(null, original, { event_type: 'edited', event_at_ms: 200, webhook_event_id: 'e2', text: 'ใหม่สุด' });
  current = projectMessage(current, original, { event_type: 'edited', event_at_ms: 100, webhook_event_id: 'e1', text: 'เก่ากว่า' });
  current = projectMessage(current, original, { event_type: 'unsent', event_at_ms: 300 });
  assert.equal(current.current_text, 'ใหม่สุด'); assert.equal(current.version_count, 3); assert.equal(current.message_status, 'unsent');
  assert.equal(thaiTime(original.sent_at_ms), '1970-01-02T01:00:00.123+07:00');
});

test('a 100-event webhook is stored in bounded SQL batches and remains idempotent', async () => {
  const e = env(); const ctx = context();
  const events = Array.from({ length: 100 }, (_, i) => textEvent({ webhookEventId: `bulk-${i}`,
    source: { type: 'group', groupId: `g${i}`, userId: `u${i}` }, message: { type: 'text', id: `${i}`, text: `ข้อความ ${i}` } }));
  const body = JSON.stringify({ events });
  const signature = base64(await crypto.subtle.sign('HMAC', await hmacKey(e.LINE_CHANNEL_SECRET), utf8(body)));
  for (let i = 0; i < 2; i++) {
    e.DB.resetCount();
    const response = await worker.fetch(new Request(`${e.APP_URL}/webhooks/line`, { method: 'POST', body, headers: { 'x-line-signature': signature } }), e, ctx);
    assert.equal(response.status, 200); await ctx.finish();
    assert.ok(e.DB.queryCount() < 50, `D1 query count ${e.DB.queryCount()}`);
  }
  assert.equal((await one(e, 'SELECT COUNT(*) AS n FROM messages')).n, 100);
  assert.equal((await one(e, 'SELECT COUNT(*) AS n FROM message_events')).n, 100);
});
