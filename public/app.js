const $ = (id) => document.getElementById(id);
const date = (value) => value ? new Intl.DateTimeFormat('th-TH', {
  timeZone: 'Asia/Bangkok', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
}).format(new Date(value)) : 'ยังไม่มีข้อมูล';
const number = (value) => new Intl.NumberFormat('th-TH').format(value || 0);
let authenticated = false;
let loading = false;

function notice(message) { $('notice').textContent = message || ''; $('notice').hidden = !message; }
function badge(text) { $('connection-text').textContent = text; }
function render(data) {
  authenticated = data.authenticated;
  $('login-panel').hidden = authenticated;
  $('dashboard').hidden = !authenticated;
  $('logout').hidden = !authenticated;
  $('last-refresh').textContent = `อัปเดตสถานะ ${date(Date.now())}`;
  if (!authenticated) {
    badge('ต้องใส่รหัสผ่าน');
    $('login-form').hidden = !data.ready;
    if (!data.ready) $('login-description').textContent = 'ยังไม่ได้ตั้งรหัสผ่านหน้าเว็บ ตั้งค่า DASHBOARD_PASSWORD (อย่างน้อย 12 ตัวอักษร) และ SESSION_SECRET ใน Cloudflare ก่อน';
    return;
  }
  badge(data.healthy ? 'ระบบปกติ' : 'ต้องตรวจสอบ');
  $('health').textContent = data.healthy ? 'ปกติ' : 'มีปัญหา';
  $('last-sync').textContent = date(data.lastSyncAt);
  $('pending-count').textContent = number(data.pending);
  notice(data.demo ? 'โหมดตัวอย่างหน้าจอ — ข้อมูลจำลอง' : data.problem);
}
async function request(path, options) {
  const response = await fetch(path, { cache: 'no-store', ...options });
  if (response.status === 204) return null;
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'ระบบทำงานไม่สำเร็จ กรุณาลองใหม่');
  return data;
}
async function load() {
  if (loading) return;
  loading = true;
  try { const data = await request('/api/status'); notice(''); render(data); }
  catch (error) { notice(error.message); badge('เชื่อมต่อระบบไม่สำเร็จ'); }
  finally { loading = false; }
}
$('login-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('login-button').disabled = true;
  try {
    await request('/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: $('password').value }) });
    $('password').value = '';
    await load();
  } catch (error) { notice(error.message); $('password').select(); }
  finally { $('login-button').disabled = false; }
});
$('refresh').addEventListener('click', load);
$('logout').addEventListener('click', async () => {
  try { await request('/auth/logout', { method: 'POST' }); await load(); }
  catch (error) { notice(error.message); }
});
load();
setInterval(() => { if (!document.hidden && authenticated) load(); }, 30_000);
