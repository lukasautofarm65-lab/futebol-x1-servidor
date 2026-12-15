// v2.50 ranking global (players/clubs/goals) + clubes.
// Sobe o server.js real em porta livre com RANKED_DATA_FILE
// temporario (nunca o ranked-data.json real). Seed no formato
// antigo (sem clubs/clubId) p/ provar a migracao, e uma segunda
// instancia com clubes inconsistentes p/ provar a normalizacao.
// Uso: node test-ranking-v250.js
'use strict';
const { spawn } = require('child_process');
const http = require('http');
const net = require('net');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

let passed = 0, failed = 0;
function check(name, cond, extra) {
  if (cond) { passed++; console.log('  PASS ' + name + (extra ? ' — ' + extra : '')); }
  else { failed++; console.log('  FAIL ' + name + (extra ? ' — ' + extra : '')); }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
const sha256 = s => crypto.createHash('sha256').update(String(s)).digest('hex');
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'x1-ranking-v250-'));

function freePort() {
  return new Promise(resolve => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
  });
}
function httpGet(port, p) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: p }, res => {
      let body = '';
      res.on('data', c => body += c);
      res.on('end', () => resolve({ status: res.statusCode, body }));
    }).on('error', reject);
  });
}

// ---------- cliente WebSocket minimo (padrao test-ranked-v202) ----------
class Client {
  constructor(port, name) { this.port = port; this.name = name; this.msgs = []; this.waiters = []; }
  connect() {
    return new Promise((resolve, reject) => {
      const key = crypto.randomBytes(16).toString('base64');
      const sock = net.connect(this.port, '127.0.0.1', () => {
        sock.write('GET / HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\n' +
          'Connection: Upgrade\r\nSec-WebSocket-Key: ' + key +
          '\r\nSec-WebSocket-Version: 13\r\n\r\n');
      });
      this.sock = sock;
      let buf = Buffer.alloc(0), upgraded = false;
      sock.on('data', chunk => {
        buf = Buffer.concat([buf, chunk]);
        if (!upgraded) {
          const idx = buf.indexOf('\r\n\r\n');
          if (idx < 0) return;
          upgraded = true; buf = buf.subarray(idx + 4); resolve();
        }
        for (;;) {
          if (buf.length < 2) return;
          let len = buf[1] & 0x7f, off = 2;
          if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
          else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); off = 10; }
          if (buf.length < off + len) return;
          const payload = buf.subarray(off, off + len).toString('utf8');
          buf = buf.subarray(off + len);
          let m; try { m = JSON.parse(payload); } catch (e) { continue; }
          this.msgs.push(m);
          this.waiters = this.waiters.filter(w => !w(m));
        }
      });
      sock.on('error', reject);
    });
  }
  send(obj) {
    const payload = Buffer.from(JSON.stringify(obj));
    const mask = crypto.randomBytes(4);
    let head;
    if (payload.length < 126) { head = Buffer.alloc(2); head[1] = 0x80 | payload.length; }
    else { head = Buffer.alloc(4); head[1] = 0x80 | 126; head.writeUInt16BE(payload.length, 2); }
    head[0] = 0x81;
    const masked = Buffer.from(payload);
    for (let i = 0; i < masked.length; i++) masked[i] ^= mask[i & 3];
    this.sock.write(Buffer.concat([head, mask, masked]));
  }
  waitFor(pred, timeout = 6000) {
    const found = this.msgs.find(pred);
    if (found) return Promise.resolve(found);
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(this.name + ': timeout')), timeout);
      this.waiters.push(m => { if (pred(m)) { clearTimeout(t); resolve(m); return true; } return false; });
    });
  }
  async request(obj, pred) {
    this.msgs = [];
    this.send(obj);
    return this.waitFor(pred);
  }
  close() { try { this.sock.destroy(); } catch (e) {} }
}

