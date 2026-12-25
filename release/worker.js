// LINE Archive — self-contained Cloudflare Dashboard deployment bundle.
// Generated from src/ and public/. Contains no account credentials.

// src/http.js
var HttpError = class extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
};
function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers }
  });
}
var CONTENT_SECURITY_POLICY = "default-src 'self'; script-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
function secure(response) {
  const headers = new Headers(response.headers);
  headers.set("x-content-type-options", "nosniff");
  headers.set("referrer-policy", "no-referrer");
  headers.set("x-frame-options", "DENY");
  headers.set("content-security-policy", CONTENT_SECURITY_POLICY);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
async function externalJson(url, init = {}) {
  const response = await fetch(url, { ...init, signal: init.signal ?? AbortSignal.timeout(1e4) });
  if (!response.ok) {
    const error = new Error(`External API ${new URL(url).hostname}: HTTP ${response.status}`);
    error.status = response.status;
    throw error;
  }
  return response.status === 204 ? {} : response.json();
}
function requireSameOrigin(request, env) {
  if (request.headers.get("origin") !== new URL(env.APP_URL).origin) {
    throw new HttpError(403, "คำขอไม่ได้มาจากหน้าเว็บนี้");
  }
}

// src/crypto.js
var encoder = new TextEncoder();
var utf8 = (value) => encoder.encode(value);
function base64(bytes) {
  return btoa(Array.from(new Uint8Array(bytes), (n) => String.fromCharCode(n)).join(""));
}
var base64url = (bytes) => base64(bytes).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
function unbase64(value) {
  return Uint8Array.from(atob(value.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));
}
async function hmacKey(secret) {
  return crypto.subtle.importKey("raw", utf8(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}
async function signObject(value, secret) {
  const payload = base64url(utf8(JSON.stringify(value)));
  const signature = await crypto.subtle.sign("HMAC", await hmacKey(secret), utf8(payload));
  return `${payload}.${base64url(signature)}`;
}
async function readObject(token, secret, now = Date.now()) {
  if (!token || !secret) return null;
  try {
    const parts = token.split(".");
    if (parts.length !== 2) return null;
    if (!await crypto.subtle.verify("HMAC", await hmacKey(secret), unbase64(parts[1]), utf8(parts[0]))) return null;
    const data = JSON.parse(new TextDecoder().decode(unbase64(parts[0])));
    return Number.isFinite(data.exp) && data.exp > now ? data : null;
  } catch {
    return null;
  }
}

// src/auth.js
var SCOPE = "https://www.googleapis.com/auth/spreadsheets";
var TOKEN_URL = "https://oauth2.googleapis.com/token";
var SESSION_SECONDS = 30 * 86400;
var MIN_PASSWORD_LENGTH = 12;
var KEY_ERROR = "กุญแจ Service Account ใช้ไม่ได้";
var accessCache = /* @__PURE__ */ new Map();
function serviceAccount(env) {
  try {
    const { client_email: email, private_key: key } = JSON.parse(env.GOOGLE_SERVICE_ACCOUNT_JSON);
    return typeof email === "string" && typeof key === "string" ? { email, key } : null;
  } catch {
    return null;
  }
}
function spreadsheetId(env) {
  const value = env.SPREADSHEET_ID?.trim() || "";
  const id = value.match(/\/spreadsheets\/d\/([\w-]+)/)?.[1] ?? value;
  return /^[\w-]{20,}$/.test(id) ? id : null;
}
function configuration(env) {
  return {
    google: Boolean(serviceAccount(env) && spreadsheetId(env)),
    line: Boolean(env.LINE_CHANNEL_SECRET && env.LINE_CHANNEL_ACCESS_TOKEN),
    web: Boolean(env.DASHBOARD_PASSWORD?.length >= MIN_PASSWORD_LENGTH && env.SESSION_SECRET?.length >= 32)
  };
}
async function googleToken(env) {
  const account = serviceAccount(env);
  if (!account) throw new Error(KEY_ERROR);
  const cached = accessCache.get(account.key);
  if (cached?.expires > Date.now()) return cached.token;
  let assertion;
  try {
    const pem = account.key.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
    const key = await crypto.subtle.importKey(
      "pkcs8",
      unbase64(pem),
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["sign"]
    );
    const now = Math.floor(Date.now() / 1e3);
    const encode = (value) => base64url(utf8(JSON.stringify(value)));
    const payload = `${encode({ alg: "RS256", typ: "JWT" })}.${encode({
      iss: account.email,
      scope: SCOPE,
      aud: TOKEN_URL,
      iat: now,
      exp: now + 3600
    })}`;
    assertion = `${payload}.${base64url(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, utf8(payload)))}`;
  } catch {
    throw new Error(KEY_ERROR);
  }
  const result = await externalJson(TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion })
  });
  accessCache.set(account.key, { token: result.access_token, expires: Date.now() + (result.expires_in - 60) * 1e3 });
  return result.access_token;
}
var sessionKey = (env) => `${env.SESSION_SECRET}
${env.DASHBOARD_PASSWORD}`;
function cookie(env, value, maxAge) {
  return `archive_session=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${env.APP_URL.startsWith("https://") ? "; Secure" : ""}`;
}
async function hasSession(request, env) {
  if (!configuration(env).web) return false;
  const value = request.headers.get("cookie")?.split(";").map((s) => s.trim()).find((s) => s.startsWith("archive_session="))?.slice("archive_session=".length);
  return (await readObject(value, sessionKey(env)))?.purpose === "session";
}
async function requireSession(request, env) {
  if (!await hasSession(request, env)) throw new HttpError(401, "กรุณาใส่รหัสผ่านอีกครั้ง");
}
var failures = /* @__PURE__ */ new Map();
var FAILURE_WINDOW = 15 * 6e4;
var MAX_FAILURES = 10;
async function login(request, env) {
  if (!configuration(env).web) throw new HttpError(503, "ยังไม่ได้ตั้งรหัสผ่านหน้าเว็บ หรือรหัสสั้นกว่า 12 ตัวอักษร");
  const ip = request.headers.get("cf-connecting-ip") || "unknown";
  const now = Date.now();
  let record = failures.get(ip);
  if (!record || record.until < now) record = { count: 0, until: now + FAILURE_WINDOW };
  if (record.count >= MAX_FAILURES) throw new HttpError(429, "ใส่รหัสผิดหลายครั้ง กรุณารอ 15 นาทีแล้วลองใหม่");
  if (Number(request.headers.get("content-length") || 0) > 2e3) throw new HttpError(413, "ข้อมูลใหญ่เกินกำหนด");
  let password;
  try {
    ({ password } = await request.json());
  } catch {
  }
  if (typeof password !== "string") throw new HttpError(400, "กรุณาใส่รหัสผ่าน");
  const key = await hmacKey(env.SESSION_SECRET);
  const expected = await crypto.subtle.sign("HMAC", key, utf8(env.DASHBOARD_PASSWORD));
  if (!await crypto.subtle.verify("HMAC", key, expected, utf8(password))) {
    if (failures.size > 1e3) failures.clear();
    record.count++;
    failures.set(ip, record);
    throw new HttpError(401, "รหัสผ่านไม่ถูกต้อง");
  }
  failures.delete(ip);
  const session = await signObject({ purpose: "session", exp: now + SESSION_SECONDS * 1e3 }, sessionKey(env));
  return new Response(null, { status: 204, headers: { "set-cookie": cookie(env, session, SESSION_SECONDS), "cache-control": "no-store" } });
}
function logout(env) {
  return new Response(null, { status: 204, headers: { "set-cookie": cookie(env, "", 0), "cache-control": "no-store" } });
}

// src/store.js
var ARCHIVE_KEY = "archive";
var stmt = (env, sql, ...args) => {
  if (env._budget) env._budget.sql++;
  return env.DB.prepare(sql).bind(...args);
};
var one = (env, sql, ...args) => stmt(env, sql, ...args).first();
async function rows(env, sql, ...args) {
  return (await stmt(env, sql, ...args).all()).results;
}
var run = (env, sql, ...args) => stmt(env, sql, ...args).run();
async function setting(env, key) {
  return (await one(env, "SELECT value FROM settings WHERE key = ?", key))?.value ?? null;
}
var setSetting = (env, key, value) => run(
  env,
  "INSERT INTO settings(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
  key,
  String(value)
);
async function acquireLease(env, name, ttl = 9e4) {
  const token = crypto.randomUUID();
  const now = Date.now();
  const result = await stmt(env, `INSERT INTO leases(name,token,expires_at_ms) VALUES (?,?,?)
    ON CONFLICT(name) DO UPDATE SET token=excluded.token, expires_at_ms=excluded.expires_at_ms
    WHERE leases.expires_at_ms < ? RETURNING token`, name, token, now + ttl, now).first();
  return result?.token === token ? token : null;
}
var releaseLease = (env, name, token) => run(env, "DELETE FROM leases WHERE name=? AND token=?", name, token);
async function health(env, configured) {
  const pending = await one(env, `SELECT COUNT(*) AS count, MIN(received_at_ms) AS oldest
    FROM message_events WHERE sheets_synced_at_ms IS NULL`);
  const error = (await one(env, `SELECT last_error FROM message_events
    WHERE sheets_synced_at_ms IS NULL AND last_error IS NOT NULL ORDER BY next_attempt_at_ms DESC LIMIT 1`))?.last_error || "";
  let problem = null;
  if (!configured.line) problem = "ยังไม่ได้ตั้งค่า LINE ใน Cloudflare";
  else if (!configured.google) problem = "ยังไม่ได้ตั้งค่า GOOGLE_SERVICE_ACCOUNT_JSON หรือ SPREADSHEET_ID หรือค่าไม่ถูกต้อง";
  else if (error.startsWith("กุญแจ") || error.includes("oauth2.googleapis.com")) problem = "กุญแจ Service Account ใช้ไม่ได้ ตรวจค่า GOOGLE_SERVICE_ACCOUNT_JSON";
  else if (error.includes("HTTP 403")) problem = "บอตไม่มีสิทธิ์เขียนชีต ตรวจว่าแชร์ไฟล์ให้อีเมล Service Account เป็น Editor และเปิด Google Sheets API แล้ว";
  else if (error.includes("HTTP 404")) problem = "ไม่พบไฟล์ชีต ตรวจค่า SPREADSHEET_ID";
  else if (error.startsWith("ไม่พบแท็บระบบ")) problem = "แท็บระบบ _archive_events หายไปจากไฟล์ชีต กู้คืนจากประวัติเวอร์ชันของไฟล์";
  else if (pending.oldest && pending.oldest < Date.now() - 10 * 6e4) problem = "มีรายการค้างนานเกิน 10 นาที ระบบยังลองส่งใหม่อัตโนมัติ";
  return {
    healthy: !problem,
    problem,
    pending: pending.count,
    lastSyncAt: Number(await setting(env, "last_sync_at") || 0) || null
  };
}

