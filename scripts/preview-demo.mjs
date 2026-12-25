// Visual QA only: localhost-only server, no credentials and no external APIs.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve, sep } from 'node:path';
import { CONTENT_SECURITY_POLICY } from '../src/http.js';

const root = fileURLToPath(new URL('../public/', import.meta.url));
const DEMO_PASSWORD = 'demo-password';
let authenticated = false;
const people = ['คุณเอ', 'บี ฝ่ายขาย', 'ช่างซี'];
const lines = ['ของเข้าแล้วนะคะ เช็กจำนวนให้ด้วย', 'รับทราบครับ', 'พรุ่งนี้ประชุม 9 โมง ห้องใหญ่\nเตรียมสรุปยอดมาด้วย', 'https://example.com/a-very-long-link/that-should-wrap-inside-the-row/without-breaking-the-layout/0123456789', 'ขอบคุณครับ'];
const sample = (count) => Array.from({ length: count }, (_, i) => ({ sender: people[i % 3], text: lines[i % 5],
  time: `${new Date(Date.now() + 7 * 3600_000 - i * 5 * 3600_000).toISOString().slice(0, 19)}+07:00` }));
const groups = [['g1', 'ทีมขายหน้าร้าน', true, 128], ['g2', 'แจ้งซ่อมและติดตามงานบริการหลังการขาย สาขาใหญ่', true, 42],
  ['g3', null, true, 0], ['g4', 'โปรเจกต์ปีที่แล้ว', false, 7]].map(([id, name, active, count]) => ({ id, name, active, messages: sample(count) }));
const within = (q) => (m) => (!q.from || m.time.slice(0, 10) >= q.from) && (!q.to || m.time.slice(0, 10) <= q.to);
createServer(async (req, res) => {
  const { pathname, searchParams } = new URL(req.url, 'http://127.0.0.1:8788');
  const send = (data) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(data)); };
  if (pathname === '/mockup') {
    const content = await readFile(new URL('./line-archive-mockup.html', import.meta.url));
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(content); return;
  }
  if (pathname === '/api/status') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(authenticated
      ? { authenticated, healthy: true, problem: null, pending: 3, lastSyncAt: Date.now() - 60_000 }
      : { authenticated, ready: true })); return;
  }
  if (authenticated && pathname === '/api/groups') {
    send({ groups: groups.map(({ messages, ...g }) => ({ ...g, count: messages.length, latest: messages[0] ?? null })), next: null }); return;
  }
  if (authenticated && pathname === '/api/messages') {
    const q = Object.fromEntries(searchParams); const { messages, ...group } = groups.find((g) => g.id === q.group);
    const found = messages.filter(within(q)); const offset = Number(q.offset || 0);
    send({ group, total: found.length, messages: found.slice(offset, offset + 50), next: found.length > offset + 50 ? offset + 50 : null }); return;
  }
  if (authenticated && pathname === '/api/messages/delete') {
    let body = ''; for await (const chunk of req) body += chunk;
    const q = JSON.parse(body); const group = groups.find((g) => g.id === q.group); const before = group.messages.length;
    group.messages = group.messages.filter((m) => !within(q)(m)); send({ deleted: before - group.messages.length }); return;
  }
  if (pathname === '/auth/login' && req.method === 'POST') {
    let body = ''; for await (const chunk of req) body += chunk;
    authenticated = JSON.parse(body).password === DEMO_PASSWORD;
    res.writeHead(authenticated ? 204 : 401, { 'content-type': 'application/json' });
    res.end(authenticated ? undefined : '{"error":"รหัสผ่านไม่ถูกต้อง"}'); return;
  }
  if (pathname === '/auth/logout' && req.method === 'POST') { authenticated = false; res.writeHead(204); res.end(); return; }
  const path = resolve(root, `.${pathname === '/' ? '/index.html' : pathname}`);
  if (!path.startsWith(root.endsWith(sep) ? root : `${root}${sep}`)) { res.writeHead(403); res.end(); return; }
  try {
    const content = await readFile(path);
    const mime = path.endsWith('.css') ? 'text/css' : path.endsWith('.js') ? 'text/javascript' : 'text/html';
    res.writeHead(200, { 'content-type': `${mime}; charset=utf-8`, 'cache-control': 'no-store', 'content-security-policy': CONTENT_SECURITY_POLICY });
    res.end(content);
  } catch { res.writeHead(404); res.end(); }
}).listen(8788, '127.0.0.1', () => console.log(`Demo UI (sample data only): http://127.0.0.1:8788 password: ${DEMO_PASSWORD}`));