// ---------- seed (formato antigo: sem clubs, sem clubId) ----------
function makePlayer(o) {
  const now = Date.now();
  // historico coerente com stats (integridade do boot nao reclama)
  const st = o.stats || {};
  const history = [];
  for (let i = 0; i < (st.w || 0); i++)
    history.push({ matchId: 'seed-' + o.id + '-' + i, oppId: 'p_seed',
      oppName: 'Seed', oppRankName: 'Bronze',
      score: [1 + (i === 0 ? (st.gf || 0) - (st.w || 0) : 0), 0],
      result: 'win', at: now - 86400000, before: 0, delta: 0,
      after: o.points, reason: 'time' });
  return {
    id: o.id, name: o.name, points: o.points,
    pointsReachedAt: now - 86400000, createdAt: now - 86400000,
    tokenHash: sha256(o.token), tokenIssuedAt: now,
    recoveryHash: sha256('recovery-' + o.id),
    googleSub: null, emailVerified: false, email: null,
    stats: Object.assign({ w: 0, d: 0, l: 0, gf: 0, ga: 0, streak: 0,
      bestStreak: 0, peakPoints: o.points }, o.stats || {}),
    achievements: {}, history,
    evolution: [{ at: now - 86400000, points: o.points }],
    skinsOwned: ['arena_azul', o.skin || 'arena_azul'],
    equippedSkin: o.skin || 'arena_azul',
    ...(o.clubId !== undefined ? { clubId: o.clubId } : {}),
  };
}
function writeDb(file, players, extra) {
  const db = Object.assign({ players: {}, matches: {}, audit: [],
    reports: [], flags: [], pendingNotices: {} }, extra || {});
  for (const p of players) {
    db.players[p.id] = p;
    if (p.points) db.audit.push({ playerId: p.id, matchId: 'seed-' + p.id,
      before: 0, after: p.points, delta: p.points, reason: 'time',
      at: p.createdAt, origin: 'match' });
  }
  fs.writeFileSync(file, JSON.stringify(db));
}
async function startServer(port, dataFile) {
  const srv = spawn('node', ['server.js'], {
    cwd: __dirname,
    env: { ...process.env, PORT: String(port), RANKED_DATA_FILE: dataFile,
      GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '', PUBLIC_ORIGIN: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  srv.stderr.on('data', d => process.stdout.write('[srv!] ' + d));
  for (let i = 0; i < 50; i++) {
    try {
      const h = await httpGet(port, '/health');
      if (h.status === 200) return srv;
    } catch (e) { /* subindo */ }
    await sleep(150);
  }
  throw new Error('servidor nao subiu na porta ' + port);
}
async function auth(port, id, token, name) {
  const c = new Client(port, name);
  await c.connect();
  const ok = await c.request(
    { t: 'rank_auth', name, playerId: id, token, clientVersion: 250 },
    m => m.t === 'rank_auth_ok' || m.t === 'rank_error');
  if (ok.t !== 'rank_auth_ok') throw new Error('auth falhou p/ ' + name);
  c.auth = ok;
  return c;
}
const ranking = (c, category, offset, limit) => c.request(
  { t: 'ranking_v250', category, offset, limit },
  m => m.t === 'ranking_v250' || m.t === 'rank_error');
const clubReq = (c, obj) => c.request(obj, m => m.t === 'club_result');

// ---------- v2.66 amigos: 2 clientes reais ----------
(async () => {
  const port = await freePort();
  const dataFile = path.join(tmpDir, 'amigos.json');
  writeDb(dataFile, [
    makePlayer({ id: 'p_ana', name: 'Ana', points: 500, token: 'tok-ana' }),
    makePlayer({ id: 'p_beto', name: 'Beto', points: 150, token: 'tok-beto' }),
    makePlayer({ id: 'p_cris', name: 'Cris', points: 0, token: 'tok-cris' }),
  ]);
  const srv = await startServer(port, dataFile);
  try {
    const ana = await auth(port, 'p_ana', 'tok-ana', 'Ana');
    const beto = await auth(port, 'p_beto', 'tok-beto', 'Beto');
    // pedido por nome: Ana -> Beto
    beto.msgs = [];
    let r = await ana.request({ t: 'rank_friend_add', code: 'Beto' },
      m => m.t === 'rank_friends' || m.t === 'rank_error');
    check('pedido enviado nao vira amigo direto', r.friends.length === 0);
    const pushed = await beto.waitFor(m => m.t === 'rank_friends' &&
      m.requests.length === 1);
    check('badge: Beto recebe pedido push', pushed.requests[0].name === 'Ana');
    check('pedido traz skin/clube/patente/online',
      'skin' in pushed.requests[0] && pushed.requests[0].clubName === null &&
      pushed.requests[0].rankName === 'Ouro' && pushed.requests[0].online === true);
    const notice = await beto.waitFor(m => m.t === 'friend_notice');
    check('aviso de pedido', notice.kind === 'request' && notice.fromName === 'Ana');
    // duplicado
    r = await ana.request({ t: 'rank_friend_add', code: 'Beto' },
      m => m.t === 'rank_error');
    check('pedido duplicado barrado', r.code === 'pending');
    // aceitar -> mutuo
    ana.msgs = [];
    r = await beto.request({ t: 'rank_friend_accept', id: 'p_ana' },
      m => m.t === 'rank_friends');
    check('aceitar: Beto tem Ana', r.friends.length === 1 && r.requests.length === 0);
    const anaPush = await ana.waitFor(m => m.t === 'rank_friends' &&
      m.friends.length === 1);
    check('aceitar mutuo: Ana tem Beto online',
      anaPush.friends[0].name === 'Beto' && anaPush.friends[0].online === true);
    // rejeitar: Cris -> Ana, Ana rejeita
    const cris = await auth(port, 'p_cris', 'tok-cris', 'Cris');
    await cris.request({ t: 'rank_friend_add', code: 'p_ana' },
      m => m.t === 'rank_friends');
    r = await ana.request({ t: 'rank_friends' }, m => m.t === 'rank_friends');
    check('pedido do Cris chegou', r.requests.length === 1);
    r = await ana.request({ t: 'rank_friend_reject', id: 'p_cris' },
      m => m.t === 'rank_friends' && m.requests.length === 0);
    check('rejeitar limpa pedido', r.requests.length === 0 && r.friends.length === 1);
    // sugerido apos partida: Ana x Cris sala privada
    await ana.request({ t: 'create_room', visibility: 'private', name: 'Ana' },
      m => m.t === 'room');
    const roomMsg = ana.msgs.find(m => m.t === 'room');
    await cris.request({ t: 'join_code', code: roomMsg.room.code, name: 'Cris' },
      m => m.t === 'room');
    ana.msgs = []; cris.msgs = [];
    ana.send({ t: 'start_match' });
    await ana.waitFor(m => m.t === 'matched');
    await cris.waitFor(m => m.t === 'matched');
    r = await ana.request({ t: 'rank_friends' }, m => m.t === 'rank_friends');
    check('sugerido: Cris apos partida',
      r.suggested.length === 1 && r.suggested[0].name === 'Cris');
    // invite: Beto convida Ana (amiga online) -> sala privada nova
    ana.send({ t: 'leave_room' }); cris.send({ t: 'leave_room' });
    await sleep(300);
    ana.msgs = [];
    r = await beto.request({ t: 'friend_invite', id: 'p_ana' },
      m => m.t === 'friend_invite_sent' || m.t === 'rank_error');
    check('invite enviado com codigo', r.t === 'friend_invite_sent' && !!r.code);
    const inv = await ana.waitFor(m => m.t === 'friend_invite');
    check('Ana recebe convite', inv.fromName === 'Beto' && inv.code === r.code);
    await ana.request({ t: 'join_code', code: inv.code, name: 'Ana' },
      m => m.t === 'room');
    check('Ana entra na sala do convite', true);
    ana.send({ t: 'leave_room' }); beto.send({ t: 'leave_room' });
    await sleep(300);
    // offline real: Beto sai, Ana ve offline
    ana.msgs = [];
    beto.close();
    const off = await ana.waitFor(m => m.t === 'rank_friends' &&
      m.friends.length === 1 && m.friends[0].online === false);
    check('offline real empurrado p/ amiga', !!off);
    // remover mutuo
    const beto2 = await auth(port, 'p_beto', 'tok-beto', 'Beto');
    beto2.msgs = [];
    r = await ana.request({ t: 'rank_friend_remove', id: 'p_beto' },
      m => m.t === 'rank_friends' && m.friends.length === 0);
    check('remover: Ana sem amigos', r.friends.length === 0);
    const betoPush = await beto2.waitFor(m => m.t === 'rank_friends' &&
      m.friends.length === 0);
    check('remover mutuo: Beto sem amigos', !!betoPush);
    ana.close(); cris.close(); beto2.close();
  } finally { srv.kill(); }
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