// src/line.js
async function validLineSignature(raw, signature, secret) {
  if (!signature || !secret) return false;
  try {
    return await crypto.subtle.verify("HMAC", await hmacKey(secret), unbase64(signature), utf8(raw));
  } catch {
    return false;
  }
}
function normalizeEvent(event, now = Date.now()) {
  if (!event || typeof event !== "object") return null;
  if (event.source?.type !== "group" || typeof event.source.groupId !== "string") return null;
  const base = { groupId: event.source.groupId, senderId: event.source.userId ?? null, now };
  if (["join", "leave"].includes(event.type)) return { ...base, type: event.type };
  let type;
  let messageId;
  let text = null;
  if (["message", "messageEdited"].includes(event.type) && event.message?.type === "text") {
    type = event.type === "message" ? "received" : "edited";
    messageId = event.message.id;
    text = event.message.text;
    if (typeof text !== "string" || text.length > 3e4) return null;
  } else if (event.type === "unsend") {
    type = "unsent";
    messageId = event.unsend?.messageId;
  } else return null;
  if (!event.webhookEventId || typeof messageId !== "string" || !Number.isSafeInteger(event.timestamp) || event.timestamp < 0) return null;
  return {
    ...base,
    type,
    messageId,
    text,
    eventId: event.webhookEventId,
    timestamp: event.timestamp,
    repliedTo: event.message?.quotedMessageId ?? null
  };
}
async function lineGet(env, path) {
  return externalJson(`https://api.line.me/v2/bot/${path}`, {
    headers: { authorization: `Bearer ${env.LINE_CHANNEL_ACCESS_TOKEN}` },
    signal: AbortSignal.timeout(2500)
  });
}
async function groupName(env, groupId) {
  const existing = await one(env, "SELECT * FROM chat_groups WHERE group_id=?", groupId);
  if (existing?.display_name && existing.updated_at_ms > Date.now() - 864e5) return existing.display_name;
  try {
    return (await lineGet(env, `group/${encodeURIComponent(groupId)}/summary`)).groupName ?? existing?.display_name ?? null;
  } catch {
    return existing?.display_name ?? null;
  }
}
async function senderName(env, event) {
  if (!event.senderId) return null;
  const cached = await one(env, "SELECT * FROM member_profiles WHERE group_id=? AND sender_id=?", event.groupId, event.senderId);
  if (cached?.expires_at_ms > Date.now()) return cached.display_name;
  let name = cached?.display_name ?? null;
  try {
    name = (await lineGet(env, `group/${encodeURIComponent(event.groupId)}/member/${encodeURIComponent(event.senderId)}`)).displayName ?? name;
  } catch {
  }
  await run(
    env,
    `INSERT INTO member_profiles VALUES (?,?,?,?) ON CONFLICT(group_id,sender_id)
    DO UPDATE SET display_name=excluded.display_name,expires_at_ms=excluded.expires_at_ms`,
    event.groupId,
    event.senderId,
    name,
    Date.now() + (name ? 864e5 : 36e5)
  );
  return name;
}
async function enrichOriginal(env, original) {
  if (!original || original.sender_display_name || !original.sender_id) return original;
  const name = await senderName(env, { groupId: original.group_id, senderId: original.sender_id });
  if (name) {
    await run(
      env,
      "UPDATE messages SET sender_display_name=? WHERE group_id=? AND message_id=? AND sender_display_name IS NULL",
      name,
      original.group_id,
      original.message_id
    );
    return { ...original, sender_display_name: name };
  }
  return original;
}
async function ingestLargeBatch(env, events) {
  const statements = [];
  const groups = /* @__PURE__ */ new Map();
  for (const event of events) groups.set(event.groupId, event);
  const groupList = [...groups.values()];
  for (let i = 0; i < groupList.length; i += 20) {
    const chunk = groupList.slice(i, i + 20);
    statements.push(stmt(
      env,
      `INSERT INTO chat_groups(group_id,active,updated_at_ms) VALUES
      ${chunk.map(() => "(?,?,?)").join(",")} ON CONFLICT(group_id) DO UPDATE SET
      active=excluded.active,updated_at_ms=excluded.updated_at_ms`,
      ...chunk.flatMap((e) => [e.groupId, e.type === "leave" ? 0 : 1, e.now])
    ));
  }
  const messages = events.filter((e) => e.type === "received");
  for (let i = 0; i < messages.length; i += 12) {
    const chunk = messages.slice(i, i + 12);
    statements.push(stmt(
      env,
      `INSERT INTO messages
      (group_id,message_id,sender_id,sent_at_ms,received_at_ms,original_text,replied_to_message_id)
      VALUES ${chunk.map(() => "(?,?,?,?,?,?,?)").join(",")}
      ON CONFLICT(group_id,message_id) DO NOTHING`,
      ...chunk.flatMap((e) => [e.groupId, e.messageId, e.senderId, e.timestamp, e.now, e.text, e.repliedTo])
    ));
  }
  const content = events.filter((e) => !["join", "leave"].includes(e.type));
  for (let i = 0; i < content.length; i += 12) {
    const chunk = content.slice(i, i + 12);
    statements.push(stmt(
      env,
      `INSERT INTO message_events
      (webhook_event_id,group_id,message_id,event_type,event_at_ms,received_at_ms,text)
      VALUES ${chunk.map(() => "(?,?,?,?,?,?,?)").join(",")} ON CONFLICT(webhook_event_id) DO NOTHING`,
      ...chunk.flatMap((e) => [e.eventId, e.groupId, e.messageId, e.type, e.timestamp, e.now, e.text])
    ));
  }
  if (statements.length) await env.DB.batch(statements);
}
async function ingest(env, event) {
  if (event.type === "leave") {
    await run(env, "UPDATE chat_groups SET active=0,updated_at_ms=? WHERE group_id=?", event.now, event.groupId);
    return false;
  }
  const group = await one(env, "SELECT * FROM chat_groups WHERE group_id=?", event.groupId);
  if (!group || event.type === "join") {
    await run(
      env,
      `INSERT INTO chat_groups VALUES (?,?,1,?) ON CONFLICT(group_id)
      DO UPDATE SET display_name=COALESCE(excluded.display_name,chat_groups.display_name),active=1,updated_at_ms=excluded.updated_at_ms`,
      event.groupId,
      await groupName(env, event.groupId),
      event.now
    );
  }
  if (event.type === "join") return false;
  const duplicate = await one(env, "SELECT webhook_event_id FROM message_events WHERE webhook_event_id=?", event.eventId);
  if (duplicate) return false;
  const statements = [];
  if (event.type === "received") {
    const name = await senderName(env, event);
    statements.push(stmt(
      env,
      `INSERT INTO messages
      (group_id,message_id,sender_id,sender_display_name,sent_at_ms,received_at_ms,original_text,replied_to_message_id)
      VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(group_id,message_id) DO NOTHING`,
      event.groupId,
      event.messageId,
      event.senderId,
      name,
      event.timestamp,
      event.now,
      event.text,
      event.repliedTo
    ));
  }
  statements.push(stmt(
    env,
    `INSERT INTO message_events
    (webhook_event_id,group_id,message_id,event_type,event_at_ms,received_at_ms,text)
    VALUES (?,?,?,?,?,?,?) ON CONFLICT(webhook_event_id) DO NOTHING`,
    event.eventId,
    event.groupId,
    event.messageId,
    event.type,
    event.timestamp,
    event.now,
    event.text
  ));
  await env.DB.batch(statements);
  return true;
}
async function webhook(request, env) {
  if (!env.LINE_CHANNEL_SECRET) throw new HttpError(503, "ยังไม่ได้ตั้งค่า LINE");
  if (Number(request.headers.get("content-length") || 0) > 1e6) throw new HttpError(413, "Webhook ใหญ่เกินกำหนด");
  const reader = request.body?.getReader();
  if (!reader) throw new HttpError(400, "ไม่มี webhook body");
  let size = 0;
  const chunks = [];
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > 1e6) {
      await reader.cancel();
      throw new HttpError(413, "Webhook ใหญ่เกินกำหนด");
    }
    chunks.push(value);
  }
  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  const raw = new TextDecoder("utf-8", { fatal: true }).decode(body);
  if (!await validLineSignature(raw, request.headers.get("x-line-signature"), env.LINE_CHANNEL_SECRET)) {
    throw new HttpError(401, "ลายเซ็น LINE ไม่ถูกต้อง");
  }
  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    throw new HttpError(400, "JSON ไม่ถูกต้อง");
  }
  if (!Array.isArray(payload.events) || payload.events.length > 100) throw new HttpError(400, "รูปแบบ events ไม่ถูกต้อง");
  const events = payload.events.map((e) => normalizeEvent(e)).filter(Boolean);
  if (events.length > 3) await ingestLargeBatch(env, events);
  else for (const event of events) await ingest(env, event);
  return { accepted: true };
}

// src/projection.js
function thaiTime(ms) {
  return new Date(Number(ms) + 7 * 36e5).toISOString().replace("Z", "+07:00");
}

