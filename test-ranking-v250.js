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
const ids = r => r.entries.map(e => e.id).join(',');

async function main() {
  // players: C 500 | B 300 w12 gf40 | A 300 w10 gf50 | E 200 | D 100 gf60 | F 50
  const players = [
    makePlayer({ id: 'p_alfa', name: 'Alfa', points: 300, token: 't-alfa', stats: { w: 10, gf: 50 } }),
    makePlayer({ id: 'p_bravo', name: 'Bravo', points: 300, token: 't-bravo', skin: 'campo_verde', stats: { w: 12, gf: 40 } }),
    makePlayer({ id: 'p_charlie', name: 'Charlie', points: 500, token: 't-charlie', stats: { w: 5, gf: 30 } }),
    makePlayer({ id: 'p_delta', name: 'Delta', points: 100, token: 't-delta', stats: { w: 2, gf: 60 } }),
    makePlayer({ id: 'p_echo', name: 'Echo', points: 200, token: 't-echo', stats: { w: 8, gf: 20 } }),
    makePlayer({ id: 'p_foxtrot', name: 'Foxtrot', points: 50, token: 't-foxtrot', stats: { w: 1, gf: 10 } }),
  ];
  const file = path.join(tmpDir, 'ranked.json');
  writeDb(file, players); // sem clubs/clubId: migracao
  const port = await freePort();
  const srv = await startServer(port, file);
  const clients = [];
  try {
    console.log('SEM AUTH');
    const anon = new Client(port, 'anon'); clients.push(anon);
    await anon.connect();
    let r = await ranking(anon, 'players', 0, 50);
    check('ranking sem auth negado', r.t === 'rank_error' && r.code === 'not_authenticated');
    r = await clubReq(anon, { t: 'club_create', name: 'Clube Anon', shield: 'azul' });
    check('club_create sem auth negado', r.ok === false && !!r.error && r.profile === null && r.club === null);
    r = await clubReq(anon, { t: 'club_leave' });
    check('club_leave sem auth negado', r.ok === false && !!r.error);

    const alfa = await auth(port, 'p_alfa', 't-alfa', 'Alfa');
    const bravo = await auth(port, 'p_bravo', 't-bravo', 'Bravo');
    const charlie = await auth(port, 'p_charlie', 't-charlie', 'Charlie');
    const echo = await auth(port, 'p_echo', 't-echo', 'Echo');
    const fox = await auth(port, 'p_foxtrot', 't-foxtrot', 'Foxtrot');
    clients.push(alfa, bravo, charlie, echo, fox);
    check('migracao: profile sem clube = nulls',
      alfa.auth.profile.clubId === null && alfa.auth.profile.clubName === null &&
      alfa.auth.profile.clubShield === null);

    console.log('RANKING PLAYERS/GOALS');
    r = await ranking(fox, 'players', 0, 2);
    check('players ordem (points>wins>gf) top2', ids(r) === 'p_charlie,p_bravo', ids(r));
    check('players total/offset', r.total === 6 && r.offset === 0);
    check('me fora da pagina com posicao real', r.me && r.me.id === 'p_foxtrot' && r.me.position === 6 && r.me.value === 50);
    check('myClub null sem clube', r.myClub === null);
    check('entry campos (skin/rank/clube null)',
      r.entries[1].skin === 'campo_verde' && r.entries[1].rankName === 'Prata' &&
      r.entries[1].clubId === null && r.entries[1].clubName === null &&
      r.entries[1].shield === null && r.entries[1].goals === 40 &&
      r.entries[1].value === 300 && r.entries[1].isMe === false);
    r = await ranking(fox, 'players', 0, 999);
    check('limit clamp 999->50', r.entries.length === 6 && ids(r) === 'p_charlie,p_bravo,p_alfa,p_echo,p_delta,p_foxtrot', ids(r));
    check('sem ids duplicados', new Set(r.entries.map(e => e.id)).size === r.entries.length);
    r = await ranking(fox, 'players', 0, 0);
    check('limit clamp 0->1', r.entries.length === 1 && r.entries[0].position === 1);
    r = await ranking(fox, 'players', -5, 50);
    check('offset clamp negativo->0', r.offset === 0 && r.entries[0].position === 1);
    r = await ranking(fox, 'players', 4, 50);
    check('offset pagina final posicoes reais', ids(r) === 'p_delta,p_foxtrot' &&
      r.entries[0].position === 5 && r.entries[1].position === 6);
    r = await ranking(fox, 'goals', 0, 50);
    check('goals ordem (gf>points>wins)', ids(r) === 'p_delta,p_alfa,p_bravo,p_charlie,p_echo,p_foxtrot', ids(r));
    check('goals value=gf e me posicao', r.entries[0].value === 60 && r.entries[0].goals === 60 &&
      r.me.position === 6 && r.me.value === 10);
    r = await ranking(fox, 'brasil', 0, 50);
    check('categoria invalida negada (sem filtro pais)', r.t === 'rank_error' && r.code === 'invalid_category');
    r = await fox.request({ t: 'rank_leaderboard', offset: 0, limit: 50 },
      m => m.t === 'rank_leaderboard');
    check('rank_leaderboard antigo compativel', r.total === 6 && r.rows.length === 6 &&
      r.rows[0].id === 'p_charlie' && typeof r.rows[0].pos === 'number' && r.myPosition === 6);

    console.log('CLUBES criar/entrar');
    r = await clubReq(alfa, { t: 'club_create', name: 'Arena Azul FC', shield: 'azul' });
    check('criar clube ok', r.ok === true && r.error === null && r.club.name === 'Arena Azul FC' &&
      r.club.shield === 'azul' && r.club.ownerId === 'p_alfa' && r.club.members === 1 &&
      r.club.points === 300 && r.club.goals === 50);
    check('profile club fields apos criar', r.profile.clubId === r.club.id &&
      r.profile.clubName === 'Arena Azul FC' && r.profile.clubShield === 'azul');
    const arenaId = r.club.id;
    r = await clubReq(bravo, { t: 'club_create', name: 'arena azul fc', shield: 'ouro' });
    check('nome duplicado case-insensitive negado', r.ok === false && /nome/i.test(r.error));
    r = await clubReq(bravo, { t: 'club_create', name: 'AB', shield: 'ouro' });
    check('nome curto (<3) negado', r.ok === false);
    r = await clubReq(bravo, { t: 'club_create', name: 'Clube <X>', shield: 'ouro' });
    check('nome com HTML negado', r.ok === false);
    r = await clubReq(bravo, { t: 'club_create', name: 'Clube Porra FC', shield: 'ouro' });
    check('nome ofensivo negado', r.ok === false);
    r = await clubReq(bravo, { t: 'club_create', name: 'Tigres Bravos', shield: 'rosa' });
    check('shield fora da allowlist negado', r.ok === false && r.profile.clubId === null);
    r = await clubReq(alfa, { t: 'club_create', name: 'Outro Clube', shield: 'preto' });
    check('criar segundo clube negado', r.ok === false && r.club && r.club.id === arenaId);
    r = await clubReq(alfa, { t: 'club_join', clubId: arenaId });
    check('entrar ja tendo clube negado', r.ok === false);
    r = await clubReq(fox, { t: 'club_join', clubId: 'c_inexistente' });
    check('entrar em clube inexistente negado', r.ok === false);
    r = await clubReq(bravo, { t: 'club_join', clubId: arenaId });
    check('outro jogador entra; soma pontos/gols', r.ok === true && r.club.members === 2 &&
      r.club.points === 600 && r.club.goals === 90 && r.profile.clubName === 'Arena Azul FC');
    r = await clubReq(bravo, { t: 'club_create', name: 'Clube do Bravo', shield: 'verde' });
    check('membro nao cria outro clube', r.ok === false);
    r = await clubReq(bravo, { t: 'club_join', clubId: arenaId });
    check('membro nao entra de novo', r.ok === false);
    r = await clubReq(charlie, { t: 'club_join', clubId: arenaId });
    check('terceiro membro; soma total', r.ok === true && r.club.members === 3 &&
      r.club.points === 1100 && r.club.goals === 120);
    r = await clubReq(echo, { t: 'club_create', name: 'Tigres Verdes', shield: 'verde' });
    check('segundo clube criado', r.ok === true && r.club.points === 200 && r.club.goals === 20);

    console.log('RANKING CLUBS');
    r = await ranking(fox, 'clubs', 0, 50);
    check('clubs ordem por soma', r.total === 2 && r.entries[0].name === 'Arena Azul FC' &&
      r.entries[0].position === 1 && r.entries[0].value === 1100 &&
      r.entries[0].points === 1100 && r.entries[0].goals === 120 &&
      r.entries[0].members === 3 && r.entries[0].shield === 'azul' &&
      r.entries[0].ownerId === 'p_alfa' && r.entries[1].name === 'Tigres Verdes');
    check('clubs me/myClub null sem clube', r.me === null && r.myClub === null &&
      r.entries[0].isMyClub === false);
    r = await ranking(bravo, 'clubs', 0, 1);
    check('clubs me=myClub com posicao', r.me && r.myClub && r.me.id === arenaId &&
      r.me.position === 1 && r.myClub.position === 1 && r.entries[0].isMyClub === true);
    r = await ranking(bravo, 'players', 0, 50);
    const bravoEntry = r.entries.find(e => e.id === 'p_bravo');
    check('players entry com clube/isMe/isMyClub', bravoEntry.clubId === arenaId &&
      bravoEntry.clubName === 'Arena Azul FC' && bravoEntry.shield === 'azul' &&
      bravoEntry.isMe === true && bravoEntry.isMyClub === true &&
      bravoEntry.members === 3 && bravoEntry.ownerId === 'p_alfa');
    check('players myClub presente', r.myClub && r.myClub.id === arenaId && r.myClub.position === 1);

    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    check('persistido no DB (clubs + clubId)',
      saved.clubs && Object.keys(saved.clubs).length === 2 &&
      saved.clubs[arenaId].members.length === 3 &&
      saved.players.p_bravo.clubId === arenaId &&
      saved.players.p_foxtrot.clubId === null);

    console.log('CLUBES sair/transferir/apagar');
    r = await clubReq(fox, { t: 'club_leave' });
    check('sair sem clube negado', r.ok === false);
    r = await clubReq(alfa, { t: 'club_leave' });
    check('dono sai: profile limpo, club null', r.ok === true && r.club === null &&
      r.profile.clubId === null && r.profile.clubName === null);
    r = await ranking(bravo, 'clubs', 0, 50);
    check('posse transferida ao membro mais antigo', r.entries[0].ownerId === 'p_bravo' &&
      r.entries[0].members === 2 && r.entries[0].points === 800 && r.entries[0].goals === 70);
    r = await clubReq(charlie, { t: 'club_leave' });
    check('membro sai ok', r.ok === true && r.profile.clubId === null);
    r = await clubReq(echo, { t: 'club_leave' });
    check('dono sozinho sai ok', r.ok === true);
    r = await ranking(fox, 'clubs', 0, 50);
    check('clube vazio apagado (total 1)', r.total === 1 && r.entries[0].name === 'Arena Azul FC' &&
      r.entries[0].members === 1 && r.entries[0].points === 300);
    r = await clubReq(bravo, { t: 'club_leave' });
    check('ultimo membro sai ok', r.ok === true && r.profile.clubId === null);
    r = await ranking(bravo, 'clubs', 0, 50);
    check('sem clubes: total 0, me/myClub null', r.total === 0 && r.entries.length === 0 &&
      r.me === null && r.myClub === null);
    r = await clubReq(alfa, { t: 'club_create', name: 'Arena Azul FC', shield: 'ciano' });
    check('nome liberado apos apagar pode recriar', r.ok === true && r.club.shield === 'ciano');
    r = await clubReq(alfa, { t: 'club_leave' });
    check('recriado e apagado ao sair vazio', r.ok === true);
  } finally {
    clients.forEach(c => c.close());
    srv.kill('SIGTERM');
    await sleep(300);
  }

  console.log('NORMALIZACAO (DB inconsistente)');
  const players2 = [
    makePlayer({ id: 'p_gabi', name: 'Gabi', points: 100, token: 't-gabi', stats: { w: 3, gf: 10 } }),
    makePlayer({ id: 'p_hugo', name: 'Hugo', points: 200, token: 't-hugo', stats: { w: 6, gf: 20 }, clubId: 'c_dois' }),
    makePlayer({ id: 'p_ivan', name: 'Ivan', points: 50, token: 't-ivan', stats: { w: 1, gf: 5 }, clubId: 'c_inexistente' }),
    makePlayer({ id: 'p_joao', name: 'Joao', points: 30, token: 't-joao', stats: { w: 1, gf: 3 }, clubId: 'c_um' }),
  ];
  const file2 = path.join(tmpDir, 'ranked2.json');
  writeDb(file2, players2, { clubs: {
    c_um: { id: 'c_um', name: 'Clube Um', shield: 'azul', ownerId: 'p_fantasma',
      createdAt: 1000, members: [{ id: 'p_gabi', joinedAt: 1000 },
        { id: 'p_hugo', joinedAt: 2000 }, { id: 'p_gabi', joinedAt: 3000 }] },
    c_dois: { id: 'c_dois', name: 'Clube Dois', shield: 'rosa', ownerId: 'p_hugo',
      createdAt: 500, members: [{ id: 'p_hugo', joinedAt: 500 },
        { id: 'p_ivan', joinedAt: 600 }] },
    c_vazio: { id: 'c_vazio', name: 'Clube Vazio', shield: 'preto',
      ownerId: 'p_gabi', createdAt: 1, members: [] },
  } });
  const port2 = await freePort();
  const srv2 = await startServer(port2, file2);
  const clients2 = [];
  try {
    const hugo = await auth(port2, 'p_hugo', 't-hugo', 'Hugo');
    const ivan = await auth(port2, 'p_ivan', 't-ivan', 'Ivan');
    clients2.push(hugo, ivan);
    check('membro duplicado mantem primeiro clube', hugo.auth.profile.clubName === 'Clube Um');
    check('clubId inexistente limpo/sincronizado', ivan.auth.profile.clubName === 'Clube Dois');
    let r = await ranking(hugo, 'clubs', 0, 50);
    check('normalizacao: total/membros/dono/somas',
      r.total === 2 && r.entries[0].name === 'Clube Um' &&
      r.entries[0].members === 3 && r.entries[0].ownerId === 'p_gabi' &&
      r.entries[0].points === 330 && r.entries[0].goals === 33 &&
      r.entries[1].name === 'Clube Dois' && r.entries[1].members === 1 &&
      r.entries[1].ownerId === 'p_ivan' && r.entries[1].shield === 'azul',
      JSON.stringify(r.entries.map(e => [e.name, e.members, e.ownerId, e.points])));
  } finally {
    clients2.forEach(c => c.close());
    srv2.kill('SIGTERM');
    await sleep(300);
  }

  fs.rmSync(tmpDir, { recursive: true, force: true });
  console.log(failed ? `\n${failed} FALHA(S) / ${passed} PASS` : `\nTODOS OK (${passed} PASS)`);
  process.exit(failed ? 1 : 0);
}
main().catch(e => { console.error('ERRO', e); process.exit(1); });
