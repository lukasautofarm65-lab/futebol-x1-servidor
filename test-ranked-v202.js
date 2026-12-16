// Teste do sistema ranqueado X1 ARENA v2.02 + login Google.
// Sobe o server.js real em porta livre com RANKED_DATA_FILE
// temporario; Google e testado com JWKS/token mock locais
// (chave RSA de teste) — login real com Gmail NAO e testado aqui,
// pois exige a credencial do Lucas no Google Cloud.
// Uso: node test-ranked-v202.js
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
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'x1-ranked-v202-'));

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
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    }).on('error', reject);
  });
}

// ---------- cliente WebSocket minimo (padrao do test-rooms.js) ----------
class Client {
  constructor(port, name) { this.port = port; this.name = name; this.msgs = []; this.waiters = []; this.seq = 0; }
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
    // v2.04: fila ranqueada exige clientVersion>=211 no auth;
    // o cliente deste teste se declara atual (o bloqueio de
    // versao antiga e coberto pelo test-v204.js)
    if (obj.t === 'rank_auth' && obj.clientVersion === undefined)
      obj = { ...obj, clientVersion: 212 };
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
  clear() { this.msgs = []; }
  states() { return this.msgs.filter(m => m.t === 'state'); }
  close() { try { this.sock.destroy(); } catch (e) {} }
}
function drive(client, x, y) {
  const iv = setInterval(() =>
    client.send({ t: 'input', seq: ++client.seq, x, y, kick: false, pass: false }), 33);
  return () => clearInterval(iv);
}