// src/sheets.js
var LEDGER_TITLE = "_archive_events";
var LEDGER_GROUP = "*";
var HEADERS = ["คนส่ง", "ข้อความที่ส่ง", "เวลา"];
var ROOT = "https://sheets.googleapis.com/v4/spreadsheets";
var wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
var quote = (title) => `'${title.replaceAll("'", "''")}'`;
function groupSheetId(groupId) {
  let hash = 2166136261;
  for (let i = 0; i < groupId.length; i++) hash = Math.imul(hash ^ groupId.charCodeAt(i), 16777619);
  return 1e3 + (hash >>> 0) % 2e9;
}
function tabTitle(name, usedTitles) {
  const used = new Set(usedTitles.map((title2) => title2.toLowerCase()));
  const plain = name.replace(/[\[\]*?:/\\\u0000-\u001f]/g, " ").replace(/\s+/g, " ").replace(/^[' ]+|[' ]+$/g, "");
  const clean = Array.from(plain).slice(0, 45).join("") || "กลุ่ม LINE";
  let title = clean;
  for (let i = 2; used.has(title.toLowerCase()); i++) title = `${clean} (${i})`;
  return title;
}
var GoogleSheets = class {
  constructor(env, leaseToken) {
    this.env = env;
    this.leaseToken = leaseToken;
  }
  async api(url, method = "GET", body, { write = method !== "GET" } = {}) {
    if (this.env._budget?.sql >= 34) {
      throw new Error("แบ่งงานต่อรอบถัดไปเพื่อรักษาโควตา Cloudflare Free");
    }
    if (write) {
      if (this.leaseToken) {
        const now = Date.now();
        const lease = await one(this.env, `UPDATE leases SET expires_at_ms=?
          WHERE name='sheets' AND token=? AND expires_at_ms>? RETURNING token`, now + 9e4, this.leaseToken, now);
        if (!lease) throw new Error("หมดสิทธิ์การเขียนรอบนี้ ระบบจะลองใหม่");
      }
      const next = Number(await setting(this.env, "next_google_write_at") || 0);
      await wait(Math.max(0, Math.min(1500, next - Date.now())));
      await setSetting(this.env, "next_google_write_at", Date.now() + 1300);
    }
    const token = await googleToken(this.env);
    return externalJson(url, {
      method,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      ...body === void 0 ? {} : { body: JSON.stringify(body) }
    });
  }
  async values(id, range) {
    return (await this.api(`${ROOT}/${id}/values/${encodeURIComponent(range)}`)).values || [];
  }
  // Reads by tab ID, so renamed tabs keep working. `firstRow` is zero-based.
  async readGrid(id, gridRanges, majorDimension) {
    const response = await this.api(
      `${ROOT}/${id}/values:batchGetByDataFilter`,
      "POST",
      { majorDimension, dataFilters: gridRanges.map((gridRange) => ({ gridRange })) },
      { write: false }
    );
    const key = (range) => `${range?.sheetId ?? 0}:${range?.startRowIndex ?? 0}`;
    const found = new Map((response.valueRanges || []).map(({ valueRange, dataFilters }) => [key(dataFilters?.[0]?.gridRange), valueRange]));
    return gridRanges.map((range) => {
      const result = found.get(key(range));
      const row = result?.range?.match(/!?[A-Z]+(\d+)(?::[A-Z]+\d*)?$/)?.[1];
      if (!row) throw new Error("External API sheets.googleapis.com: unexpected range");
      return { firstRow: Number(row) - 1, values: result.values || [] };
    });
  }
  async batch(id, requests) {
    return this.api(`${ROOT}/${id}:batchUpdate`, "POST", { requests });
  }
  cellRequest(target, row, values) {
    return { updateCells: {
      start: { sheetId: target.sheet_id, rowIndex: row - 1, columnIndex: 0 },
      rows: [{ values: values.map((value) => ({ userEnteredValue: typeof value === "number" ? { numberValue: value } : { stringValue: String(value ?? "") } })) }],
      fields: "userEnteredValue"
    } };
  }
  // Receipts belong to one physical file. When the owner points the bot at a
  // different file, set the old file's bookkeeping aside (and restore it on return).
  async useConfiguredFile() {
    if (this.fileChecked) return;
    const id = spreadsheetId(this.env);
    const current = await one(this.env, "SELECT spreadsheet_id FROM workbooks WHERE month=?", ARCHIVE_KEY);
    if (current && current.spreadsheet_id !== id) {
      const move = (from, to) => ["workbooks", "sheet_targets", "sheet_rows"].map((table) => stmt(this.env, `UPDATE ${table} SET month=? WHERE month=?`, to, from));
      await this.env.DB.batch([
        ...move(ARCHIVE_KEY, `${ARCHIVE_KEY}:${current.spreadsheet_id}`),
        ...move(`${ARCHIVE_KEY}:${id}`, ARCHIVE_KEY)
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
    const ledger = sheets.find(({ title: title2 }) => title2 === LEDGER_TITLE);
    const taken = new Set((await rows(
      this.env,
      "SELECT sheet_id FROM sheet_targets WHERE month=? AND group_id<>?",
      ARCHIVE_KEY,
      groupId
    )).map((r) => r.sheet_id));
    let messageId = oldId === null ? groupSheetId(groupId) : oldId + 1;
    while (taken.has(messageId) || ledger?.sheetId === messageId) messageId++;
    const requests = [];
    let title = sheets.find(({ sheetId }) => sheetId === messageId)?.title;
    if (!title) {
      const name = await groupName(this.env, groupId);
      if (name) await run(this.env, "UPDATE chat_groups SET display_name=? WHERE group_id=? AND display_name IS NULL", name, groupId);
      title = tabTitle(name || groupId, [LEDGER_TITLE, ...sheets.map((sheet) => sheet.title)]);
      requests.push(
        { addSheet: { properties: {
          sheetId: messageId,
          title,
          gridProperties: { rowCount: 100, columnCount: HEADERS.length, frozenRowCount: 1 }
        } } },
        this.cellRequest({ sheet_id: messageId }, 1, HEADERS)
      );
    }
    let ledgerId = known?.ledger_sheet_id ?? ledger?.sheetId;
    if (ledgerId === void 0) {
      ledgerId = 101;
      while (ledgerId === messageId || sheets.some(({ sheetId }) => sheetId === ledgerId)) ledgerId++;
      requests.push({ addSheet: { properties: {
        sheetId: ledgerId,
        title: LEDGER_TITLE,
        hidden: true,
        gridProperties: { rowCount: 100, columnCount: 1 }
      } } });
      if (sheets.length === 1 && sheets[0].sheetId === 0 && !(await this.values(bookId, quote(sheets[0].title))).length) requests.push({ deleteSheet: { sheetId: 0 } });
    }
    if (requests.length) await this.batch(bookId, requests);
    const capacity = known?.ledger_capacity ?? ledger?.gridProperties.rowCount ?? 100;
    await this.env.DB.batch([
      stmt(this.env, `INSERT INTO workbooks(month,spreadsheet_id,created_at_ms) VALUES (?,?,?)
        ON CONFLICT(month) DO NOTHING`, ARCHIVE_KEY, bookId, Date.now()),
      // An adopted ledger may already hold receipts: continue after its last row.
      stmt(
        this.env,
        `INSERT INTO sheet_targets(month,group_id,kind,sheet_id,title,next_row,capacity)
        VALUES (?,?,'history',?,?,?,?) ON CONFLICT(month,group_id,kind) DO NOTHING`,
        ARCHIVE_KEY,
        LEDGER_GROUP,
        ledgerId,
        LEDGER_TITLE,
        ledger ? capacity + 1 : 2,
        capacity
      ),
      stmt(
        this.env,
        `INSERT INTO sheet_targets(month,group_id,kind,sheet_id,title) VALUES (?,?,'messages',?,?)
        ON CONFLICT(month,group_id,kind) DO UPDATE SET sheet_id=excluded.sheet_id,title=excluded.title`,
        ARCHIVE_KEY,
        groupId,
        messageId,
        title
      )
    ]);
    return {
      spreadsheet_id: bookId,
      message_sheet_id: messageId,
      ledger_sheet_id: ledgerId,
      ledger_title: LEDGER_TITLE,
      ledger_capacity: capacity
    };
  }
  async sheetProperties(bookId) {
    return ((await this.api(`${ROOT}/${bookId}?fields=sheets(properties)`)).sheets || []).map(({ properties }) => properties);
  }
  async writtenToOldFile(event, reference) {
    const reserved = await rows(
      this.env,
      `SELECT r.row_number, t.title, w.spreadsheet_id
      FROM sheet_rows r JOIN sheet_targets t ON t.month=r.month AND t.group_id IN (r.group_id,'${LEDGER_GROUP}') AND t.kind='history'
      JOIN workbooks w ON w.month=r.month
      WHERE r.group_id=? AND r.month<>? AND w.expired=0
        AND ((r.kind='history' AND r.reference_id=?) OR (r.kind='messages' AND r.reference_id=?))`,
      event.group_id,
      ARCHIVE_KEY,
      event.webhook_event_id,
      reference
    );
    for (const old of reserved) {
      const cell = `A${old.row_number}`;
      try {
        const value = await this.values(old.spreadsheet_id, `${quote(old.title)}!${cell}:${cell}`);
        if (value[0]?.[0] === event.webhook_event_id) return true;
      } catch (error) {
        if (![400, 403, 404, 410].includes(error.status)) throw error;
      }
    }
    return false;
  }
  async prepareEvent(event) {
    if (event.event_type === "unsent") return null;
    await this.useConfiguredFile();
    const reference = `event:${event.webhook_event_id}`;
    let row = (await one(
      this.env,
      `SELECT row_number FROM sheet_rows
      WHERE group_id=? AND kind='messages' AND reference_id=? AND month=?`,
      event.group_id,
      reference,
      ARCHIVE_KEY
    ))?.row_number;
    if (!row && await this.writtenToOldFile(event, reference)) return null;
    let target = await this.groupTarget(event.group_id);
    if (row) {
      const sheets = await this.sheetProperties(target.spreadsheet_id);
      const ledger = sheets.find(({ sheetId }) => sheetId === target.ledger_sheet_id);
      if (!ledger) throw new Error("ไม่พบแท็บระบบสำหรับตรวจรายการซ้ำ");
      if (row <= ledger.gridProperties.rowCount) {
        const cell = `A${row}`;
        const value = await this.values(target.spreadsheet_id, `${quote(ledger.title)}!${cell}:${cell}`);
        if (value[0]?.[0] === event.webhook_event_id) return null;
        if (value[0]?.[0]) throw new Error("แถวระบบมีเหตุการณ์อื่นอยู่แล้ว");
      }
      target = await this.groupTarget(event.group_id, sheets);
    } else {
      const counter = await one(
        this.env,
        "SELECT next_row FROM sheet_targets WHERE month=? AND group_id=? AND kind='history'",
        ARCHIVE_KEY,
        LEDGER_GROUP
      );
      row = counter.next_row;
      await this.env.DB.batch([
        stmt(
          this.env,
          `INSERT INTO sheet_rows(group_id,kind,reference_id,month,row_number,recorded_at_ms)
          VALUES (?,'messages',?,?,?,?) ON CONFLICT(group_id,kind,reference_id) DO UPDATE SET
          month=excluded.month,row_number=excluded.row_number,recorded_at_ms=excluded.recorded_at_ms`,
          event.group_id,
          reference,
          ARCHIVE_KEY,
          row,
          Date.now()
        ),
        stmt(
          this.env,
          "UPDATE sheet_targets SET next_row=next_row+1 WHERE month=? AND group_id=? AND kind='history'",
          ARCHIVE_KEY,
          LEDGER_GROUP
        )
      ]);
    }
    const original = await enrichOriginal(this.env, await one(
      this.env,
      "SELECT * FROM messages WHERE group_id=? AND message_id=?",
      event.group_id,
      event.message_id
    ));
    return {
      bookId: target.spreadsheet_id,
      target,
      row,
      eventId: event.webhook_event_id,
      values: [original?.sender_display_name || original?.sender_id || "ไม่ทราบผู้ส่ง", event.text, thaiTime(event.event_at_ms)]
    };
  }
  async writePrepared(bookId, prepared) {
    const { target } = prepared[0];
    const requests = [];
    const maxRow = Math.max(...prepared.map(({ row }) => row));
    let capacity = target.ledger_capacity;
    if (maxRow > capacity) {
      const ledger = (await this.sheetProperties(bookId)).find(({ sheetId }) => sheetId === target.ledger_sheet_id);
      if (!ledger) throw new Error("ไม่พบแท็บระบบสำหรับตรวจรายการซ้ำ");
      const actual = ledger.gridProperties.rowCount;
      capacity = Math.max(actual, Math.ceil(maxRow / 100) * 100);
      if (capacity > actual) requests.push({ appendDimension: {
        sheetId: target.ledger_sheet_id,
        dimension: "ROWS",
        length: capacity - actual
      } });
    }
    const byTab = Map.groupBy(prepared, (item) => item.target.message_sheet_id);
    for (const [sheetId, items] of byTab) requests.push({ appendCells: {
      sheetId,
      rows: items.map(({ values }) => ({ values: values.map((value) => ({
        userEnteredValue: { stringValue: value }
      })) })),
      fields: "userEnteredValue"
    } });
    for (const { row, eventId } of prepared) {
      requests.push(this.cellRequest({ sheet_id: target.ledger_sheet_id }, row, [eventId]));
    }
    await this.batch(bookId, requests);
    if (capacity > target.ledger_capacity) {
      await run(
        this.env,
        "UPDATE sheet_targets SET capacity=? WHERE month=? AND group_id=? AND kind='history'",
        capacity,
        ARCHIVE_KEY,
        LEDGER_GROUP
      );
    }
  }
};

// src/archive.js
var GROUPS_PER_PAGE = 20;
var MESSAGES_PER_PAGE = 50;
var DAY = 864e5;
var isTime = (value) => /^\d{4}-\d{2}-\d{2}T/.test(value);
function dateParam(value, name) {
  if (!value) return null;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value) throw new HttpError(400, `${name}ไม่ถูกต้อง`);
  return value;
}
function dateRange(input) {
  const from = dateParam(input.from, "วันที่เริ่ม");
  const to = dateParam(input.to, "วันที่สิ้นสุด");
  if (from && to && from > to) throw new HttpError(400, "วันที่เริ่มต้องไม่อยู่หลังวันที่สิ้นสุด");
  return { from, to };
}
var offsetParam = (value) => {
  const offset = Number(value || 0);
  if (!Number.isSafeInteger(offset) || offset < 0) throw new HttpError(400, "ตำแหน่งรายการไม่ถูกต้อง");
  return offset;
};
async function friendly(work) {
  try {
    return await work();
  } catch (error) {
    if (error instanceof HttpError) throw error;
    if (error.status === 429) throw new HttpError(503, "Google Sheets จำกัดจำนวนครั้งชั่วคราว รอประมาณ 1 นาทีแล้วลองใหม่");
    if (error.message?.startsWith("External API") || error.message?.startsWith("กุญแจ")) {
      throw new HttpError(502, "อ่านหรือแก้ไข Google Sheets ไม่สำเร็จ ตรวจสถานะระบบแล้วลองใหม่");
    }
    throw error;
  }
}
async function openTabs(env, sheets) {
  const id = configuration(env).google ? spreadsheetId(env) : null;
  const book = id && await one(env, "SELECT spreadsheet_id FROM workbooks WHERE month=? AND spreadsheet_id=?", ARCHIVE_KEY, id);
  if (!book) return { id, tabs: /* @__PURE__ */ new Map() };
  const existing = new Set((await sheets.sheetProperties(id)).map(({ sheetId }) => sheetId));
  const targets = await rows(env, "SELECT group_id,sheet_id FROM sheet_targets WHERE month=? AND kind='messages'", ARCHIVE_KEY);
  return { id, tabs: new Map(targets.filter((t) => existing.has(t.sheet_id)).map((t) => [t.group_id, t.sheet_id])) };
}
async function readTimes(sheets, id, sheetIds) {
  const columns = await sheets.readGrid(id, sheetIds.map((sheetId) => ({ sheetId, startRowIndex: 1, startColumnIndex: 2, endColumnIndex: 3 })), "COLUMNS");
  return columns.map(({ firstRow, values }) => {
    const entries = [];
    (values[0] || []).forEach((time, i) => {
      if (isTime(time)) entries.push({ row: firstRow + i, time });
    });
    return entries;
  });
}
var inRange = ({ from, to }) => ({ time }) => (!from || time.slice(0, 10) >= from) && (!to || time.slice(0, 10) <= to);
var newestFirst = (a, b) => a.time < b.time ? 1 : a.time > b.time ? -1 : b.row - a.row;
function runs(sortedRows) {
  const result = [];
  for (const row of sortedRows) {
    const last = result.at(-1);
    if (last && last.end === row) last.end++;
    else result.push({ start: row, end: row + 1 });
  }
  return result;
}
async function readMessages(sheets, id, wanted) {
  if (!wanted.length) return [];
  const found = /* @__PURE__ */ new Map();
  const bySheet = Map.groupBy(wanted, ({ sheetId }) => sheetId);
  const ranges = [...bySheet].flatMap(([sheetId, items]) => runs(items.map(({ row }) => row).sort((a, b) => a - b)).map(({ start, end }) => ({ sheetId, startRowIndex: start, endRowIndex: end, startColumnIndex: 0, endColumnIndex: 3 })));
  (await sheets.readGrid(id, ranges, "ROWS")).forEach(({ firstRow, values }, i) => values.forEach((cells, n) => found.set(`${ranges[i].sheetId}:${firstRow + n}`, { sender: cells[0] || "", text: cells[1] || "", time: cells[2] || "" })));
  return wanted.map(({ sheetId, row }) => found.get(`${sheetId}:${row}`) ?? null);
}
var listGroups = (env, query) => friendly(async () => {
  const offset = offsetParam(query.offset);
  const groups = await rows(env, `SELECT group_id,display_name,active FROM chat_groups
    ORDER BY active DESC,display_name IS NULL,display_name,group_id LIMIT ? OFFSET ?`, GROUPS_PER_PAGE + 1, offset);
  const page = groups.slice(0, GROUPS_PER_PAGE);
  const sheets = new GoogleSheets(env);
  const { id, tabs } = page.length ? await openTabs(env, sheets) : { tabs: /* @__PURE__ */ new Map() };
  const withTab = page.filter((group) => tabs.has(group.group_id));
  const times = withTab.length ? await readTimes(sheets, id, withTab.map((group) => tabs.get(group.group_id))) : [];
  const summary = new Map(withTab.map((group, i) => [
    group.group_id,
    { count: times[i].length, latest: times[i].reduce((best, item) => best && newestFirst(best, item) < 0 ? best : item, void 0) }
  ]));
  const newest = [...summary].filter(([, { latest: latest2 }]) => latest2);
  const latest = new Map((await readMessages(sheets, id, newest.map(([groupId, item]) => ({ sheetId: tabs.get(groupId), row: item.latest.row })))).map((message, i) => [newest[i][0], message]));
  return {
    groups: page.map((group) => {
      const message = latest.get(group.group_id);
      return {
        id: group.group_id,
        name: group.display_name,
        active: Boolean(group.active),
        count: summary.get(group.group_id)?.count ?? 0,
        latest: message ? { ...message, text: Array.from(message.text).slice(0, 200).join("") } : null
      };
    }),
    next: groups.length > GROUPS_PER_PAGE ? offset + GROUPS_PER_PAGE : null
  };
});
async function findGroup(env, groupId) {
  const group = typeof groupId === "string" && await one(env, "SELECT group_id,display_name,active FROM chat_groups WHERE group_id=?", groupId);
  if (!group) throw new HttpError(404, "ไม่พบกลุ่มนี้");
  return group;
}
var listMessages = (env, query) => friendly(async () => {
  const offset = offsetParam(query.offset);
  const range = dateRange(query);
  const group = await findGroup(env, query.group);
  const sheets = new GoogleSheets(env);
  const { id, tabs } = await openTabs(env, sheets);
  const sheetId = tabs.get(group.group_id);
  const matched = sheetId === void 0 ? [] : (await readTimes(sheets, id, [sheetId]))[0].filter(inRange(range)).sort(newestFirst);
  const page = matched.slice(offset, offset + MESSAGES_PER_PAGE);
  return {
    group: { id: group.group_id, name: group.display_name, active: Boolean(group.active) },
    total: matched.length,
    messages: (await readMessages(sheets, id, page.map(({ row }) => ({ sheetId, row })))).filter(Boolean),
    next: matched.length > offset + MESSAGES_PER_PAGE ? offset + MESSAGES_PER_PAGE : null
  };
});
var deleteMessages = (env, input) => friendly(async () => {
  const range = dateRange(input);
  if (!range.from || !range.to) throw new HttpError(400, "กรุณาเลือกวันที่เริ่มและวันที่สิ้นสุด");
  if (!Number.isSafeInteger(input.expected) || input.expected < 1) throw new HttpError(400, "ไม่มีข้อความให้ลบในช่วงนี้");
  const group = await findGroup(env, input.group);
  let lease;
  for (let i = 0; i < 8 && !(lease = await acquireLease(env, "sheets")); i++) await new Promise((done) => setTimeout(done, 600));
  if (!lease) throw new HttpError(409, "ระบบกำลังบันทึกข้อความอยู่ รอสักครู่แล้วลองใหม่");
  try {
    const sheets = new GoogleSheets(env, lease);
    const { id, tabs } = await openTabs(env, sheets);
    const sheetId = tabs.get(group.group_id);
    const all = sheetId === void 0 ? [] : (await readTimes(sheets, id, [sheetId]))[0];
    const matched = all.filter(inRange(range));
    if (matched.length !== input.expected) {
      throw new HttpError(409, `จำนวนข้อความเปลี่ยนเป็น ${matched.length} ข้อความ ยังไม่ได้ลบอะไร ตรวจรายการแล้วลองใหม่`);
    }
    await sheets.batch(id, [
      // Google refuses to delete every row below the frozen header.
      ...matched.length === all.length ? [{ appendDimension: { sheetId, dimension: "ROWS", length: 1 } }] : [],
      // Bottom to top, so earlier deletions do not move the remaining ranges.
      ...runs(matched.map(({ row }) => row)).reverse().map(({ start: start2, end: end2 }) => ({ deleteDimension: { range: { sheetId, dimension: "ROWS", startIndex: start2, endIndex: end2 } } }))
    ]);
    const start = Date.parse(`${range.from}T00:00:00+07:00`);
    const end = Date.parse(`${range.to}T00:00:00+07:00`) + DAY;
    await run(env, `DELETE FROM message_events WHERE rowid IN (SELECT rowid FROM message_events
      WHERE group_id=? AND event_at_ms>=? AND event_at_ms<? AND sheets_synced_at_ms IS NOT NULL LIMIT 500)`, group.group_id, start, end);
    await run(env, `DELETE FROM messages WHERE rowid IN (SELECT m.rowid FROM messages m
      WHERE m.group_id=? AND m.sent_at_ms>=? AND m.sent_at_ms<? AND NOT EXISTS (SELECT 1 FROM message_events e
        WHERE e.group_id=m.group_id AND e.message_id=m.message_id) LIMIT 500)`, group.group_id, start, end);
    return { deleted: matched.length };
  } finally {
    await releaseLease(env, "sheets", lease);
  }
});

// src/sync.js
async function drain(env, options = {}) {
  if (!configuration(env).google) return { processed: 0, waitingForGoogle: true };
  const token = await acquireLease(env, "sheets");
  if (!token) return { processed: 0, busy: true };
  const deadline = Date.now() + 22e3;
  const sheets = options.sheets || new GoogleSheets(env, token);
  let processed = 0;
  try {
    const events = await rows(env, `SELECT * FROM message_events WHERE sheets_synced_at_ms IS NULL
      AND next_attempt_at_ms <= ? ORDER BY received_at_ms, event_at_ms, webhook_event_id LIMIT 4`, Date.now());
    let attempted = 0;
    let blocked = false;
    const pendingByBook = /* @__PURE__ */ new Map();
    const serviceBlocked = (error) => [401, 403, 404, 429].includes(error.status);
    const retry = async (items, error) => {
      const now = Date.now();
      await env.DB.batch(items.map((event) => {
        const attempts = event.attempts + 1;
        const delay = Math.min(6e5, 15e3 * 2 ** Math.min(attempts, 8));
        return stmt(env, `UPDATE message_events SET attempts=?,last_error=?,next_attempt_at_ms=?
          WHERE webhook_event_id=?`, attempts, error.message.slice(0, 240), now + delay, event.webhook_event_id);
      }));
      blocked = serviceBlocked(error);
    };
    const complete = async (items, wroteToSheet) => {
      const now = Date.now();
      await env.DB.batch([
        stmt(
          env,
          `UPDATE message_events SET sheets_synced_at_ms=?,last_error=NULL
          WHERE webhook_event_id IN (${items.map(() => "?").join(",")})`,
          now,
          ...items.map(({ webhook_event_id }) => webhook_event_id)
        ),
        stmt(
          env,
          `INSERT INTO settings(key,value) VALUES ('synced_events',?)
          ON CONFLICT(key) DO UPDATE SET value=CAST(CAST(value AS INTEGER)+CAST(excluded.value AS INTEGER) AS TEXT)`,
          String(items.length)
        ),
        ...wroteToSheet ? [
          stmt(env, `INSERT INTO settings(key,value) VALUES ('last_sync_at',?)
            ON CONFLICT(key) DO UPDATE SET value=excluded.value`, String(now)),
          // This write proves access works, so older access errors are out of date:
          // stop reporting them and send that backlog now instead of after its delay.
          stmt(env, `UPDATE message_events SET last_error=NULL,next_attempt_at_ms=0
            WHERE sheets_synced_at_ms IS NULL AND (last_error LIKE 'กุญแจ%' OR last_error LIKE '%Google%'
              OR last_error LIKE 'External API oauth2.googleapis.com%'
              OR last_error LIKE 'External API %.googleapis.com: HTTP 401'
              OR last_error LIKE 'External API %.googleapis.com: HTTP 403'
              OR last_error LIKE 'External API %.googleapis.com: HTTP 404')`)
        ] : []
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
  } finally {
    await releaseLease(env, "sheets", token);
  }
}

// src/maintenance.js
async function maintain(env) {
  if (!configuration(env).google) return;
  const lock = await acquireLease(env, "sheets");
  if (!lock) return;
  try {
    const now = Date.now();
    const cacheCutoff = now - Number(env.CACHE_DAYS || 7) * 864e5;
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
    await setSetting(env, "last_maintenance_at", now);
    await setSetting(env, "maintenance_error", "");
  } catch (error) {
    await setSetting(env, "maintenance_error", error.message.slice(0, 240));
  } finally {
    await releaseLease(env, "sheets", lock);
  }
}

// src/worker.js
async function wakeSync(env) {
  if (!env.SESSION_SECRET || !configuration(env).google) return;
  const token = await signObject({ purpose: "internal-drain", exp: Date.now() + 35e3 }, env.SESSION_SECRET);
  const response = await fetch(`${env.APP_URL}/api/internal/drain`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(24e3)
  });
  if (!response.ok) throw new Error("sync_dispatch_failed");
  await response.arrayBuffer();
}
async function route(request, env, ctx) {
  const url = new URL(request.url);
  if (url.pathname === "/webhooks/line" && request.method === "POST") {
    const result = await webhook(request, env);
    ctx.waitUntil(wakeSync(env).catch(() => console.error("sync_dispatch_failed")));
    return json(result);
  }
  if (url.pathname === "/auth/login" && request.method === "POST") {
    requireSameOrigin(request, env);
    return login(request, env);
  }
  if (url.pathname === "/api/internal/drain" && request.method === "POST") {
    const token = request.headers.get("authorization")?.replace(/^Bearer /, "");
    const signed = await readObject(token, env.SESSION_SECRET);
    if (signed?.purpose !== "internal-drain") throw new HttpError(401, "Unauthorized");
    return json(await drain(env));
  }
  if (url.pathname === "/api/status" && request.method === "GET") {
    if (!await hasSession(request, env)) return json({ authenticated: false, ready: configuration(env).web });
    return json({ authenticated: true, ...await health(env, configuration(env)) });
  }
  if (url.pathname === "/api/groups" && request.method === "GET") {
    await requireSession(request, env);
    return json(await listGroups(env, Object.fromEntries(url.searchParams)));
  }
  if (url.pathname === "/api/messages" && request.method === "GET") {
    await requireSession(request, env);
    return json(await listMessages(env, Object.fromEntries(url.searchParams)));
  }
  if (url.pathname === "/api/messages/delete" && request.method === "POST") {
    requireSameOrigin(request, env);
    await requireSession(request, env);
    let input;
    try {
      input = await request.json();
    } catch {
    }
    if (!input || typeof input !== "object") throw new HttpError(400, "คำขอไม่ถูกต้อง");
    return json(await deleteMessages(env, input));
  }
  if (url.pathname === "/auth/logout" && request.method === "POST") {
    requireSameOrigin(request, env);
    return logout(env);
  }
  if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/auth/") || url.pathname.startsWith("/webhooks/")) {
    throw new HttpError(404, "ไม่พบเส้นทางนี้");
  }
  return env.ASSETS.fetch(request);
}
var worker_default = {
  async fetch(request, env, ctx) {
    env = { ...env, _budget: { sql: 0 } };
    try {
      return secure(await route(request, env, ctx));
    } catch (error) {
      if (!(error instanceof HttpError)) {
        console.error(JSON.stringify({ type: "request_failed", path: new URL(request.url).pathname }));
      }
      return secure(json({ error: error instanceof HttpError ? error.message : "ระบบทำงานไม่สำเร็จ กรุณาลองใหม่" }, error.status && error instanceof HttpError ? error.status : 500));
    }
  },
  async scheduled(_controller, env, ctx) {
    env = { ...env, _budget: { sql: 0 } };
    ctx.waitUntil((async () => {
      if (!env.SESSION_SECRET || !configuration(env).google) return;
      const end = Date.now() + 24e3;
      for (let i = 0; i < 6 && Date.now() < end; i++) {
        const token = await signObject({ purpose: "internal-drain", exp: Date.now() + 35e3 }, env.SESSION_SECRET);
        const response = await fetch(`${env.APP_URL}/api/internal/drain`, {
          method: "POST",
          headers: { authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(24e3)
        });
        if (!response.ok) break;
        const result = await response.json();
        if (!result.attempted || result.busy || result.blocked) break;
      }
      await maintain(env);
    })().catch(() => console.error("scheduled_job_failed")));
  }
};

// archive:archive-static-assets
var archive_static_assets_default = { "/index.html": { "body": '<!doctype html>\n<html lang="th">\n<head>\n  <meta charset="UTF-8">\n  <meta name="viewport" content="width=device-width, initial-scale=1">\n  <meta name="theme-color" content="#150016">\n  <title>LINE Archive</title>\n  <link rel="preconnect" href="https://fonts.googleapis.com">\n  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>\n  <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Kanit:wght@400;500;600&amp;display=swap">\n  <link rel="stylesheet" href="/styles.css?v=4b4d091ab1">\n  <script type="module" src="/app.js?v=8bba2e7eda"><\/script>\n</head>\n<body>\n  <header class="top">\n    <a class="brand" href="#/">LINE Archive</a>\n    <div class="top-actions" id="top-actions" hidden>\n      <button id="refresh" class="quiet" type="button">รีเฟรช</button>\n      <button id="logout" class="quiet" type="button">ออกจากระบบ</button>\n    </div>\n  </header>\n  <main>\n    <p id="notice" class="notice" role="status" aria-live="polite" hidden></p>\n    <p id="booting" class="empty">กำลังโหลด</p>\n\n    <section id="login-panel" class="login" hidden>\n      <h1>ใส่รหัสผ่าน</h1>\n      <p id="login-description">เบราว์เซอร์นี้จะจำไว้ 30 วัน</p>\n      <form id="login-form" hidden>\n        <input type="text" name="username" value="LINE Archive" autocomplete="username" hidden>\n        <label for="password">รหัสผ่าน</label>\n        <input id="password" name="password" type="password" autocomplete="current-password" required>\n        <button id="login-button" class="primary" type="submit">เข้าสู่ระบบ</button>\n      </form>\n    </section>\n\n    <div id="dashboard" hidden>\n      <section id="groups-view">\n        <dl class="capsules" aria-label="สถานะระบบ">\n          <div><dt>ระบบ</dt><dd id="health"></dd></div>\n          <div><dt>บันทึกล่าสุด</dt><dd id="last-sync"></dd></div>\n          <div><dt>รอบันทึก</dt><dd id="pending-count"></dd></div>\n        </dl>\n        <h1>กลุ่ม</h1>\n        <ul id="groups" class="rows"></ul>\n        <p id="groups-empty" class="empty" hidden></p>\n        <button id="groups-more" class="secondary more" type="button" hidden>โหลดกลุ่มเพิ่ม</button>\n      </section>\n\n      <section id="messages-view" hidden>\n        <a class="back" href="#/">กลับไปหน้ากลุ่ม</a>\n        <div class="title-row">\n          <div><h1 id="group-name" tabindex="-1"></h1><p id="message-total" class="muted" aria-live="polite"></p></div>\n          <button id="open-delete" class="danger" type="button">ลบข้อความ</button>\n        </div>\n        <form id="filter" class="range">\n          <label>ตั้งแต่<input id="filter-from" type="date"></label>\n          <label>ถึง<input id="filter-to" type="date"></label>\n          <button class="secondary" type="submit">แสดงช่วงนี้</button>\n          <button id="filter-clear" class="quiet" type="button" hidden>แสดงทั้งหมด</button>\n        </form>\n        <div id="messages"></div>\n        <p id="messages-empty" class="empty" hidden></p>\n        <button id="messages-more" class="secondary more" type="button" hidden>โหลดข้อความเก่ากว่านี้</button>\n      </section>\n    </div>\n  </main>\n\n  <dialog id="delete-dialog" aria-labelledby="delete-title">\n    <form id="delete-form">\n      <h2 id="delete-title">ลบข้อความตามช่วงวัน</h2>\n      <p id="delete-group" class="muted"></p>\n      <div class="range">\n        <label>ตั้งแต่<input id="delete-from" type="date" required></label>\n        <label>ถึง<input id="delete-to" type="date" required></label>\n      </div>\n      <p id="delete-count" class="count" role="status" aria-live="polite"></p>\n      <p class="muted">ข้อความจะถูกลบออกจากไฟล์ Google Sheets และกู้คืนจากหน้านี้ไม่ได้</p>\n      <div class="dialog-actions">\n        <button id="delete-cancel" class="quiet" type="button">ยกเลิก</button>\n        <button id="delete-submit" class="danger solid" type="submit" disabled>ลบข้อความ</button>\n      </div>\n    </form>\n  </dialog>\n</body>\n</html>\n', "type": "text/html; charset=utf-8" }, "/styles.css": { "body": `/* Palette from the owner's reference: six steps from night plum to blush. */
:root {
  --night: #150016; --indigo: #29104a; --plum: #522c5d; --mauve: #845162; --rose: #e3b6b1; --blush: #ffe3d8;
  --line: rgb(227 182 177 / .18);
  color-scheme: dark;
  font-family: Kanit, "Leelawadee UI", "Sukhumvit Set", "Noto Sans Thai", "Thonburi", system-ui, sans-serif;
  font-size: 16px; line-height: 1.6;
}
* { box-sizing: border-box; }
[hidden] { display: none !important; }
body {
  margin: 0; min-height: 100vh; color: var(--blush);
  background: linear-gradient(180deg, var(--indigo), var(--night) 32rem) var(--night) no-repeat;
}
h1, h2, p, dl, dd, ul { margin: 0; padding: 0; }
h1 { font-size: 1.75rem; line-height: 1.35; font-weight: 600; overflow-wrap: anywhere; }
h1:focus { outline: none; }
h2 { font-size: 1.25rem; line-height: 1.4; font-weight: 600; }
.muted { color: var(--rose); }
.top, main { width: min(100% - 2.5rem, 56rem); margin-inline: auto; }
.top { display: flex; justify-content: space-between; align-items: center; min-height: 4.5rem; }
.brand { color: inherit; text-decoration: none; font-weight: 600; font-size: 1.125rem; padding-block: .5rem; }
.top-actions { display: flex; gap: .25rem; margin-right: -.75rem; }
main { padding-block: 1.5rem 5rem; }

button, input { font: inherit; color: inherit; }
button { min-height: 2.75rem; padding: .4rem 1.1rem; border: 1px solid transparent; border-radius: 99px; background: none; cursor: pointer; white-space: nowrap; }
button:disabled { opacity: .45; cursor: default; }
.primary { background: var(--blush); color: var(--night); font-weight: 500; }
.primary:hover:enabled { background: var(--rose); }
.secondary { border-color: var(--mauve); }
.secondary:hover:enabled { background: var(--plum); }
.quiet { padding-inline: .75rem; color: var(--rose); }
.quiet:hover:enabled { color: var(--blush); text-decoration: underline; text-underline-offset: .3em; }
.danger { border-color: var(--rose); color: var(--rose); }
.danger:hover:enabled { background: var(--rose); color: var(--night); }
.danger.solid { background: var(--rose); color: var(--night); font-weight: 500; }
.danger.solid:hover:enabled { background: var(--blush); }
:focus-visible { outline: 2px solid var(--blush); outline-offset: 3px; }
input { width: 100%; min-height: 2.75rem; padding: .4rem .9rem; border: 1px solid var(--mauve); border-radius: .75rem; background: var(--night); }
label { display: grid; gap: .3rem; color: var(--rose); font-size: .9375rem; }
label input { color: var(--blush); font-size: 1rem; }

.notice { margin-bottom: 1.5rem; padding: .75rem 1.1rem; border-radius: .75rem; background: var(--plum); overflow-wrap: anywhere; }
.empty { padding-block: 2.5rem; color: var(--rose); }
.login { max-width: 22rem; margin: 12vh auto 0; }
.login p { color: var(--rose); }
.login form { display: grid; gap: .75rem; margin-top: 1.5rem; }
.login .primary { margin-top: .5rem; }

/* The one expressive element: overlapping capsules, as in the reference. */
.capsules { display: flex; margin-bottom: 3rem; }
.capsules div {
  position: relative; flex: 1 1 0; min-width: 0; padding: 1.1rem 2rem 1.2rem 4.25rem;
  border-radius: 99px; box-shadow: -10px 0 24px rgb(21 0 22 / .28);
}
.capsules div + div { margin-left: -2.75rem; }
.capsules div:nth-child(1) { background: var(--plum); padding-left: 2.25rem; }
.capsules div:nth-child(2) { background: var(--rose); color: var(--night); flex-grow: 1.35; }
.capsules div:nth-child(3) { background: var(--blush); color: var(--night); }
.capsules dt { font-size: .875rem; line-height: 1.4; }
.capsules dd { font-size: 1.25rem; font-weight: 600; line-height: 1.4; font-variant-numeric: tabular-nums; }

.rows { list-style: none; margin-top: 1rem; border-top: 1px solid var(--line); }
.group { display: flex; align-items: center; gap: 1rem; border-bottom: 1px solid var(--line); }
.group a {
  flex: 1; min-width: 0; display: grid; grid-template-columns: minmax(0, 1fr) auto; column-gap: 1.5rem; row-gap: .1rem;
  padding: 1.1rem 0; color: inherit; text-decoration: none;
}
.group a:hover .name { text-decoration: underline; text-underline-offset: .3em; }
.group .name { font-size: 1.125rem; font-weight: 600; overflow-wrap: anywhere; }
.group .preview { color: var(--rose); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.group .number, .group time { text-align: right; font-variant-numeric: tabular-nums; }
.group time { color: var(--rose); font-size: .9375rem; }
.group .left { grid-column: 1 / -1; color: var(--rose); font-size: .9375rem; }

.back { display: inline-block; padding-block: .4rem; margin-bottom: .75rem; color: var(--rose); text-underline-offset: .3em; }
.title-row { display: flex; justify-content: space-between; align-items: flex-start; gap: 1.5rem; }
.range { display: flex; flex-wrap: wrap; align-items: flex-end; gap: .75rem; margin-block: 1.5rem; }
.range label { flex: 0 1 11rem; }
.day { margin-top: 2rem; padding-bottom: .5rem; border-bottom: 1px solid var(--line); font-size: 1rem; }
.message { display: grid; grid-template-columns: 10rem minmax(0, 1fr) auto; gap: 1.25rem; padding-block: .8rem; border-bottom: 1px solid var(--line); }
.message .sender { color: var(--rose); overflow-wrap: anywhere; }
.message .text { white-space: pre-wrap; overflow-wrap: anywhere; max-width: 70ch; }
.message time { color: var(--rose); font-size: .9375rem; font-variant-numeric: tabular-nums; }
.more { margin-top: 1.5rem; }

dialog { width: min(100% - 2rem, 30rem); padding: 1.75rem; border: 1px solid var(--plum); border-radius: 1.5rem; background: var(--indigo); color: inherit; }
dialog::backdrop { background: rgb(21 0 22 / .78); }
dialog .range { margin-block: 1.25rem; }
dialog .range label { flex: 1 1 10rem; }
.count { min-height: 1.6em; font-weight: 500; }
.dialog-actions { display: flex; justify-content: flex-end; gap: .5rem; margin-top: 1.5rem; }

@media (max-width: 42rem) {
  .capsules { flex-direction: column; margin-bottom: 2.5rem; }
  .capsules div, .capsules div:nth-child(1) { display: flex; justify-content: space-between; align-items: baseline; gap: 1rem; padding: 1.75rem 1.75rem .9rem; border-radius: 2rem; box-shadow: 0 -8px 20px rgb(21 0 22 / .28); }
  .capsules div:nth-child(1) { padding-top: 1rem; }
  .capsules div:not(:last-child) { padding-bottom: 1.75rem; }
  .capsules div + div { margin: -1.25rem 0 0; padding-top: 1rem; }
  .capsules dd { font-size: 1.0625rem; text-align: right; }
  .group { flex-direction: column; align-items: stretch; gap: 0; padding-bottom: .75rem; }
  .group a { padding-bottom: .5rem; column-gap: 1rem; }
  .group button { align-self: flex-start; }
  .title-row { flex-direction: column; gap: 1rem; }
  .range label { flex: 1 1 8.5rem; }
  .message { grid-template-columns: minmax(0, 1fr) auto; gap: .1rem 1rem; }
  .message .text { grid-column: 1 / -1; }
  .message .sender { order: -2; }
  .message time { order: -1; }
}
`, "type": "text/css; charset=utf-8" }, "/app.js": { "body": "const $ = (id) => document.getElementById(id);\nconst el = (tag, className, text) => {\n  const node = document.createElement(tag);\n  if (className) node.className = className;\n  if (text !== undefined) node.textContent = text;\n  return node;\n};\nconst format = (options) => { const f = new Intl.DateTimeFormat('th-TH', { timeZone: 'Asia/Bangkok', ...options }); return (value) => f.format(new Date(value)); };\nconst dateTime = format({ day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });\nconst clock = format({ hour: '2-digit', minute: '2-digit' });\nconst longDay = format({ weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });\nconst shortDay = format({ day: 'numeric', month: 'short', year: 'numeric' });\nconst number = (value) => new Intl.NumberFormat('th-TH').format(value || 0);\nconst groupLabel = ({ name, id }) => name || `กลุ่มไม่มีชื่อ (${id.slice(-6)})`;\n\nlet authenticated = false;\nlet ticket = 0; // Newest page request; late answers from an earlier page are dropped.\nlet groupsNext = null;\nlet current = null; // { id, group, range, next }\n\nfunction notice(message) { $('notice').textContent = message || ''; $('notice').hidden = !message; }\nasync function request(path, { timeout = 30_000, ...options } = {}) {\n  let response;\n  try { response = await fetch(path, { cache: 'no-store', signal: AbortSignal.timeout(timeout), ...options }); }\n  catch { throw new Error('เชื่อมต่อระบบไม่ได้ ตรวจอินเทอร์เน็ตแล้วกดรีเฟรช'); }\n  if (response.status === 204) return null;\n  const data = await response.json().catch(() => ({}));\n  if (!response.ok) {\n    if (response.status === 401 && authenticated) showLogin(true);\n    throw new Error(data.error || 'ระบบทำงานไม่สำเร็จ กรุณาลองใหม่');\n  }\n  return data;\n}\nconst post = (path, body, options) => request(path, { method: 'POST',\n  headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), ...options });\nconst query = (path, values) => `${path}?${new URLSearchParams(Object.entries(values).filter(([, value]) => value))}`;\n\nfunction showLogin(ready) {\n  authenticated = false; ticket++;\n  if ($('delete-dialog').open) $('delete-dialog').close();\n  // Do not leave conversations in the page after signing out.\n  $('groups').replaceChildren(); $('messages').replaceChildren(); $('group-name').textContent = '';\n  $('dashboard').hidden = true; $('top-actions').hidden = true; $('login-panel').hidden = false;\n  $('login-form').hidden = !ready;\n  if (!ready) $('login-description').textContent = 'ยังไม่ได้ตั้งรหัสผ่านหน้าเว็บ ตั้งค่า DASHBOARD_PASSWORD (อย่างน้อย 12 ตัวอักษร) และ SESSION_SECRET ใน Cloudflare ก่อน';\n}\nasync function loadStatus() {\n  const data = await request('/api/status');\n  $('booting').hidden = true;\n  if (!data.authenticated) { showLogin(data.ready); return false; }\n  authenticated = true;\n  $('login-panel').hidden = true; $('dashboard').hidden = false; $('top-actions').hidden = false;\n  $('health').textContent = data.healthy ? 'ปกติ' : 'มีปัญหา';\n  $('last-sync').textContent = data.lastSyncAt ? dateTime(data.lastSyncAt) : 'ยังไม่มี';\n  $('pending-count').textContent = `${number(data.pending)} รายการ`;\n  notice(data.problem);\n  return true;\n}\n\nfunction groupRow(group) {\n  const row = el('li', 'group');\n  const link = el('a'); link.href = `#/group/${encodeURIComponent(group.id)}`;\n  link.append(el('span', 'name', groupLabel(group)), el('span', 'number', `${number(group.count)} ข้อความ`),\n    el('span', 'preview', group.latest ? `${group.latest.sender}: ${group.latest.text}` : 'ยังไม่มีข้อความในชีต'));\n  if (group.latest) { const time = el('time', '', dateTime(group.latest.time)); time.dateTime = group.latest.time; link.append(time); }\n  if (!group.active) link.append(el('span', 'left', 'บอตไม่ได้อยู่ในกลุ่มนี้แล้ว'));\n  row.append(link);\n  if (group.count) {\n    const button = el('button', 'danger', 'ลบข้อความ'); button.type = 'button';\n    button.setAttribute('aria-label', `ลบข้อความในกลุ่ม ${groupLabel(group)}`);\n    button.addEventListener('click', () => openDelete(group, {}));\n    row.append(button);\n  }\n  return row;\n}\nasync function loadGroups(offset = 0) {\n  const mine = ++ticket;\n  $('groups-more').disabled = true;\n  if (!offset) { $('groups').replaceChildren(); $('groups-more').hidden = true; $('groups-empty').textContent = 'กำลังโหลดกลุ่ม'; $('groups-empty').hidden = false; }\n  try {\n    const data = await request(query('/api/groups', { offset }));\n    if (mine !== ticket) return;\n    $('groups').append(...data.groups.map(groupRow));\n    groupsNext = data.next;\n    $('groups-more').hidden = data.next === null;\n    $('groups-empty').hidden = $('groups').childElementCount > 0;\n    $('groups-empty').textContent = 'ยังไม่มีกลุ่ม เชิญบอตเข้ากลุ่ม LINE แล้วส่งข้อความหนึ่งข้อความ กลุ่มจะขึ้นที่นี่';\n  } catch (error) { if (mine === ticket) { $('groups-empty').hidden = true; notice(error.message); } }\n  finally { $('groups-more').disabled = false; }\n}\n\nfunction addMessages(messages) {\n  for (const message of messages) {\n    const day = message.time.slice(0, 10);\n    let section = $('messages').lastElementChild;\n    if (section?.dataset.day !== day) {\n      section = el('section'); section.dataset.day = day;\n      section.append(el('h2', 'day', longDay(message.time)));\n      $('messages').append(section);\n    }\n    const row = el('article', 'message');\n    const time = el('time', '', clock(message.time)); time.dateTime = message.time;\n    row.append(el('span', 'sender', message.sender), el('p', 'text', message.text), time);\n    section.append(row);\n  }\n}\nasync function loadMessages(offset = 0) {\n  const mine = ++ticket; const view = current;\n  $('messages-more').disabled = true;\n  if (!offset) {\n    $('messages').replaceChildren(); $('messages-more').hidden = true; $('message-total').textContent = '';\n    $('messages-empty').textContent = 'กำลังโหลดข้อความ'; $('messages-empty').hidden = false;\n  }\n  const filtered = Boolean(view.range.from || view.range.to);\n  $('filter-clear').hidden = !filtered;\n  try {\n    const data = await request(query('/api/messages', { group: view.id, ...view.range, offset }));\n    if (mine !== ticket) return;\n    view.group = data.group; view.next = data.next;\n    $('group-name').textContent = groupLabel(data.group);\n    $('message-total').textContent = `${number(data.total)} ข้อความ${filtered ? 'ในช่วงที่เลือก' : ''}`;\n    $('open-delete').disabled = !data.total && !filtered;\n    addMessages(data.messages);\n    $('messages-more').hidden = data.next === null;\n    $('messages-empty').hidden = data.total > 0;\n    $('messages-empty').textContent = filtered ? 'ไม่มีข้อความในช่วงวันนี้ ลองเลือกช่วงอื่น' : 'ยังไม่มีข้อความในชีตของกลุ่มนี้';\n  } catch (error) { if (mine === ticket) { $('messages-empty').hidden = true; notice(error.message); } }\n  finally { $('messages-more').disabled = false; }\n}\n\nfunction showPage() {\n  const match = location.hash.match(/^#\\/group\\/(.+)$/);\n  let id = null;\n  try { id = match && decodeURIComponent(match[1]); } catch { /* malformed link: show the list */ }\n  $('groups-view').hidden = Boolean(id); $('messages-view').hidden = !id;\n  if (!id) { current = null; return loadGroups(); }\n  if (current?.id !== id) {\n    current = { id, group: null, range: {}, next: null };\n    $('filter').reset(); $('group-name').textContent = ''; $('open-delete').disabled = true;\n  }\n  return loadMessages();\n}\nasync function refresh() {\n  $('refresh').disabled = true;\n  try { if (await loadStatus()) await showPage(); }\n  catch (error) { $('booting').hidden = true; notice(error.message); }\n  finally { $('refresh').disabled = false; }\n}\n\n// Delete: pick a range, see the exact number, then confirm that number.\nlet deletion = null; // { group, count, check, busy }\nfunction openDelete(group, range) {\n  deletion = { group, count: 0, check: 0, busy: false };\n  $('delete-group').textContent = `กลุ่ม ${groupLabel(group)}`;\n  $('delete-from').value = range.from || ''; $('delete-to').value = range.to || '';\n  $('delete-cancel').disabled = false;\n  $('delete-dialog').showModal();\n  countDeletion();\n}\nasync function countDeletion() {\n  const target = deletion; const mine = ++target.check;\n  const from = $('delete-from').value; const to = $('delete-to').value;\n  target.count = 0;\n  $('delete-submit').disabled = true; $('delete-submit').textContent = 'ลบข้อความ';\n  if (!from || !to) { $('delete-count').textContent = 'เลือกวันที่เริ่มและวันที่สิ้นสุด'; return; }\n  if (from > to) { $('delete-count').textContent = 'วันที่เริ่มต้องไม่อยู่หลังวันที่สิ้นสุด'; return; }\n  $('delete-count').textContent = 'กำลังนับข้อความ';\n  try {\n    const { total } = await request(query('/api/messages', { group: target.group.id, from, to }));\n    if (target !== deletion || mine !== target.check) return;\n    target.count = total;\n    const days = from === to ? `วันที่ ${shortDay(from)}` : `${shortDay(from)} ถึง ${shortDay(to)}`;\n    $('delete-count').textContent = total ? `พบ ${number(total)} ข้อความ ${days}` : `ไม่มีข้อความ ${days}`;\n    $('delete-submit').disabled = !total;\n    if (total) $('delete-submit').textContent = `ลบ ${number(total)} ข้อความ`;\n  } catch (error) { if (target === deletion && mine === target.check) $('delete-count').textContent = error.message; }\n}\nfor (const id of ['delete-from', 'delete-to']) $(id).addEventListener('change', countDeletion);\n$('delete-cancel').addEventListener('click', () => $('delete-dialog').close());\n$('delete-dialog').addEventListener('cancel', (event) => { if (deletion?.busy) event.preventDefault(); });\n$('delete-form').addEventListener('submit', async (event) => {\n  event.preventDefault();\n  const target = deletion;\n  if (!target.count || target.busy) return;\n  target.busy = true;\n  const inputs = ['delete-from', 'delete-to', 'delete-cancel', 'delete-submit'].map($);\n  const body = { group: target.group.id, from: $('delete-from').value, to: $('delete-to').value, expected: target.count };\n  for (const input of inputs) input.disabled = true;\n  $('delete-submit').textContent = 'กำลังลบ';\n  let failure = null; let result = null;\n  try { result = await post('/api/messages/delete', body, { timeout: 60_000 }); }\n  catch (error) { failure = error; }\n  for (const input of inputs) input.disabled = false;\n  target.busy = false;\n  if (!authenticated) return;\n  if (failure) { await countDeletion(); $('delete-count').textContent = `${failure.message} ${$('delete-count').textContent}`; return; }\n  $('delete-dialog').close();\n  await refresh();\n  notice(`ลบแล้ว ${number(result.deleted)} ข้อความ`);\n});\n\n$('login-form').addEventListener('submit', async (event) => {\n  event.preventDefault();\n  $('login-button').disabled = true;\n  try { await post('/auth/login', { password: $('password').value }); $('password').value = ''; await refresh(); }\n  catch (error) { notice(error.message); $('password').select(); }\n  finally { $('login-button').disabled = false; }\n});\n$('logout').addEventListener('click', async () => {\n  try { await request('/auth/logout', { method: 'POST' }); await loadStatus(); notice(''); }\n  catch (error) { notice(error.message); }\n});\n$('refresh').addEventListener('click', refresh);\n$('groups-more').addEventListener('click', () => loadGroups(groupsNext));\n$('messages-more').addEventListener('click', () => loadMessages(current.next));\n$('open-delete').addEventListener('click', () => openDelete(current.group, current.range));\n$('filter').addEventListener('submit', (event) => {\n  event.preventDefault();\n  const from = $('filter-from').value; const to = $('filter-to').value;\n  if (from && to && from > to) { notice('วันที่เริ่มต้องไม่อยู่หลังวันที่สิ้นสุด'); return; }\n  notice(''); current.range = { from, to }; loadMessages();\n});\n$('filter-clear').addEventListener('click', () => { $('filter').reset(); current.range = {}; loadMessages(); });\naddEventListener('hashchange', () => {\n  if (!authenticated) return;\n  notice(''); scrollTo(0, 0); showPage();\n  if (current) $('group-name').focus();\n});\nrefresh();\nsetInterval(() => { if (!document.hidden && authenticated && !$('groups-view').hidden && !deletion?.busy) loadStatus().catch(() => {}); }, 60_000);\n", "type": "text/javascript; charset=utf-8" }, "/": { "body": '<!doctype html>\n<html lang="th">\n<head>\n  <meta charset="UTF-8">\n  <meta name="viewport" content="width=device-width, initial-scale=1">\n  <meta name="theme-color" content="#150016">\n  <title>LINE Archive</title>\n  <link rel="preconnect" href="https://fonts.googleapis.com">\n  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>\n  <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Kanit:wght@400;500;600&amp;display=swap">\n  <link rel="stylesheet" href="/styles.css?v=4b4d091ab1">\n  <script type="module" src="/app.js?v=8bba2e7eda"><\/script>\n</head>\n<body>\n  <header class="top">\n    <a class="brand" href="#/">LINE Archive</a>\n    <div class="top-actions" id="top-actions" hidden>\n      <button id="refresh" class="quiet" type="button">รีเฟรช</button>\n      <button id="logout" class="quiet" type="button">ออกจากระบบ</button>\n    </div>\n  </header>\n  <main>\n    <p id="notice" class="notice" role="status" aria-live="polite" hidden></p>\n    <p id="booting" class="empty">กำลังโหลด</p>\n\n    <section id="login-panel" class="login" hidden>\n      <h1>ใส่รหัสผ่าน</h1>\n      <p id="login-description">เบราว์เซอร์นี้จะจำไว้ 30 วัน</p>\n      <form id="login-form" hidden>\n        <input type="text" name="username" value="LINE Archive" autocomplete="username" hidden>\n        <label for="password">รหัสผ่าน</label>\n        <input id="password" name="password" type="password" autocomplete="current-password" required>\n        <button id="login-button" class="primary" type="submit">เข้าสู่ระบบ</button>\n      </form>\n    </section>\n\n    <div id="dashboard" hidden>\n      <section id="groups-view">\n        <dl class="capsules" aria-label="สถานะระบบ">\n          <div><dt>ระบบ</dt><dd id="health"></dd></div>\n          <div><dt>บันทึกล่าสุด</dt><dd id="last-sync"></dd></div>\n          <div><dt>รอบันทึก</dt><dd id="pending-count"></dd></div>\n        </dl>\n        <h1>กลุ่ม</h1>\n        <ul id="groups" class="rows"></ul>\n        <p id="groups-empty" class="empty" hidden></p>\n        <button id="groups-more" class="secondary more" type="button" hidden>โหลดกลุ่มเพิ่ม</button>\n      </section>\n\n      <section id="messages-view" hidden>\n        <a class="back" href="#/">กลับไปหน้ากลุ่ม</a>\n        <div class="title-row">\n          <div><h1 id="group-name" tabindex="-1"></h1><p id="message-total" class="muted" aria-live="polite"></p></div>\n          <button id="open-delete" class="danger" type="button">ลบข้อความ</button>\n        </div>\n        <form id="filter" class="range">\n          <label>ตั้งแต่<input id="filter-from" type="date"></label>\n          <label>ถึง<input id="filter-to" type="date"></label>\n          <button class="secondary" type="submit">แสดงช่วงนี้</button>\n          <button id="filter-clear" class="quiet" type="button" hidden>แสดงทั้งหมด</button>\n        </form>\n        <div id="messages"></div>\n        <p id="messages-empty" class="empty" hidden></p>\n        <button id="messages-more" class="secondary more" type="button" hidden>โหลดข้อความเก่ากว่านี้</button>\n      </section>\n    </div>\n  </main>\n\n  <dialog id="delete-dialog" aria-labelledby="delete-title">\n    <form id="delete-form">\n      <h2 id="delete-title">ลบข้อความตามช่วงวัน</h2>\n      <p id="delete-group" class="muted"></p>\n      <div class="range">\n        <label>ตั้งแต่<input id="delete-from" type="date" required></label>\n        <label>ถึง<input id="delete-to" type="date" required></label>\n      </div>\n      <p id="delete-count" class="count" role="status" aria-live="polite"></p>\n      <p class="muted">ข้อความจะถูกลบออกจากไฟล์ Google Sheets และกู้คืนจากหน้านี้ไม่ได้</p>\n      <div class="dialog-actions">\n        <button id="delete-cancel" class="quiet" type="button">ยกเลิก</button>\n        <button id="delete-submit" class="danger solid" type="submit" disabled>ลบข้อความ</button>\n      </div>\n    </form>\n  </dialog>\n</body>\n</html>\n', "type": "text/html; charset=utf-8" } };

// archive:archive-schema
var archive_schema_default = ["CREATE TABLE messages (\r\n    group_id TEXT NOT NULL CHECK (length(group_id) > 0),\r\n    message_id TEXT NOT NULL CHECK (length(message_id) > 0),\r\n    sender_id TEXT,\r\n    sender_display_name TEXT,\r\n    sent_at_ms INTEGER NOT NULL CHECK (sent_at_ms >= 0),\r\n    received_at_ms INTEGER NOT NULL CHECK (received_at_ms >= 0),\r\n    original_text TEXT NOT NULL,\r\n    replied_to_message_id TEXT,\r\n    PRIMARY KEY (group_id, message_id)\r\n)", "CREATE INDEX messages_group_sent ON messages(group_id, sent_at_ms)", "CREATE TABLE message_events (\r\n    webhook_event_id TEXT PRIMARY KEY NOT NULL CHECK (length(webhook_event_id) > 0),\r\n    group_id TEXT NOT NULL CHECK (length(group_id) > 0),\r\n    message_id TEXT NOT NULL CHECK (length(message_id) > 0),\r\n    event_type TEXT NOT NULL CHECK (event_type IN ('received', 'edited', 'unsent')),\r\n    event_at_ms INTEGER NOT NULL CHECK (event_at_ms >= 0),\r\n    received_at_ms INTEGER NOT NULL CHECK (received_at_ms >= 0),\r\n    text TEXT,\r\n    sheets_synced_at_ms INTEGER CHECK (sheets_synced_at_ms >= 0),\r\n    CHECK (\r\n        (event_type IN ('received', 'edited') AND text IS NOT NULL)\r\n        OR (event_type = 'unsent' AND text IS NULL)\r\n    )\r\n)", "CREATE INDEX events_message_time\r\n    ON message_events(group_id, message_id, event_type, event_at_ms, webhook_event_id)", "CREATE INDEX events_pending\r\n    ON message_events(received_at_ms) WHERE sheets_synced_at_ms IS NULL", "CREATE VIEW message_current AS\r\nSELECT\r\n    m.group_id,\r\n    m.message_id,\r\n    m.sender_id,\r\n    m.sender_display_name,\r\n    m.sent_at_ms,\r\n    strftime('%Y-%m-%dT%H:%M:%f', m.sent_at_ms / 1000.0,\r\n             'unixepoch', '+7 hours') || '+07:00' AS sent_at_thai,\r\n    'Asia/Bangkok' AS timezone,\r\n    m.received_at_ms,\r\n    m.original_text,\r\n    COALESCE((\r\n        SELECT e.text FROM message_events e\r\n        WHERE e.group_id = m.group_id AND e.message_id = m.message_id\r\n          AND e.event_type = 'edited'\r\n        ORDER BY e.event_at_ms DESC, e.webhook_event_id DESC LIMIT 1\r\n    ), m.original_text) AS current_text,\r\n    m.replied_to_message_id,\r\n    CASE\r\n        WHEN EXISTS (\r\n            SELECT 1 FROM message_events e\r\n            WHERE e.group_id = m.group_id AND e.message_id = m.message_id\r\n              AND e.event_type = 'unsent'\r\n        ) THEN 'unsent'\r\n        WHEN EXISTS (\r\n            SELECT 1 FROM message_events e\r\n            WHERE e.group_id = m.group_id AND e.message_id = m.message_id\r\n              AND e.event_type = 'edited'\r\n        ) THEN 'edited'\r\n        ELSE 'active'\r\n    END AS message_status,\r\n    (SELECT MAX(e.event_at_ms) FROM message_events e\r\n     WHERE e.group_id = m.group_id AND e.message_id = m.message_id\r\n       AND e.event_type = 'edited') AS edited_at_ms,\r\n    (SELECT MAX(e.event_at_ms) FROM message_events e\r\n     WHERE e.group_id = m.group_id AND e.message_id = m.message_id\r\n       AND e.event_type = 'unsent') AS unsent_at_ms,\r\n    1 + (SELECT COUNT(*) FROM message_events e\r\n         WHERE e.group_id = m.group_id AND e.message_id = m.message_id\r\n           AND e.event_type = 'edited') AS version_count\r\nFROM messages m", "CREATE VIEW ai_messages AS\r\nSELECT group_id, message_id, sender_id, sender_display_name,\r\n       sent_at_ms, sent_at_thai, timezone, current_text,\r\n       replied_to_message_id, message_status, edited_at_ms, version_count\r\nFROM message_current\r\nWHERE message_status <> 'unsent'", "CREATE VIEW message_history AS\r\nSELECT e.webhook_event_id, e.group_id, e.message_id,\r\n       e.event_type, e.event_at_ms,\r\n       strftime('%Y-%m-%dT%H:%M:%f', e.event_at_ms / 1000.0,\r\n                'unixepoch', '+7 hours') || '+07:00' AS event_at_thai,\r\n       'Asia/Bangkok' AS timezone,\r\n       e.text, e.received_at_ms, e.sheets_synced_at_ms\r\nFROM message_events e", "CREATE TABLE settings (\r\n    key TEXT PRIMARY KEY NOT NULL,\r\n    value TEXT NOT NULL\r\n)", "CREATE TABLE chat_groups (\r\n    group_id TEXT PRIMARY KEY NOT NULL,\r\n    display_name TEXT,\r\n    active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),\r\n    updated_at_ms INTEGER NOT NULL\r\n)", "CREATE TABLE member_profiles (\r\n    group_id TEXT NOT NULL,\r\n    sender_id TEXT NOT NULL,\r\n    display_name TEXT,\r\n    expires_at_ms INTEGER NOT NULL,\r\n    PRIMARY KEY (group_id, sender_id)\r\n)", "CREATE TABLE workbooks (\r\n    month TEXT PRIMARY KEY NOT NULL,\r\n    spreadsheet_id TEXT NOT NULL,\r\n    created_at_ms INTEGER NOT NULL,\r\n    expired INTEGER NOT NULL DEFAULT 0 CHECK (expired IN (0, 1))\r\n)", "CREATE TABLE sheet_targets (\r\n    month TEXT NOT NULL,\r\n    group_id TEXT NOT NULL,\r\n    kind TEXT NOT NULL CHECK (kind IN ('messages', 'history')),\r\n    sheet_id INTEGER NOT NULL,\r\n    title TEXT NOT NULL,\r\n    next_row INTEGER NOT NULL DEFAULT 2,\r\n    capacity INTEGER NOT NULL DEFAULT 100,\r\n    PRIMARY KEY (month, group_id, kind),\r\n    UNIQUE (month, sheet_id)\r\n)", "CREATE TABLE sheet_rows (\r\n    group_id TEXT NOT NULL,\r\n    kind TEXT NOT NULL CHECK (kind IN ('messages', 'history')),\r\n    reference_id TEXT NOT NULL,\r\n    month TEXT NOT NULL,\r\n    row_number INTEGER NOT NULL,\r\n    recorded_at_ms INTEGER NOT NULL,\r\n    PRIMARY KEY (group_id, kind, reference_id)\r\n)", "CREATE TABLE leases (\r\n    name TEXT PRIMARY KEY NOT NULL,\r\n    token TEXT NOT NULL,\r\n    expires_at_ms INTEGER NOT NULL\r\n)", "ALTER TABLE message_events ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0", "ALTER TABLE message_events ADD COLUMN next_attempt_at_ms INTEGER NOT NULL DEFAULT 0", "ALTER TABLE message_events ADD COLUMN last_error TEXT", "DROP INDEX events_pending", "CREATE INDEX events_pending ON message_events(next_attempt_at_ms, received_at_ms)\r\n    WHERE sheets_synced_at_ms IS NULL", "CREATE INDEX events_completed ON message_events(sheets_synced_at_ms)\r\n    WHERE sheets_synced_at_ms IS NOT NULL", "CREATE INDEX messages_received ON messages(received_at_ms)", "CREATE INDEX sheet_rows_recorded ON sheet_rows(recorded_at_ms)", "CREATE INDEX profiles_expiry ON member_profiles(expires_at_ms)"];

// src/dashboard-bootstrap.js
var ready = /* @__PURE__ */ new WeakMap();
var requiredTables = [
  "messages",
  "message_events",
  "settings",
  "chat_groups",
  "member_profiles",
  "workbooks",
  "sheet_targets",
  "sheet_rows",
  "leases"
];
async function initialized(db) {
  const tables = (await db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all()).results.map((r) => r.name);
  if (!tables.includes("settings")) return false;
  const marker = await db.prepare("SELECT value FROM settings WHERE key='dashboard_schema_version'").first();
  if (marker?.value === "3" && requiredTables.every((name) => tables.includes(name))) return true;
  return false;
}
async function initialize(db, statements) {
  if (await initialized(db)) return;
  const tables = (await db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all()).results.map((r) => r.name);
  if (requiredTables.some((name) => tables.includes(name))) {
    throw new Error("ฐานข้อมูลนี้มีตารางอยู่แล้วแต่ไม่ใช่ชุด Dashboard ที่พร้อมใช้ กรุณาเลือกฐาน D1 ใหม่ที่ว่าง โดยไม่ลบข้อมูลเดิม");
  }
  try {
    await db.batch([
      ...statements.map((sql) => db.prepare(sql)),
      db.prepare("INSERT INTO settings(key,value) VALUES ('dashboard_schema_version','3')")
    ]);
  } catch (error) {
    if (!await initialized(db)) throw error;
  }
}
async function ensureDashboardDatabase(db, statements) {
  if (!db?.prepare) throw new Error("ยังไม่ได้เชื่อม D1 binding ชื่อ DB ในหน้า Bindings ของ Worker");
  let pending = ready.get(db);
  if (!pending) {
    pending = initialize(db, statements);
    ready.set(db, pending);
  }
  try {
    await pending;
  } catch (error) {
    ready.delete(db);
    throw error;
  }
}

// src/dashboard-entry.js
function environment(env) {
  return { ...env, ASSETS: {
    async fetch(request) {
      const asset = archive_static_assets_default[new URL(request.url).pathname];
      if (!asset || !["GET", "HEAD"].includes(request.method)) return new Response("Not found", { status: 404 });
      return new Response(request.method === "HEAD" ? null : asset.body, {
        headers: { "content-type": asset.type, "cache-control": "no-cache" }
      });
    }
  } };
}
var dashboard_entry_default = {
  async fetch(request, env, ctx) {
    try {
      await ensureDashboardDatabase(env.DB, archive_schema_default);
    } catch (error) {
      const known = error.message.startsWith("ยังไม่ได้") || error.message.startsWith("ฐานข้อมูลนี้");
      return secure(json({ error: known ? error.message : "เตรียมฐานข้อมูลไม่สำเร็จ ตรวจ D1 binding และโควตา แล้วลองใหม่" }, 503));
    }
    return worker_default.fetch(request, environment(env), ctx);
  },
  async scheduled(controller, env, ctx) {
    await ensureDashboardDatabase(env.DB, archive_schema_default);
    return worker_default.scheduled(controller, environment(env), ctx);
  }
};
export {
  dashboard_entry_default as default
};
