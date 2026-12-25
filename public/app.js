const $ = (id) => document.getElementById(id);
const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};
const format = (options) => { const f = new Intl.DateTimeFormat('th-TH', { timeZone: 'Asia/Bangkok', ...options }); return (value) => f.format(new Date(value)); };
const dateTime = format({ day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const clock = format({ hour: '2-digit', minute: '2-digit' });
const longDay = format({ weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const shortDay = format({ day: 'numeric', month: 'short', year: 'numeric' });
const number = (value) => new Intl.NumberFormat('th-TH').format(value || 0);
const groupLabel = ({ name, id }) => name || `กลุ่มไม่มีชื่อ (${id.slice(-6)})`;

let authenticated = false;
let ticket = 0; // Newest page request; late answers from an earlier page are dropped.
let groupsNext = null;
let current = null; // { id, group, range, next }

function notice(message) { $('notice').textContent = message || ''; $('notice').hidden = !message; }
async function request(path, { timeout = 30_000, ...options } = {}) {
  let response;
  try { response = await fetch(path, { cache: 'no-store', signal: AbortSignal.timeout(timeout), ...options }); }
  catch { throw new Error('เชื่อมต่อระบบไม่ได้ ตรวจอินเทอร์เน็ตแล้วกดรีเฟรช'); }
  if (response.status === 204) return null;
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (response.status === 401 && authenticated) showLogin(true);
    throw new Error(data.error || 'ระบบทำงานไม่สำเร็จ กรุณาลองใหม่');
  }
  return data;
}
const post = (path, body, options) => request(path, { method: 'POST',
  headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), ...options });
const query = (path, values) => `${path}?${new URLSearchParams(Object.entries(values).filter(([, value]) => value))}`;

function showLogin(ready) {
  authenticated = false; ticket++;
  if ($('delete-dialog').open) $('delete-dialog').close();
  // Do not leave conversations in the page after signing out.
  $('groups').replaceChildren(); $('messages').replaceChildren(); $('group-name').textContent = '';
  $('dashboard').hidden = true; $('top-actions').hidden = true; $('login-panel').hidden = false;
  $('login-form').hidden = !ready;
  if (!ready) $('login-description').textContent = 'ยังไม่ได้ตั้งรหัสผ่านหน้าเว็บ ตั้งค่า DASHBOARD_PASSWORD (อย่างน้อย 12 ตัวอักษร) และ SESSION_SECRET ใน Cloudflare ก่อน';
}
async function loadStatus() {
  const data = await request('/api/status');
  $('booting').hidden = true;
  if (!data.authenticated) { showLogin(data.ready); return false; }
  authenticated = true;
  $('login-panel').hidden = true; $('dashboard').hidden = false; $('top-actions').hidden = false;
  $('health').textContent = data.healthy ? 'ปกติ' : 'มีปัญหา';
  $('last-sync').textContent = data.lastSyncAt ? dateTime(data.lastSyncAt) : 'ยังไม่มี';
  $('pending-count').textContent = `${number(data.pending)} รายการ`;
  notice(data.problem);
  return true;
}

function groupRow(group) {
  const row = el('li', 'group');
  const link = el('a'); link.href = `#/group/${encodeURIComponent(group.id)}`;
  link.append(el('span', 'name', groupLabel(group)), el('span', 'number', `${number(group.count)} ข้อความ`),
    el('span', 'preview', group.latest ? `${group.latest.sender}: ${group.latest.text}` : 'ยังไม่มีข้อความในชีต'));
  if (group.latest) { const time = el('time', '', dateTime(group.latest.time)); time.dateTime = group.latest.time; link.append(time); }
  if (!group.active) link.append(el('span', 'left', 'บอตไม่ได้อยู่ในกลุ่มนี้แล้ว'));
  row.append(link);
  if (group.count) {
    const button = el('button', 'danger', 'ลบข้อความ'); button.type = 'button';
    button.setAttribute('aria-label', `ลบข้อความในกลุ่ม ${groupLabel(group)}`);
    button.addEventListener('click', () => openDelete(group, {}));
    row.append(button);
  }
  return row;
}
async function loadGroups(offset = 0) {
  const mine = ++ticket;
  $('groups-more').disabled = true;
  if (!offset) { $('groups').replaceChildren(); $('groups-more').hidden = true; $('groups-empty').textContent = 'กำลังโหลดกลุ่ม'; $('groups-empty').hidden = false; }
  try {
    const data = await request(query('/api/groups', { offset }));
    if (mine !== ticket) return;
    $('groups').append(...data.groups.map(groupRow));
    groupsNext = data.next;
    $('groups-more').hidden = data.next === null;
    $('groups-empty').hidden = $('groups').childElementCount > 0;
    $('groups-empty').textContent = 'ยังไม่มีกลุ่ม เชิญบอตเข้ากลุ่ม LINE แล้วส่งข้อความหนึ่งข้อความ กลุ่มจะขึ้นที่นี่';
  } catch (error) { if (mine === ticket) { $('groups-empty').hidden = true; notice(error.message); } }
  finally { $('groups-more').disabled = false; }
}

function addMessages(messages) {
  for (const message of messages) {
    const day = message.time.slice(0, 10);
    let section = $('messages').lastElementChild;
    if (section?.dataset.day !== day) {
      section = el('section'); section.dataset.day = day;
      section.append(el('h2', 'day', longDay(message.time)));
      $('messages').append(section);
    }
    const row = el('article', 'message');
    const time = el('time', '', clock(message.time)); time.dateTime = message.time;
    row.append(el('span', 'sender', message.sender), el('p', 'text', message.text), time);
    section.append(row);
  }
}
async function loadMessages(offset = 0) {
  const mine = ++ticket; const view = current;
  $('messages-more').disabled = true;
  if (!offset) {
    $('messages').replaceChildren(); $('messages-more').hidden = true; $('message-total').textContent = '';
    $('messages-empty').textContent = 'กำลังโหลดข้อความ'; $('messages-empty').hidden = false;
  }
  const filtered = Boolean(view.range.from || view.range.to);
  $('filter-clear').hidden = !filtered;
  try {
    const data = await request(query('/api/messages', { group: view.id, ...view.range, offset }));
    if (mine !== ticket) return;
    view.group = data.group; view.next = data.next;
    $('group-name').textContent = groupLabel(data.group);
    $('message-total').textContent = `${number(data.total)} ข้อความ${filtered ? 'ในช่วงที่เลือก' : ''}`;
    $('open-delete').disabled = !data.total && !filtered;
    addMessages(data.messages);
    $('messages-more').hidden = data.next === null;
    $('messages-empty').hidden = data.total > 0;
    $('messages-empty').textContent = filtered ? 'ไม่มีข้อความในช่วงวันนี้ ลองเลือกช่วงอื่น' : 'ยังไม่มีข้อความในชีตของกลุ่มนี้';
  } catch (error) { if (mine === ticket) { $('messages-empty').hidden = true; notice(error.message); } }
  finally { $('messages-more').disabled = false; }
}

function showPage() {
  const match = location.hash.match(/^#\/group\/(.+)$/);
  let id = null;
  try { id = match && decodeURIComponent(match[1]); } catch { /* malformed link: show the list */ }
  $('groups-view').hidden = Boolean(id); $('messages-view').hidden = !id;
  if (!id) { current = null; return loadGroups(); }
  if (current?.id !== id) {
    current = { id, group: null, range: {}, next: null };
    $('filter').reset(); $('group-name').textContent = ''; $('open-delete').disabled = true;
  }
  return loadMessages();
}
async function refresh() {
  $('refresh').disabled = true;
  try { if (await loadStatus()) await showPage(); }
  catch (error) { $('booting').hidden = true; notice(error.message); }
  finally { $('refresh').disabled = false; }
}

// Delete: pick a range, see the exact number, then confirm that number.
let deletion = null; // { group, count, check, busy }
function openDelete(group, range) {
  deletion = { group, count: 0, check: 0, busy: false };
  $('delete-group').textContent = `กลุ่ม ${groupLabel(group)}`;
  $('delete-from').value = range.from || ''; $('delete-to').value = range.to || '';
  $('delete-cancel').disabled = false;
  $('delete-dialog').showModal();
  countDeletion();
}
async function countDeletion() {
  const target = deletion; const mine = ++target.check;
  const from = $('delete-from').value; const to = $('delete-to').value;
  target.count = 0;
  $('delete-submit').disabled = true; $('delete-submit').textContent = 'ลบข้อความ';
  if (!from || !to) { $('delete-count').textContent = 'เลือกวันที่เริ่มและวันที่สิ้นสุด'; return; }
  if (from > to) { $('delete-count').textContent = 'วันที่เริ่มต้องไม่อยู่หลังวันที่สิ้นสุด'; return; }
  $('delete-count').textContent = 'กำลังนับข้อความ';
  try {
    const { total } = await request(query('/api/messages', { group: target.group.id, from, to }));
    if (target !== deletion || mine !== target.check) return;
    target.count = total;
    const days = from === to ? `วันที่ ${shortDay(from)}` : `${shortDay(from)} ถึง ${shortDay(to)}`;
    $('delete-count').textContent = total ? `พบ ${number(total)} ข้อความ ${days}` : `ไม่มีข้อความ ${days}`;
    $('delete-submit').disabled = !total;
    if (total) $('delete-submit').textContent = `ลบ ${number(total)} ข้อความ`;
  } catch (error) { if (target === deletion && mine === target.check) $('delete-count').textContent = error.message; }
}
for (const id of ['delete-from', 'delete-to']) $(id).addEventListener('change', countDeletion);
$('delete-cancel').addEventListener('click', () => $('delete-dialog').close());
$('delete-dialog').addEventListener('cancel', (event) => { if (deletion?.busy) event.preventDefault(); });
$('delete-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const target = deletion;
  if (!target.count || target.busy) return;
  target.busy = true;
  const inputs = ['delete-from', 'delete-to', 'delete-cancel', 'delete-submit'].map($);
  const body = { group: target.group.id, from: $('delete-from').value, to: $('delete-to').value, expected: target.count };
  for (const input of inputs) input.disabled = true;
  $('delete-submit').textContent = 'กำลังลบ';
  let failure = null; let result = null;
  try { result = await post('/api/messages/delete', body, { timeout: 60_000 }); }
  catch (error) { failure = error; }
  for (const input of inputs) input.disabled = false;
  target.busy = false;
  if (!authenticated) return;
  if (failure) { await countDeletion(); $('delete-count').textContent = `${failure.message} ${$('delete-count').textContent}`; return; }
  $('delete-dialog').close();
  await refresh();
  notice(`ลบแล้ว ${number(result.deleted)} ข้อความ`);
});

$('login-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('login-button').disabled = true;
  try { await post('/auth/login', { password: $('password').value }); $('password').value = ''; await refresh(); }
  catch (error) { notice(error.message); $('password').select(); }
  finally { $('login-button').disabled = false; }
});
$('logout').addEventListener('click', async () => {
  try { await request('/auth/logout', { method: 'POST' }); await loadStatus(); notice(''); }
  catch (error) { notice(error.message); }
});
$('refresh').addEventListener('click', refresh);
$('groups-more').addEventListener('click', () => loadGroups(groupsNext));
$('messages-more').addEventListener('click', () => loadMessages(current.next));
$('open-delete').addEventListener('click', () => openDelete(current.group, current.range));
$('filter').addEventListener('submit', (event) => {
  event.preventDefault();
  const from = $('filter-from').value; const to = $('filter-to').value;
  if (from && to && from > to) { notice('วันที่เริ่มต้องไม่อยู่หลังวันที่สิ้นสุด'); return; }
  notice(''); current.range = { from, to }; loadMessages();
});
$('filter-clear').addEventListener('click', () => { $('filter').reset(); current.range = {}; loadMessages(); });
addEventListener('hashchange', () => {
  if (!authenticated) return;
  notice(''); scrollTo(0, 0); showPage();
  if (current) $('group-name').focus();
});
refresh();
setInterval(() => { if (!document.hidden && authenticated && !$('groups-view').hidden && !deletion?.busy) loadStatus().catch(() => {}); }, 60_000);
