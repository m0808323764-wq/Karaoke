// SPDX-License-Identifier: GPL-3.0-or-later
// Inspired by https://github.com/Tonwalter888/WaterMusic
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const rooms = new Map();
const page = path.join(__dirname, 'public', 'index.html');
const uid = n => crypto.randomBytes(n).toString('hex');
const clean = (s, n) => String(s || '').trim().slice(0, n);

function videoId(text) {
  try {
    const u = new URL(String(text).match(/https?:\/\/\S+/)[0]);
    const h = u.hostname.replace(/^(www|m|music)\./, '');
    let id;
    if (h === 'youtu.be') id = u.pathname.slice(1);
    else if (h === 'youtube.com') id = u.searchParams.get('v') || (u.pathname.match(/^\/(shorts|live|embed)\/([^/]+)/) || [])[2];
    return /^[\w-]{11}$/.test(id) ? id : null;
  } catch { return null; }
}

function view(r, c) {
  const item = s => s && { id: s.id, v: s.v, title: s.title, by: s.by, mine: s.pid === c.pid };
  return { code: r.code, admin: c.key === r.key, locked: r.locked, limit: r.limit, paused: r.paused,
    vol: r.vol, restart: r.restart, current: item(r.current), queue: r.queue.map(item) };
}
function push(r) {
  r.seen = Date.now();
  for (const c of r.clients) c.res.write(`data: ${JSON.stringify(view(r, c))}\n\n`);
}
const next = r => { r.current = r.queue.shift() || null; r.paused = false; };

async function add(r, b, admin) {
  if (r.locked && !admin) throw 'ห้องปิดรับเพลงชั่วคราว';
  const v = videoId(b.url);
  if (!v) throw 'ลิงก์ YouTube ไม่ถูกต้อง';
  const pid = clean(b.pid, 40);
  const full = () => {
    if (r.queue.length >= 100) throw 'คิวเต็มแล้ว';
    if (!admin && r.limit && r.queue.filter(s => s.pid === pid).length >= r.limit) throw `รอคิวได้คนละ ${r.limit} เพลง`;
  };
  full();
  // oEmbed: public, no API key
  const res = await fetch('https://www.youtube.com/oembed?format=json&url=' + encodeURIComponent('https://www.youtube.com/watch?v=' + v), { signal: AbortSignal.timeout(8000) }).catch(() => null);
  if (!res) throw 'ติดต่อ YouTube ไม่ได้ ลองใหม่';
  if (!res.ok) throw 'คลิปนี้เป็นส่วนตัว ถูกลบ หรือไม่ให้ฝังเล่น';
  const title = clean((await res.json()).title, 150);
  full();
  r.queue.push({ id: uid(6), v, title, by: clean(b.name, 24) || 'เพื่อน', pid });
  if (!r.current) next(r);
}

async function act(b) {
  if (b.action === 'create') {
    if (rooms.size >= 200) throw 'เซิร์ฟเวอร์เต็ม';
    const r = { code: uid(3).toUpperCase(), key: uid(16), queue: [], current: null, clients: new Set(),
      locked: false, limit: 3, paused: false, vol: 80, restart: 0, seen: Date.now() };
    rooms.set(r.code, r);
    return { code: r.code, key: r.key };
  }
  const r = rooms.get(b.code);
  if (!r) throw 'ไม่พบห้องนี้';
  const admin = b.key === r.key;
  if (b.action === 'add') await add(r, b, admin);
  else if (b.action === 'remove') {
    r.queue = r.queue.filter(s => !(s.id === b.id && (admin || s.pid === b.pid)));
  } else {
    if (!admin) throw 'เฉพาะผู้ดูแลห้อง';
    const i = r.queue.findIndex(s => s.id === b.id);
    if (b.action === 'next') { if (r.current && r.current.id === b.id) next(r); }
    else if (b.action === 'up') { if (i > 0) [r.queue[i - 1], r.queue[i]] = [r.queue[i], r.queue[i - 1]]; }
    else if (b.action === 'pause') r.paused = !r.paused;
    else if (b.action === 'restart') r.restart++;
    else if (b.action === 'vol') r.vol = Math.max(0, Math.min(100, r.vol + (b.d > 0 ? 10 : -10)));
    else if (b.action === 'lock') r.locked = !r.locked;
    else if (b.action === 'limit') r.limit = (r.limit + 1) % 6;
    else if (b.action === 'clear') r.queue = [];
    else if (b.action === 'close') {
      rooms.delete(r.code);
      for (const c of r.clients) c.res.end('event: closed\ndata: 1\n\n');
      return {};
    }
  }
  push(r);
  return {};
}

http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const json = (status, o) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
  if (u.pathname === '/healthz') return json(200, { ok: true });
  if (u.pathname === '/events') {
    const r = rooms.get(u.searchParams.get('code'));
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no' });
    if (!r) return res.end('event: closed\ndata: 1\n\n');
    const c = { res, pid: u.searchParams.get('pid'), key: u.searchParams.get('key') };
    r.clients.add(c);
    req.on('close', () => r.clients.delete(c));
    return push(r);
  }
  if (req.method === 'POST' && u.pathname === '/api') {
    let body = '';
    req.on('data', d => { body += d; if (body.length > 4000) req.destroy(); });
    req.on('end', async () => {
      try { json(200, await act(JSON.parse(body))); }
      catch (e) { json(400, { error: typeof e === 'string' ? e : 'คำขอผิดพลาด' }); }
    });
    return;
  }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  fs.createReadStream(page).pipe(res);
}).listen(process.env.PORT || 3000, () => console.log('http://localhost:' + (process.env.PORT || 3000)));

setInterval(() => {
  for (const r of rooms.values()) {
    for (const c of r.clients) c.res.write(': ping\n\n');
    if (!r.clients.size && Date.now() - r.seen > 6 * 3600e3) rooms.delete(r.code);
  }
}, 20000);
