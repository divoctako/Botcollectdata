// Visual QA only: localhost-only server, no credentials and no external APIs.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve, sep } from 'node:path';

const root = fileURLToPath(new URL('../public/', import.meta.url));
const DEMO_PASSWORD = 'demo-password';
let authenticated = false;
createServer(async (req, res) => {
  const pathname = new URL(req.url, 'http://127.0.0.1:8788').pathname;
  if (pathname === '/mockup') {
    const content = await readFile(new URL('./line-archive-mockup.html', import.meta.url));
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(content); return;
  }
  if (pathname === '/api/status') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(authenticated
      ? { demo: true, authenticated, healthy: true, problem: null, pending: 3, lastSyncAt: Date.now() - 60_000 }
      : { authenticated, ready: true })); return;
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
    const mime = path.endsWith('.jpg') ? 'image/jpeg' : path.endsWith('.css') ? 'text/css' : path.endsWith('.js') ? 'text/javascript' : 'text/html';
    res.writeHead(200, { 'content-type': `${mime}; charset=utf-8`, 'cache-control': 'no-store' });
    res.end(content);
  } catch { res.writeHead(404); res.end(); }
}).listen(8788, '127.0.0.1', () => console.log(`Demo UI (sample data only): http://127.0.0.1:8788 password: ${DEMO_PASSWORD}`));