// ---------- seed de contas (token conhecido, auditoria coerente) ----------
function makePlayer(o) {
  const now = Date.now();
  const p = {
    id: o.id, name: o.name, points: o.points,
    pointsReachedAt: o.pointsReachedAt || now - 86400000,
    createdAt: now - 86400000,
    tokenHash: sha256(o.token), tokenIssuedAt: o.tokenIssuedAt || now,
    recoveryHash: sha256('recovery-' + o.id),
    googleSub: null, emailVerified: false, email: null,
    stats: Object.assign({ w: 0, d: 0, l: 0, gf: 0, ga: 0, streak: 0,
      bestStreak: 0, peakPoints: o.points }, o.stats || {}),
    achievements: o.achievements || {},
    history: o.history || [],
    evolution: [{ at: now - 86400000, points: o.points }],
  };
  return p;
}
function seedAuditFor(p) {
  if (!p.points) return [];
  return [{ playerId: p.id, matchId: 'seed-' + p.id, before: 0,
    after: p.points, delta: p.points, reason: 'time',
    at: p.createdAt, origin: 'match' }];
}
function writeDb(file, players, extra) {
  const db = Object.assign({ players: {}, matches: {}, audit: [],
    reports: [], flags: [], pendingNotices: {} }, extra || {});
  for (const p of players) {
    db.players[p.id] = p;
    if (!extra || !extra.audit) db.audit.push(...seedAuditFor(p));
  }
  fs.writeFileSync(file, JSON.stringify(db));
  return db;
}
async function startServer(port, dataFile, env) {
  const srv = spawn('node', ['server.js'], {
    cwd: __dirname,
    env: { ...process.env, PORT: String(port), RANKED_DATA_FILE: dataFile,
      MATCH_SECONDS: '8', RECONNECT_GRACE_MS: '1200', SWEEP_MS: '500',
      GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '', PUBLIC_ORIGIN: '',
      ...(env || {}) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  srv.stdout.on('data', d => process.stdout.write('[srv] ' + d));
  srv.stderr.on('data', d => process.stderr.write('[srv!] ' + d));
  for (let i = 0; i < 50; i++) {
    try {
      const h = await httpGet(port, '/health');
      if (h.status === 200) return srv;
    } catch (e) { /* subindo */ }
    await sleep(150);
  }
  throw new Error('servidor nao subiu na porta ' + port);
}
async function health(port) {
  return JSON.parse((await httpGet(port, '/health')).body);
}
async function authSeeded(port, id, token, name) {
  const c = new Client(port, name);
  await c.connect();
  c.send({ t: 'rank_auth', name, playerId: id, token });
  const ok = await c.waitFor(m => m.t === 'rank_auth_ok' || m.t === 'rank_error');
  if (ok.t !== 'rank_auth_ok') throw new Error('auth falhou p/ ' + name + ': ' + JSON.stringify(ok));
  c.auth = ok;
  return c;
}
async function queuePair(a, b) {
  a.clear(); b.clear();
  a.send({ t: 'rank_queue', action: 'join' });
  await sleep(150);
  b.send({ t: 'rank_queue', action: 'join' });
  const ma = await a.waitFor(m => m.t === 'matched');
  const mb = await b.waitFor(m => m.t === 'matched');
  a.seq = 0; b.seq = 0;
  return [ma, mb];
}

async function unitTests() {
  console.log('UNITARIO: patentes, faixa da fila, nome, empate, idempotencia, anti-farm');
  const now = Date.now();
  const drawA = makePlayer({ id: 'p_drawa', name: 'DrawA', points: 100, token: 't-drawa' });
  const drawB = makePlayer({ id: 'p_drawb', name: 'DrawB', points: 100, token: 't-drawb' });
  // farm: R venceu S 5x na ultima hora + 1 pending
  const farmHistR = [], farmHistS = [], farmAudit = [], farmMatches = {};
  let pts = 0;
  for (let i = 1; i <= 5; i++) {
    const at = now - (60 - i * 10) * 60000;
    farmHistR.push({ matchId: 'm_farm' + i, oppId: 'p_farms', oppName: 'FarmS',
      oppRankName: 'Bronze', score: [1, 0], result: 'win', at,
      before: pts, delta: 30, after: pts + 30, reason: 'time' });
    farmHistS.push({ matchId: 'm_farm' + i, oppId: 'p_farmr', oppName: 'FarmR',
      oppRankName: 'Bronze', score: [0, 1], result: 'loss', at,
      before: 0, delta: 0, after: 0, reason: 'time' });
    farmAudit.push({ playerId: 'p_farmr', matchId: 'm_farm' + i, before: pts,
      after: pts + 30, delta: 30, reason: 'time', at, origin: 'match' });
    farmMatches['m_farm' + i] = { matchId: 'm_farm' + i, status: 'applied',
      ids: ['p_farmr', 'p_farms'], score: [1, 0], reason: 'time', at,
      goalEvents: [], ranksAtStart: ['Bronze', 'Bronze'],
      namesAtStart: ['FarmR', 'FarmS'], abandonSide: null };
    pts += 30;
  }
  const farmR = makePlayer({ id: 'p_farmr', name: 'FarmR', points: 150, token: 't-farmr',
    stats: { w: 5, gf: 5, streak: 5, bestStreak: 5, peakPoints: 150 }, history: farmHistR });
  const farmS = makePlayer({ id: 'p_farms', name: 'FarmS', points: 0, token: 't-farms',
    stats: { l: 5, ga: 5, streak: -5 }, history: farmHistS });
  const file = path.join(tmpDir, 'unit.json');
  const audit = [...seedAuditFor(drawA), ...seedAuditFor(drawB), ...farmAudit];
  writeDb(file, [drawA, drawB, farmR, farmS], {
    audit,
    matches: { ...farmMatches,
      m_draw: { matchId: 'm_draw', status: 'pending', ids: ['p_drawa', 'p_drawb'],
        score: [2, 2], reason: 'time', at: now, goalEvents: [],
        ranksAtStart: ['Bronze', 'Bronze'], namesAtStart: ['DrawA', 'DrawB'],
        abandonSide: null },
      m_farm6: { matchId: 'm_farm6', status: 'pending', ids: ['p_farmr', 'p_farms'],
        score: [1, 0], reason: 'time', at: now, goalEvents: [],
        ranksAtStart: ['Prata', 'Bronze'], namesAtStart: ['FarmR', 'FarmS'],
        abandonSide: null } },
  });
  process.env.RANKED_DATA_FILE = file;
  const srv = require('./server.js'); // nao escuta (require.main !== module)
  const bounds = [[0, 'Bronze'], [119, 'Bronze'], [120, 'Prata'], [419, 'Prata'],
    [420, 'Ouro'], [1019, 'Ouro'], [1020, 'Diamante'], [2019, 'Diamante'],
    [2020, 'Mestre'], [5000, 'Mestre']];
  check('limites das 5 patentes', bounds.every(([p, n]) => srv.rankNameFor(p) === n),
    bounds.map(([p, n]) => p + '=' + n).join(' '));
  check('faixa da fila expande 120->210->1200 (teto)',
    srv.queueRangeForWait(0) === 120 && srv.queueRangeForWait(9) === 120 &&
    srv.queueRangeForWait(10) === 210 && srv.queueRangeForWait(10000) === 1200);
  check('nome validado 2-24 sem <>/controle',
    srv.validateRankName('Ab') === 'Ab' && !srv.validateRankName('A') &&
    !srv.validateRankName('x'.repeat(25)) && !srv.validateRankName('<b>oi</b>') &&
    !srv.validateRankName('oi\u0001'));
  const db = srv.rankedDb();
  check('empate pending aplicado no boot: 0 delta, stats d=1',
    db.players.p_drawa.points === 100 && db.players.p_drawa.stats.d === 1 &&
    db.players.p_drawb.stats.d === 1 &&
    db.players.p_drawa.history[0].result === 'draw' &&
    db.players.p_drawa.history[0].delta === 0);
  check('aviso offline guardado p/ proximo login',
    (db.pendingNotices.p_drawa || []).length === 1 &&
    db.pendingNotices.p_drawa[0].result === 'draw');
  const beforePts = db.players.p_farmr.points;
  check('reprocessar mesmo matchId = no-op (idempotente)',
    srv.applyRankedMatch('m_draw') === false &&
    srv.applyRankedMatch('m_farm6') === false &&
    db.players.p_farmr.points === beforePts && beforePts === 180);
  check('anti-farm: 6 partidas do par em 1h gera flag sem punicao',
    db.flags.some(f => f.type === 'farm_suspect' &&
      f.evidence.matchesLastHour >= 6) && db.players.p_farmr.points === 180);
  check('integridade ok (pontos=auditoria, stats=historico)',
    srv.verifyIntegrity().ok === true,
    JSON.stringify(srv.verifyIntegrity().issues));
}

async function mainTests() {
  console.log('INTEGRACAO: servidor real, contas, fila, abandono, barreira, ranking');
  const now = Date.now();
  const umaHist = [], umaAudit = [];
  let upts = 0;
  [80, 50, 50, 50, 50, 50, 50, 50, 50].forEach((delta, i) => {
    const at = now - (9 - i) * 86400000;
    umaHist.push({ matchId: 'm_uma' + i, oppId: 'p_vic', oppName: 'Vic',
      oppRankName: 'Ouro', score: [1, 0], result: 'win', at,
      before: upts, delta, after: upts + delta, reason: 'time' });
    umaAudit.push({ playerId: 'p_uma', matchId: 'm_uma' + i, before: upts,
      after: upts + delta, delta, reason: 'time', at, origin: 'match' });
    upts += delta;
  });
  const tieHist = (wins, losses) => {
    const h = [];
    for (let i = 0; i < wins; i++) h.push({ matchId: 'm_tie' + i + Math.random(),
      oppId: 'p_bob', oppName: 'Bob', oppRankName: 'Bronze', score: [2, 0],
      result: 'win', at: now - 86400000, before: 0, delta: 0, after: 300, reason: 'time' });
    for (let i = 0; i < losses; i++) h.push({ matchId: 'm_tiel' + i + Math.random(),
      oppId: 'p_bob', oppName: 'Bob', oppRankName: 'Bronze', score: [0, 2],
      result: 'loss', at: now - 86400000, before: 300, delta: 0, after: 300, reason: 'time' });
    return h;
  };
  const players = [
    makePlayer({ id: 'p_alice', name: 'Alice', points: 100, token: 'token-alice' }),
    makePlayer({ id: 'p_bob', name: 'Bob', points: 0, token: 'token-bob' }),
    makePlayer({ id: 'p_carol', name: 'Carol', points: 130, token: 'token-carol' }),
    makePlayer({ id: 'p_dave', name: 'Dave', points: 130, token: 'token-dave' }),
    makePlayer({ id: 'p_gina', name: 'Gina', points: 0, token: 'token-gina' }),
    makePlayer({ id: 'p_hank', name: 'Hank', points: 1000, token: 'token-hank' }),
    makePlayer({ id: 'p_ivan', name: 'Ivan', points: 1050, token: 'token-ivan' }),
    makePlayer({ id: 'p_judy', name: 'Judy', points: 200, token: 'token-judy' }),
    makePlayer({ id: 'p_kyle', name: 'Kyle', points: 200, token: 'token-kyle' }),
    makePlayer({ id: 'p_leo', name: 'Leo', points: 200, token: 'token-leo' }),
    makePlayer({ id: 'p_mia', name: 'Mia', points: 200, token: 'token-mia' }),
    makePlayer({ id: 'p_uma', name: 'Uma', points: 480, token: 'token-uma',
      stats: { w: 9, gf: 9, streak: 2, bestStreak: 2, peakPoints: 480 },
      history: umaHist,
      achievements: { first_win: now - 9 * 86400000, rank_prata: now - 86400000,
        rank_ouro: now - 86400000 } }),
    makePlayer({ id: 'p_vic', name: 'Vic', points: 480, token: 'token-vic' }),
    makePlayer({ id: 'p_tiea', name: 'TieAlpha', points: 300, token: 'token-tiea',
      stats: { w: 2, gf: 4, peakPoints: 300 }, history: tieHist(2, 0),
      pointsReachedAt: now - 300000 }),
    makePlayer({ id: 'p_tieb', name: 'TieBravo', points: 300, token: 'token-tieb',
      stats: { w: 1, l: 1, gf: 2, ga: 2, peakPoints: 300 }, history: tieHist(1, 1),
      pointsReachedAt: now - 200000 }),
    makePlayer({ id: 'p_tiec', name: 'TieCharlie', points: 300, token: 'token-tiec',
      stats: { w: 1, gf: 2, peakPoints: 300 }, history: tieHist(1, 0),
      pointsReachedAt: now - 100000 }),
    makePlayer({ id: 'p_expired', name: 'ExpiredUser', points: 50,
      token: 'token-expired', tokenIssuedAt: now - 181 * 86400000 }),
  ];
  const dataFile = path.join(tmpDir, 'main.json');
  const audit = [];
  for (const p of players) audit.push(...(p.id === 'p_uma' ? umaAudit : seedAuditFor(p)));
  writeDb(dataFile, players, { audit });
  const port = await freePort();
  let srv = await startServer(port, dataFile);
  try {
    const h0 = await health(port);
    check('health com ranked{players,queue,integrityOk,googleEnabled:false}',
      h0.ranked && h0.ranked.players === players.length && h0.ranked.queue === 0 &&
      h0.ranked.integrityOk === true && h0.ranked.googleEnabled === false,
      JSON.stringify(h0.ranked));

    // --- conta: criar, token, recovery, nome ---
    const zoe = new Client(port, 'Zoe'); await zoe.connect();
    zoe.send({ t: 'rank_auth', name: 'A' });
    const badName = await zoe.waitFor(m => m.t === 'rank_error');
    check('nome invalido recusado', badName.code === 'invalid_name');
    zoe.clear();
    zoe.send({ t: 'rank_auth', name: 'Zoe' });
    const zoeOk = await zoe.waitFor(m => m.t === 'rank_auth_ok');
    check('conta nova: Bronze 0, token+recovery devolvidos 1x, googleEnabled:false',
      zoeOk.profile.points === 0 && zoeOk.profile.rankName === 'Bronze' &&
      !!zoeOk.token && !!zoeOk.recoveryCode && zoeOk.googleEnabled === false);
    zoe.clear();
    zoe.send({ t: 'rank_name', name: 'ZoePrime' });
    const renamed = await zoe.waitFor(m => m.t === 'rank_profile');
    check('rank_name troca o nome', renamed.profile.name === 'ZoePrime');
    zoe.clear();
    zoe.send({ t: 'rank_name', name: '<script>' });
    const badRename = await zoe.waitFor(m => m.t === 'rank_error');
    check('rank_name invalido recusado', badRename.code === 'invalid_name');
    const zoe2 = new Client(port, 'Zoe2'); await zoe2.connect();
    zoe2.send({ t: 'rank_auth', name: 'ZoePrime', playerId: zoeOk.playerId, token: zoeOk.token });
    const zoeLogin = await zoe2.waitFor(m => m.t === 'rank_auth_ok');
    check('login por token: mesma conta, sem devolver token de novo',
      zoeLogin.playerId === zoeOk.playerId && !zoeLogin.token && !zoeLogin.recoveryCode);
    const zoe3 = new Client(port, 'Zoe3'); await zoe3.connect();
    zoe3.send({ t: 'rank_auth', name: 'ZoePrime', playerId: zoeOk.playerId,
      recoveryCode: zoeOk.recoveryCode });
    const zoeRec = await zoe3.waitFor(m => m.t === 'rank_auth_ok');
    check('recovery valido rotaciona token+codigo',
      zoeRec.playerId === zoeOk.playerId && zoeRec.token !== zoeOk.token &&
      zoeRec.recoveryCode !== zoeOk.recoveryCode);
    const zoeOld = new Client(port, 'ZoeOld'); await zoeOld.connect();
    zoeOld.send({ t: 'rank_auth', name: 'ZoeOld', playerId: zoeOk.playerId, token: zoeOk.token });
    const zoeOldOk = await zoeOld.waitFor(m => m.t === 'rank_auth_ok');
    check('token antigo (rotacionado) nao entra na conta',
      zoeOldOk.playerId !== zoeOk.playerId);
    zoe.clear();
    zoe.send({ t: 'rank_google', idToken: 'x.y.z' });
    const noGoogle = await zoe.waitFor(m => m.t === 'rank_error');
    check('sem GOOGLE_CLIENT_ID: rank_google = google_not_configured',
      noGoogle.code === 'google_not_configured');
    zoe.clear();
    zoe.send({ t: 'rank_google_link_start' });
    const noGoogle2 = await zoe.waitFor(m => m.t === 'rank_error');
    check('sem GOOGLE_CLIENT_ID: link_start = google_not_configured',
      noGoogle2.code === 'google_not_configured');
    const startPage = await httpGet(port, '/auth/google/start');
    check('GET /auth/google/start sem config: pagina clara',
      startPage.status === 503 && startPage.body.includes('não foi configurado'));

    // --- sessao expirada (180 dias) ---
    const hBefore = await health(port);
    const exp = new Client(port, 'Expired'); await exp.connect();
    exp.send({ t: 'rank_auth', name: 'ExpiredUser', playerId: 'p_expired', token: 'token-expired' });
    const expErr = await exp.waitFor(m => m.t === 'rank_error');
    const hAfter = await health(port);
    check('token expirado = session_expired, sem criar conta',
      expErr.code === 'session_expired' &&
      hAfter.ranked.players === hBefore.ranked.players);

    // --- fila: proximidade, fila dupla, cancelamento ---
    const gina = await authSeeded(port, 'p_gina', 'token-gina', 'Gina');
    const hank = await authSeeded(port, 'p_hank', 'token-hank', 'Hank');
    const ivan = await authSeeded(port, 'p_ivan', 'token-ivan', 'Ivan');
    gina.clear();
    gina.send({ t: 'rank_queue', action: 'join' });
    const searching = await gina.waitFor(m => m.t === 'rank_queue_state');
    check('fila: searching com waitSec/range',
      searching.state === 'searching' && searching.range === 120);
    gina.clear();
    gina.send({ t: 'rank_queue', action: 'join' });
    const dupQueue = await gina.waitFor(m => m.t === 'rank_error');
    check('fila dupla recusada', dupQueue.code === 'already_in_queue');
    hank.clear();
    hank.send({ t: 'rank_queue', action: 'join' });
    await sleep(2200);
    check('proximidade: 0 x 1000 nao pareia na faixa inicial',
      !gina.msgs.some(m => m.t === 'matched') && !hank.msgs.some(m => m.t === 'matched'));
    ivan.clear(); hank.clear();
    ivan.send({ t: 'rank_queue', action: 'join' });
    const [mHank, mIvan] = await Promise.all([
      hank.waitFor(m => m.t === 'matched'), ivan.waitFor(m => m.t === 'matched')]);
    check('proximidade: 1000 pareia com 1050 (mais perto)',
      mHank.ranked === true && mIvan.ranked === true &&
      mHank.matchId === mIvan.matchId && mHank.opponentPoints === 1050 &&
      mIvan.opponentRankName === 'Ouro');
    gina.clear();
    gina.send({ t: 'hello', name: 'Gina' });
    const roomsList = await gina.waitFor(m => m.t === 'rooms');
    check('sala ranqueada fora da lista publica',
      roomsList.rooms.length === 0, JSON.stringify(roomsList.rooms));
    gina.clear();
    gina.send({ t: 'rank_queue', action: 'leave' });
    const cancelled = await gina.waitFor(m => m.t === 'rank_queue_state');
    check('cancelar fila', cancelled.state === 'cancelled');
    hank.clear(); ivan.clear();
    hank.send({ t: 'leave_room' });
    const ivanRes = await ivan.waitFor(m => m.t === 'ranked_result');
    check('abandono: vencedor +30 (1050->1080), reason abandon',
      ivanRes.result === 'win' && ivanRes.delta === 30 &&
      ivanRes.before === 1050 && ivanRes.after === 1080 &&
      ivanRes.reason === 'abandon' && ivanRes.oppName === 'Hank');
    ivan.send({ t: 'leave_room' });

    // --- Alice x Bob: barreira de saida + promocao + piso ---
    const alice = await authSeeded(port, 'p_alice', 'token-alice', 'Alice');
    const bob = await authSeeded(port, 'p_bob', 'token-bob', 'Bob');
    const [mAlice, mBob] = await queuePair(alice, bob);
    const order = alice.msgs.map(m => m.t === 'rank_queue_state' ? m.state : m.t);
    check('matched ranked com matchId/patente/pontos/koSide; found+preparing antes',
      mAlice.ranked === true && mAlice.matchId === mBob.matchId &&
      mAlice.opponentRankName === 'Bronze' && mBob.opponentPoints === 100 &&
      (mAlice.koSide === 0 || mAlice.koSide === 1) && mAlice.koSide === mBob.koSide &&
      order.indexOf('found') > -1 && order.indexOf('found') < order.indexOf('matched') &&
      order.indexOf('preparing') < order.indexOf('matched'));
    const koSide = mAlice.koSide;
    const oppClient = koSide === 0 ? bob : alice;
    const koClient = koSide === 0 ? alice : bob;
    const oppSide = 1 - koSide;
    const tMatched = Date.now();
    alice.clear(); bob.clear();
    const stopOpp = drive(oppClient, oppSide === 0 ? 1 : -1, 0);
    const stopKo = drive(koClient, 0, 0);
    await sleep(1400);
    const early = alice.states().slice(10);
    const blocked = early.length > 20 && early.every(st => {
      const p = st.players[oppSide];
      const sideOk = koSide === 0 ? p.x >= 565.9 : p.x <= 494.1;
      const circleOk = Math.hypot(p.x - 530, p.y - 290) >= 83.9;
      return sideOk && circleOk;
    });
    check('barreira de saida: adversario nao invade meio/circulo (r=84)',
      blocked && early.some(st => st.ko && st.ko.active && st.ko.side === koSide),
      'koSide=' + koSide + ' estados=' + early.length);
    const waitTimeout = 3600 - (Date.now() - tMatched); // v2.30 contagem 3s
    if (waitTimeout > 0) await sleep(waitTimeout);
    const late = alice.states().filter(st => !st.ko.active);
    const crossed = alice.states().some(st => koSide === 0
      ? st.players[oppSide].x < 560 : st.players[oppSide].x > 500);
    check('barreira libera apos timeout de 3s (v2.30)', late.length > 0 && crossed);
    stopOpp(); stopKo();
    alice.clear(); bob.clear();
    bob.send({ t: 'leave_room' });
    const [aliceRes, bobRes] = await Promise.all([
      alice.waitFor(m => m.t === 'ranked_result'),
      bob.waitFor(m => m.t === 'ranked_result')]);
    check('promocao Bronze->Prata 100->130 com conquistas',
      aliceRes.result === 'win' && aliceRes.before === 100 && aliceRes.after === 130 &&
      aliceRes.rankBefore === 'Bronze' && aliceRes.rankAfter === 'Prata' &&
      aliceRes.promoted === true &&
      aliceRes.achievements.includes('Primeira Vitória') &&
      aliceRes.achievements.includes('Patente Prata') &&
      typeof aliceRes.position === 'number');
    check('derrota no piso 0: delta real 0, sem negativo',
      bobRes.result === 'loss' && bobRes.before === 0 && bobRes.after === 0 &&
      bobRes.delta === 0);
    alice.clear();
    alice.send({ t: 'start_match' });
    const noRematch = await alice.waitFor(m => m.t === 'room_error');
    check('start_match manual em sala ranqueada recusado',
      noRematch.code === 'ranked_no_rematch');
    alice.send({ t: 'leave_room' });
    await sleep(200);

    // --- casual: barreira dura 3s completos (v2.30); pontos intactos ---
    alice.clear(); bob.clear();
    alice.send({ t: 'create_room', visibility: 'public', name: 'Alice' });
    const roomMsg = await alice.waitFor(m => m.t === 'room');
    bob.send({ t: 'join_room', roomId: roomMsg.room.id, name: 'Bob' });
    await bob.waitFor(m => m.t === 'room');
    alice.clear(); bob.clear();
    alice.send({ t: 'start_match' });
    const [cAlice, cBob] = await Promise.all([
      alice.waitFor(m => m.t === 'matched'), bob.waitFor(m => m.t === 'matched')]);
    check('matched casual leva koSide, sem ranked',
      (cAlice.koSide === 0 || cAlice.koSide === 1) && !cAlice.ranked && !cBob.ranked);
    alice.seq = 0; bob.seq = 0;
    const cKo = cAlice.koSide === 0 ? alice : bob;
    const cOpp = cAlice.koSide === 0 ? bob : alice;
    const cOppSide = 1 - cAlice.koSide;
    alice.clear();
    let ok2200 = false;
    let stop1 = drive(cKo, 0, -1); // v2.30: sai da lane sem empurrar a bola p/ gol
    let stop2 = drive(cOpp, 0, 0);
    await sleep(2200);
    ok2200 = alice.states().every(st => !st.ko || st.ko.active);
    await sleep(1400); // total 3,6s > contagem de 3s
    stop1(); stop2();
    check('barreira dura 3s completos e libera no timeout (v2.30)',
      ok2200 && alice.states().some(st => st.ko && !st.ko.active));
    alice.clear();
    stop1 = drive(cOpp, cOppSide === 0 ? 1 : -1, 0);
    stop2 = drive(cKo, 0, -1); // quem saiu sai da lane p/ nao bloquear o corpo
    await sleep(1600);
    stop1(); stop2();
    check('apos liberar, adversario cruza o meio',
      alice.states().some(st => cAlice.koSide === 0
        ? st.players[cOppSide].x < 560 : st.players[cOppSide].x > 500));
    bob.send({ t: 'leave_room' });
    alice.send({ t: 'leave_room' });
    await sleep(200);
    alice.clear(); bob.clear();
    alice.send({ t: 'rank_profile' });
    bob.send({ t: 'rank_profile' });
    const [aliceProf, bobProf] = await Promise.all([
      alice.waitFor(m => m.t === 'rank_profile'),
      bob.waitFor(m => m.t === 'rank_profile')]);
    check('casual nao altera pontos/stats',
      aliceProf.profile.points === 130 && aliceProf.profile.stats.played === 1 &&
      bobProf.profile.points === 0 && bobProf.profile.stats.played === 1);
    check('historico/stats: adversario, patente antes, placar, delta',
      aliceProf.profile.history.length === 1 &&
      aliceProf.profile.history[0].oppName === 'Bob' &&
      aliceProf.profile.history[0].oppRankName === 'Bronze' &&
      aliceProf.profile.history[0].delta === 30 &&
      aliceProf.profile.stats.w === 1 && aliceProf.profile.stats.winRate === 1 &&
      aliceProf.profile.nextRankName === 'Ouro' && aliceProf.profile.nextAt === 420);

    // --- rebaixamento ---
    const carol = await authSeeded(port, 'p_carol', 'token-carol', 'Carol');
    const dave = await authSeeded(port, 'p_dave', 'token-dave', 'Dave');
    await queuePair(carol, dave);
    carol.clear(); dave.clear();
    carol.send({ t: 'leave_room' });
    const [carolRes, daveRes] = await Promise.all([
      carol.waitFor(m => m.t === 'ranked_result'),
      dave.waitFor(m => m.t === 'ranked_result')]);
    check('rebaixamento Prata->Bronze 130->100 no abandono',
      carolRes.result === 'loss' && carolRes.after === 100 &&
      carolRes.demoted === true && carolRes.rankAfter === 'Bronze' &&
      daveRes.after === 160);
    dave.send({ t: 'leave_room' });

    // --- reconexao dentro da graca nao processa nem duplica ---
    const judy = await authSeeded(port, 'p_judy', 'token-judy', 'Judy');
    const kyle = await authSeeded(port, 'p_kyle', 'token-kyle', 'Kyle');
    const [mJudy] = await queuePair(judy, kyle);
    judy.clear();
    kyle.close();
    await sleep(400);
    check('queda dentro da graca nao gera resultado',
      !judy.msgs.some(m => m.t === 'ranked_result'));
    const kyle2 = await authSeeded(port, 'p_kyle', 'token-kyle', 'Kyle');
    const resumed = await kyle2.waitFor(m => m.t === 'matched');
    check('reconexao retoma partida ranqueada (mesmo matchId)',
      resumed.resumed === true && resumed.ranked === true &&
      resumed.matchId === mJudy.matchId);
    judy.clear(); kyle2.clear();
    judy.send({ t: 'leave_room' });
    const kyleRes = await kyle2.waitFor(m => m.t === 'ranked_result');
    kyle2.clear();
    kyle2.send({ t: 'rank_profile' });
    const kyleProf = await kyle2.waitFor(m => m.t === 'rank_profile');
    check('apos reconexao, resultado aplicado 1x so (200->230, played=1)',
      kyleRes.after === 230 && kyleProf.profile.points === 230 &&
      kyleProf.profile.stats.played === 1);
    kyle2.send({ t: 'leave_room' });

    // --- graca expirada = abandono; aviso offline no proximo login ---
    const leo = await authSeeded(port, 'p_leo', 'token-leo', 'Leo');
    const mia = await authSeeded(port, 'p_mia', 'token-mia', 'Mia');
    await queuePair(leo, mia);
    leo.clear();
    mia.close();
    const leoRes = await leo.waitFor(m => m.t === 'ranked_result', 6000);
    check('graca expirada = abandono do desconectado',
      leoRes.result === 'win' && leoRes.reason === 'abandon' && leoRes.after === 230);
    leo.send({ t: 'leave_room' });
    const mia2 = new Client(port, 'Mia2'); await mia2.connect();
    mia2.send({ t: 'rank_auth', name: 'Mia', playerId: 'p_mia', token: 'token-mia' });
    const miaOk = await mia2.waitFor(m => m.t === 'rank_auth_ok');
    const miaNotice = await mia2.waitFor(m => m.t === 'ranked_result');
    check('resultado offline entregue no proximo rank_auth',
      miaOk.profile.points === 170 && miaNotice.result === 'loss' &&
      miaNotice.after === 170);
    const mia3 = new Client(port, 'Mia3'); await mia3.connect();
    mia3.send({ t: 'rank_auth', name: 'Mia', playerId: 'p_mia', token: 'token-mia' });
    await mia3.waitFor(m => m.t === 'rank_auth_ok');
    await sleep(350);
    check('aviso nao repete no login seguinte',
      !mia3.msgs.some(m => m.t === 'ranked_result'));

    // --- conquistas wins_10/streak_3/peak_500 ---
    const uma = await authSeeded(port, 'p_uma', 'token-uma', 'Uma');
    const vic = await authSeeded(port, 'p_vic', 'token-vic', 'Vic');
    await queuePair(uma, vic);
    uma.clear();
    vic.send({ t: 'leave_room' });
    const umaRes = await uma.waitFor(m => m.t === 'ranked_result');
    check('conquistas 10 vitorias/sequencia 3/500 pontos',
      umaRes.after === 510 &&
      umaRes.achievements.includes('10 Vitórias') &&
      umaRes.achievements.includes('Sequência de 3') &&
      umaRes.achievements.includes('500 Pontos'),
      JSON.stringify(umaRes.achievements));
    uma.send({ t: 'leave_room' });

    // --- ranking mundial: paginacao, busca, desempate, myPosition ---
    alice.clear();
    alice.send({ t: 'rank_profile' });
    const aliceProf2 = await alice.waitFor(m => m.t === 'rank_profile');
    alice.clear();
    alice.send({ t: 'rank_leaderboard', offset: 0, limit: 2 });
    const lb1 = await alice.waitFor(m => m.t === 'rank_leaderboard');
    alice.clear();
    alice.send({ t: 'rank_leaderboard', offset: 2, limit: 2 });
    const lb2 = await alice.waitFor(m => m.t === 'rank_leaderboard');
    check('ranking paginado com posicoes globais',
      lb1.rows.length === 2 && lb1.rows[0].pos === 1 && lb1.rows[1].pos === 2 &&
      lb2.rows[0].pos === 3 && lb1.total >= 18 &&
      lb1.rows[0].points >= lb1.rows[1].points);
    check('myPosition bate com o perfil',
      lb1.myPosition === aliceProf2.profile.position);
    alice.clear();
    alice.send({ t: 'rank_leaderboard', offset: 0, limit: 999, query: 'tie' });
    const lbTie = await alice.waitFor(m => m.t === 'rank_leaderboard');
    check('desempate: vitorias > aproveitamento; busca por nome; limit teto 50',
      lbTie.rows.map(r => r.name).join(',') === 'TieAlpha,TieCharlie,TieBravo' &&
      lbTie.total === 3 && lbTie.rows.length <= 50,
      lbTie.rows.map(r => r.name + ':' + r.pos).join(' '));

    // --- denuncia ---
    alice.clear();
    alice.send({ t: 'rank_report', targetId: 'p_bob', category: 'abuse',
      description: 'teste', matchId: mAlice.matchId });
    const repOk = await alice.waitFor(m => m.t === 'rank_report_ok');
    check('denuncia registrada', !!repOk.message);
    alice.clear();
    alice.send({ t: 'rank_report', targetId: 'p_alice', category: 'x', description: '' });
    const repSelf = await alice.waitFor(m => m.t === 'rank_error');
    check('auto-denuncia recusada', repSelf.code === 'self_report');
    const zoeRep = new Client(port, 'ZoeRep'); await zoeRep.connect();
    zoeRep.send({ t: 'rank_auth', name: 'ZoePrime', playerId: zoeOk.playerId, token: zoeRec.token });
    await zoeRep.waitFor(m => m.t === 'rank_auth_ok');
    let repLimit = null;
    for (let i = 0; i < 6; i++) {
      zoeRep.clear();
      zoeRep.send({ t: 'rank_report', targetId: 'p_bob', category: 'spam', description: '' });
      const r = await zoeRep.waitFor(m => m.t === 'rank_report_ok' || m.t === 'rank_error');
      if (r.t === 'rank_error') repLimit = r;
    }
    check('limite de 5 denuncias/dia', !!repLimit && repLimit.code === 'report_limit');

    // --- fila em sala recusada ---
    alice.clear();
    alice.send({ t: 'create_room', visibility: 'public', name: 'Alice' });
    await alice.waitFor(m => m.t === 'room');
    alice.clear();
    alice.send({ t: 'rank_queue', action: 'join' });
    const inRoom = await alice.waitFor(m => m.t === 'rank_error');
    check('fila recusada dentro de sala', inRoom.code === 'in_room');
    alice.send({ t: 'leave_room' });

    // --- rate-limit rank_* 30/min ---
    const spam = new Client(port, 'Spam'); await spam.connect();
    spam.send({ t: 'rank_auth', name: 'ZoePrime', playerId: zoeOk.playerId, token: zoeRec.token });
    await spam.waitFor(m => m.t === 'rank_auth_ok');
    spam.clear();
    for (let i = 0; i < 35; i++) spam.send({ t: 'rank_profile' });
    await sleep(900);
    check('rate-limit rank_* (30/min/conexao)',
      spam.msgs.some(m => m.t === 'rank_error' && m.code === 'rate'));

    // --- auditoria/integridade no arquivo + backups ---
    const dbFile = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
    const sums = {};
    for (const a of dbFile.audit) sums[a.playerId] = (sums[a.playerId] || 0) + a.delta;
    check('auditoria soma = pontos de todos; partidas applied',
      Object.values(dbFile.players).every(p => (sums[p.id] || 0) === p.points) &&
      Object.values(dbFile.matches).every(m => m.status === 'applied') &&
      dbFile.reports.length >= 6);
    check('backup rotativo .bak1 existe', fs.existsSync(dataFile + '.bak1'));
    const hEnd = await health(port);
    check('integridade ok ao final', hEnd.ranked.integrityOk === true);
  } finally {
    srv.kill('SIGTERM');
    await sleep(400);
  }
  // --- restart: persistencia sem duplicar ---
  srv = await startServer(port, dataFile);
  try {
    const alice2 = await authSeeded(port, 'p_alice', 'token-alice', 'Alice');
    check('restart mantem pontos/historico sem duplicar',
      alice2.auth.profile.points === 130 && alice2.auth.profile.stats.played === 1);
    const h = await health(port);
    check('restart: integridade ok, fila vazia',
      h.ranked.integrityOk === true && h.ranked.queue === 0);
  } finally {
    srv.kill('SIGTERM');
    await sleep(300);
  }
}

async function googleTests() {
  console.log('GOOGLE: JWKS mock local, vinculo, codigo unico, logout');
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const other = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = publicKey.export({ format: 'jwk' });
  jwk.kid = 'test-key-1'; jwk.alg = 'RS256'; jwk.use = 'sig';
  const CLIENT_ID = 'test-client-id';
  const PUBLIC_ORIGIN = 'https://futebol-x1-servidor-55cd03-meu-projeto-c060.guaracloud.com';
  const b64 = obj => Buffer.from(JSON.stringify(obj)).toString('base64url');
  function signJwt(claims, key, kid) {
    const head = b64({ alg: 'RS256', typ: 'JWT', kid: kid || 'test-key-1' });
    const body = b64(claims);
    const signer = crypto.createSign('RSA-SHA256');
    signer.update(head + '.' + body);
    return head + '.' + body + '.' + signer.sign(key || privateKey).toString('base64url');
  }
  const baseClaims = sub => ({
    iss: 'https://accounts.google.com', aud: CLIENT_ID, sub,
    exp: Math.floor(Date.now() / 1000) + 3600,
    iat: Math.floor(Date.now() / 1000),
    email: sub + '@example.com', email_verified: true,
    name: 'Nome ' + sub,
  });
  let jwksHits = 0, lastTokenBody = null;
  const mock = http.createServer((req, res) => {
    if (req.url === '/certs') {
      jwksHits++;
      res.writeHead(200, { 'Content-Type': 'application/json',
        'Cache-Control': 'public, max-age=3600' });
      res.end(JSON.stringify({ keys: [jwk] }));
      return;
    }
    if (req.url === '/token' && req.method === 'POST') {
      let body = '';
      req.on('data', c => body += c);
      req.on('end', () => {
        lastTokenBody = new URLSearchParams(body);
        const code = lastTokenBody.get('code');
        const sub = code === 'mock-link' ? 'sub-google-link'
          : 'sub-google-callback'; // mock-callback e mock-conflict
        const claims = baseClaims(sub);
        claims.name = 'Callback User';
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ id_token: signJwt(claims),
          access_token: 'mock', token_type: 'Bearer', expires_in: 3600 }));
      });
      return;
    }
    res.writeHead(404); res.end();
  });
  const mockPort = await freePort();
  await new Promise(r => mock.listen(mockPort, '127.0.0.1', r));
  const port = await freePort();
  const dataFile = path.join(tmpDir, 'google.json');
  const srv = await startServer(port, dataFile, {
    GOOGLE_CLIENT_ID: CLIENT_ID, GOOGLE_CLIENT_SECRET: 'test-secret',
    GOOGLE_JWKS_URL: 'http://127.0.0.1:' + mockPort + '/certs',
    GOOGLE_TOKEN_URL: 'http://127.0.0.1:' + mockPort + '/token',
    PUBLIC_ORIGIN,
  });
  try {
    const h = await health(port);
    check('googleEnabled:true com GOOGLE_CLIENT_ID', h.ranked.googleEnabled === true);
    // cadastro automatico pelo sub
    const g1 = new Client(port, 'G1'); await g1.connect();
    g1.send({ t: 'rank_google', idToken: signJwt(baseClaims('sub-google-1')) });
    const g1Ok = await g1.waitFor(m => m.t === 'rank_auth_ok' || m.t === 'rank_error');
    check('id_token valido cadastra (Bronze 0, vinculado, token de sessao)',
      g1Ok.t === 'rank_auth_ok' && g1Ok.profile.points === 0 &&
      g1Ok.profile.googleLinked === true && !!g1Ok.token &&
      g1Ok.profile.email === 'sub-google-1@example.com');
    const g2 = new Client(port, 'G2'); await g2.connect();
    g2.send({ t: 'rank_google', idToken: signJwt(baseClaims('sub-google-1')) });
    const g2Ok = await g2.waitFor(m => m.t === 'rank_auth_ok');
    const h2 = await health(port);
    check('segundo login mesmo sub nao duplica conta',
      g2Ok.playerId === g1Ok.playerId && h2.ranked.players === 1);
    // v3.50: e-mail ja vinculado entra direto na conta dele
    const other1 = new Client(port, 'Other'); await other1.connect();
    other1.send({ t: 'rank_auth', name: 'OtherGame' });
    await other1.waitFor(m => m.t === 'rank_auth_ok');
    other1.clear();
    other1.send({ t: 'rank_google', idToken: signJwt(baseClaims('sub-google-1')) });
    const switched = await other1.waitFor(m => m.t === 'rank_auth_ok' || m.t === 'rank_error');
    check('e-mail ja vinculado entra direto na conta dele (sem mesclar)',
      switched.t === 'rank_auth_ok' && switched.playerId === g1Ok.playerId &&
      switched.profile.googleLinked === true);
    // vinculo legitimo + login posterior cai na mesma conta
    const carolG = new Client(port, 'CarolG'); await carolG.connect();
    carolG.send({ t: 'rank_auth', name: 'CarolGame' });
    const carolOk = await carolG.waitFor(m => m.t === 'rank_auth_ok');
    carolG.clear();
    carolG.send({ t: 'rank_google', idToken: signJwt(baseClaims('sub-google-2')) });
    const carolLinked = await carolG.waitFor(m => m.t === 'rank_auth_ok');
    const g3 = new Client(port, 'G3'); await g3.connect();
    g3.send({ t: 'rank_google', idToken: signJwt(baseClaims('sub-google-2')) });
    const g3Ok = await g3.waitFor(m => m.t === 'rank_auth_ok');
    check('vinculo conta atual + Google; login Google volta p/ ela',
      carolLinked.playerId === carolOk.playerId &&
      carolLinked.profile.googleLinked === true && g3Ok.playerId === carolOk.playerId);
    // tokens invalidos
    const bad = new Client(port, 'Bad'); await bad.connect();
    const badCases = [
      ['expirado', signJwt({ ...baseClaims('sub-x'),
        exp: Math.floor(Date.now() / 1000) - 60 })],
      ['aud errada', signJwt({ ...baseClaims('sub-x'), aud: 'outro-app' })],
      ['iss errado', signJwt({ ...baseClaims('sub-x'), iss: 'https://evil.example' })],
      ['assinatura invalida', signJwt(baseClaims('sub-x'), other.privateKey)],
    ];
    for (const [label, token] of badCases) {
      bad.clear();
      bad.send({ t: 'rank_google', idToken: token });
      const err = await bad.waitFor(m => m.t === 'rank_error');
      check('id_token ' + label + ' recusado', err.code === 'google_invalid_token');
    }
    check('JWKS em cache (poucas buscas)', jwksHits >= 1 && jwksHits <= 2,
      'hits=' + jwksHits);
    // rota start: redirect exato
    const start = await httpGet(port, '/auth/google/start');
    const loc = new URL(start.headers.location);
    check('GET /auth/google/start redireciona p/ Google com redirect_uri exato',
      start.status === 302 && loc.hostname === 'accounts.google.com' &&
      loc.searchParams.get('client_id') === CLIENT_ID &&
      loc.searchParams.get('redirect_uri') === PUBLIC_ORIGIN + '/auth/google/callback' &&
      loc.searchParams.get('scope') === 'openid email profile' &&
      loc.searchParams.get('prompt') === 'select_account' &&
      !!loc.searchParams.get('state'));
    // callback -> codigo de uso unico
    const cb = await httpGet(port, '/auth/google/callback?code=mock-callback&state=' +
      encodeURIComponent(loc.searchParams.get('state')));
    const codeMatch = cb.body.match(/([A-Z2-9]{4}-[A-Z2-9]{4})/);
    check('callback troca code (secret so no servidor) e mostra codigo',
      cb.status === 200 && !!codeMatch &&
      lastTokenBody.get('grant_type') === 'authorization_code' &&
      lastTokenBody.get('client_secret') === 'test-secret' &&
      lastTokenBody.get('redirect_uri') === PUBLIC_ORIGIN + '/auth/google/callback');
    const codeClient = new Client(port, 'Code'); await codeClient.connect();
    codeClient.send({ t: 'rank_google_code', code: codeMatch[1] });
    const codeOk = await codeClient.waitFor(m => m.t === 'rank_auth_ok' || m.t === 'rank_error');
    check('codigo de uso unico autentica no jogo',
      codeOk.t === 'rank_auth_ok' && codeOk.profile.name === 'Callback User' &&
      !!codeOk.token);
    codeClient.clear();
    codeClient.send({ t: 'rank_google_code', code: codeMatch[1] });
    const codeAgain = await codeClient.waitFor(m => m.t === 'rank_error');
    check('codigo nao funciona 2x', codeAgain.code === 'google_code_invalid');
    codeClient.clear();
    codeClient.send({ t: 'rank_google_code', code: 'ZZZZ-ZZZZ' });
    const codeBogus = await codeClient.waitFor(m => m.t === 'rank_error');
    check('codigo invalido recusado', codeBogus.code === 'google_code_invalid');
    // vinculo pelo navegador (link_start -> start?link= -> callback)
    const daveG = new Client(port, 'DaveG'); await daveG.connect();
    daveG.send({ t: 'rank_auth', name: 'DaveGame' });
    const daveOk = await daveG.waitFor(m => m.t === 'rank_auth_ok');
    daveG.clear();
    daveG.send({ t: 'rank_google_link_start' });
    const linkMsg = await daveG.waitFor(m => m.t === 'rank_google_link');
    check('rank_google_link_start devolve URL publica de vinculo',
      linkMsg.url.startsWith(PUBLIC_ORIGIN + '/auth/google/start?link='));
    const linkUrl = new URL(linkMsg.url);
    const start2 = await httpGet(port, linkUrl.pathname + linkUrl.search);
    const state2 = new URL(start2.headers.location).searchParams.get('state');
    const cb2 = await httpGet(port, '/auth/google/callback?code=mock-link&state=' +
      encodeURIComponent(state2));
    const code2 = cb2.body.match(/([A-Z2-9]{4}-[A-Z2-9]{4})/)[1];
    const daveCode = new Client(port, 'DaveCode'); await daveCode.connect();
    daveCode.send({ t: 'rank_google_code', code: code2 });
    const daveCodeOk = await daveCode.waitFor(m => m.t === 'rank_auth_ok');
    check('vinculo pelo navegador cai na conta existente',
      daveCodeOk.playerId === daveOk.playerId &&
      daveCodeOk.profile.googleLinked === true);
    // v3.50: pelo navegador tambem entra na conta do e-mail
    const erinG = new Client(port, 'ErinG'); await erinG.connect();
    erinG.send({ t: 'rank_auth', name: 'ErinGame' });
    await erinG.waitFor(m => m.t === 'rank_auth_ok');
    erinG.clear();
    erinG.send({ t: 'rank_google_link_start' });
    const link3 = await erinG.waitFor(m => m.t === 'rank_google_link');
    const linkUrl3 = new URL(link3.url);
    const start3 = await httpGet(port, linkUrl3.pathname + linkUrl3.search);
    const state3 = new URL(start3.headers.location).searchParams.get('state');
    const cb3 = await httpGet(port, '/auth/google/callback?code=mock-conflict&state=' +
      encodeURIComponent(state3));
    erinG.clear();
    erinG.send({ t: 'rank_profile' });
    const erinProf = await erinG.waitFor(m => m.t === 'rank_profile');
    check('navegador: e-mail ja vinculado gera codigo p/ conta dele, sem mesclar',
      cb3.status === 200 && /[A-Z2-9]{4}-[A-Z2-9]{4}/.test(cb3.body) &&
      erinProf.profile.googleLinked === false);
    // state invalido
    const cbBad = await httpGet(port, '/auth/google/callback?code=mock-link&state=lixo');
    check('callback com state invalido recusado', cbBad.status === 400);
    // logout invalida token antigo
    const frank = new Client(port, 'Frank'); await frank.connect();
    frank.send({ t: 'rank_auth', name: 'FrankGame' });
    const frankOk = await frank.waitFor(m => m.t === 'rank_auth_ok');
    frank.clear();
    frank.send({ t: 'rank_logout' });
    const loggedOut = await frank.waitFor(m => m.t === 'rank_logged_out');
    frank.clear();
    frank.send({ t: 'rank_profile' });
    const afterLogout = await frank.waitFor(m => m.t === 'rank_error');
    const frankOld = new Client(port, 'FrankOld'); await frankOld.connect();
    frankOld.send({ t: 'rank_auth', name: 'FrankNew',
      playerId: frankOk.playerId, token: frankOk.token });
    const frankOldOk = await frankOld.waitFor(m => m.t === 'rank_auth_ok');
    check('logout desautentica e mata o token antigo',
      !!loggedOut && afterLogout.code === 'not_authenticated' &&
      frankOldOk.playerId !== frankOk.playerId);
    // rate-limit Google 10/min
    const gSpam = new Client(port, 'GSpam'); await gSpam.connect();
    for (let i = 0; i < 11; i++) gSpam.send({ t: 'rank_google', idToken: 'x.y.z' });
    await sleep(900);
    check('rate-limit Google/codigo (10/min/conexao)',
      gSpam.msgs.some(m => m.t === 'rank_error' && m.code === 'google_rate'));
  } finally {
    srv.kill('SIGTERM');
    mock.close();
    await sleep(300);
  }
}

(async () => {
  try {
    await unitTests();
    await mainTests();
    await googleTests();
  } catch (e) {
    failed++;
    console.error('ERRO NO TESTE:', e.stack || e.message);
  }
  console.log('\nRESULTADO: ' + passed + ' PASS, ' + failed + ' FAIL');
  process.exit(failed ? 1 : 0);
})();
