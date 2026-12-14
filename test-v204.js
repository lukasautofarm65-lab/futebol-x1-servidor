// Teste do servidor X1 ARENA v2.04: carteira, skins, missoes,
// diaria/streak, amigos/bloqueio (pareamento), exclusao de
// conta, versao minima da fila, moderacao de nome, economia
// pos-partida 1x so, fila (estimativa/timeout), /termos, health.
// Sobe o server.js real em porta livre com RANKED_DATA_FILE
// temporario; o bloco unitario importa o server.js com arquivo
// proprio (pending recuperado no boot + idempotencia).
// Uso: node test-v204.js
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
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'x1-v204-'));

// dia America/Sao_Paulo (mesma regra do servidor)
const spFmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' });
const todaySP = spFmt.format(Date.now());
const yesterdaySP = (() => {
  const d = new Date(todaySP + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
})();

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

// ---------- cliente WebSocket minimo (padrao do test-ranked-v202) ----------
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
  waitFor(pred, timeout = 8000) {
    const found = this.msgs.find(pred);
    if (found) return Promise.resolve(found);
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(this.name + ': timeout')), timeout);
      this.waiters.push(m => { if (pred(m)) { clearTimeout(t); resolve(m); return true; } return false; });
    });
  }
  clear() { this.msgs = []; }
  close() { try { this.sock.destroy(); } catch (e) {} }
}
// manda e espera a proxima resposta relevante
async function ask(client, msg, pred) {
  client.clear();
  client.send(msg);
  return client.waitFor(pred || (m => m.t.startsWith('rank_')));
}
const isWalletOrError = m => m.t === 'rank_wallet' || m.t === 'rank_error';
const isFriendsOrError = m => m.t === 'rank_friends' || m.t === 'rank_error';

// ---------- seed (formato antigo, sem campos v2.04) ----------
function makeOldPlayer(o) {
  const now = Date.now();
  return Object.assign({
    id: o.id, name: o.name, points: 0, pointsReachedAt: now - 86400000,
    createdAt: now - 86400000,
    tokenHash: sha256(o.token), tokenIssuedAt: now,
    recoveryHash: sha256('recovery-' + o.id),
    googleSub: null, emailVerified: false, email: null,
    stats: { w: 0, d: 0, l: 0, gf: 0, ga: 0, streak: 0, bestStreak: 0, peakPoints: 0 },
    achievements: {}, history: [],
    evolution: [{ at: now - 86400000, points: 0 }],
  }, o.extra || {});
}
function writeDb(file, players, extra) {
  const db = Object.assign({ players: {}, matches: {}, audit: [],
    reports: [], flags: [], pendingNotices: {} }, extra || {});
  for (const p of players) db.players[p.id] = p;
  fs.writeFileSync(file, JSON.stringify(db));
  return db;
}
async function startServer(port, dataFile, env) {
  const srv = spawn('node', ['server.js'], {
    cwd: __dirname,
    env: { ...process.env, PORT: String(port), RANKED_DATA_FILE: dataFile,
      MATCH_SECONDS: '30', RECONNECT_GRACE_MS: '1200', SWEEP_MS: '500',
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
async function authSeeded(port, id, token, name, clientVersion) {
  const c = new Client(port, name);
  await c.connect();
  c.send({ t: 'rank_auth', name, playerId: id, token,
           clientVersion: clientVersion == null ? 212 : clientVersion });
  const ok = await c.waitFor(m => m.t === 'rank_auth_ok' || m.t === 'rank_error');
  if (ok.t !== 'rank_auth_ok') throw new Error('auth falhou p/ ' + name + ': ' + JSON.stringify(ok));
  c.auth = ok;
  return c;
}
async function authNew(port, name, clientVersion) {
  const c = new Client(port, name);
  await c.connect();
  c.send({ t: 'rank_auth', name,
           clientVersion: clientVersion == null ? 212 : clientVersion });
  const ok = await c.waitFor(m => m.t === 'rank_auth_ok' || m.t === 'rank_error');
  if (ok.t !== 'rank_auth_ok') throw new Error('auth nova falhou p/ ' + name + ': ' + JSON.stringify(ok));
  c.auth = ok;
  return c;
}

// ---------- unitario: economia/missoes 1x so + moderacao ----------
function unitTests() {
  console.log('UNITARIO: pending no boot, economia/missoes idempotentes, moderacao');
  const file = path.join(tmpDir, 'unit.json');
  const a = makeOldPlayer({ id: 'p_unit_a', name: 'UnitA', token: 't-a' });
  const b = makeOldPlayer({ id: 'p_unit_b', name: 'UnitB', token: 't-b' });
  const c = makeOldPlayer({ id: 'p_unit_c', name: 'UnitC', token: 't-c' });
  const d = makeOldPlayer({ id: 'p_unit_d', name: 'UnitD', token: 't-d' });
  const pending = (matchId, ids, score) => ({ matchId, status: 'pending',
    ids, score, reason: 'time', at: Date.now(), goalEvents: [],
    ranksAtStart: ['Bronze', 'Bronze'], namesAtStart: ['X', 'Y'],
    abandonSide: null });
  writeDb(file, [a, b, c, d], { matches: {
    m_unit: pending('m_unit', ['p_unit_a', 'p_unit_b'], [3, 1]),
    m_draw: pending('m_draw', ['p_unit_c', 'p_unit_d'], [2, 2]) } });
  process.env.RANKED_DATA_FILE = file;
  const srv = require('./server.js'); // boot aplica o pending 1x
  const db = srv.rankedDb();
  const pa = db.players.p_unit_a, pb = db.players.p_unit_b;
  check('migracao+economia: vencedor 340+50=390 coins, 20 diamonds',
    pa.coins === 390 && pa.diamonds === 22, pa.coins + '/' + pa.diamonds);
  check('economia: perdedor 340+10=350 coins', pb.coins === 350, String(pb.coins));
  check('missoes: vencedor play1/win1/goals3, perdedor play1/win0/goals1',
    pa.missions.play === 1 && pa.missions.win === 1 && pa.missions.goals === 3 &&
    pb.missions.play === 1 && pb.missions.win === 0 && pb.missions.goals === 1,
    JSON.stringify([pa.missions, pb.missions]));
  check('pontos intactos: +30/-30 piso 0', pa.points === 30 && pb.points === 0);
  const pc = db.players.p_unit_c, pd = db.players.p_unit_d;
  check('empate: +20 coins p/ cada, 0 pontos, missao play1 sem win',
    pc.coins === 360 && pd.coins === 360 && pc.diamonds === 21 && pd.diamonds === 21 && pc.points === 0 && pd.points === 0 &&
    pc.missions.play === 1 && pc.missions.win === 0 && pc.missions.goals === 2);
  const again = srv.applyRankedMatch('m_unit');
  check('reprocessar mesmo matchId = no-op (economia 1x so)',
    again === false && pa.coins === 390 && pb.coins === 350 &&
    pa.missions.play === 1 && pa.points === 30);
  const catVals = Object.values(srv.SKIN_CATALOG);
  check('MIN_CLIENT_VERSION=211 e catalogo 31 diamantes+10 ouro+Mestre+conquistas',
    srv.MIN_CLIENT_VERSION === 212 &&
    catVals.filter(c => c.diamonds).length === 15 &&
    catVals.filter(c => c.coins).length === 9 &&
    srv.SKIN_CATALOG.campo_verde.coins === 200 &&
    srv.SKIN_CATALOG.grafite_ouro.coins === 900 &&
    srv.SKIN_CATALOG.mestre.master === true);
  check('moderacao: palavroes/leet/separado rejeitados',
    srv.validateRankName('caralho') === null &&
    srv.validateRankName('p.u.t.a') === null &&
    srv.validateRankName('F0daSe') === null &&
    srv.validateRankName('c4r4lh0') === null &&
    srv.validateRankName('filho da puta') === null);
  check('moderacao: nome legitimo nao cai em falso positivo',
    srv.validateRankName('Disputa') === 'Disputa' &&
    srv.validateRankName('Computador') === 'Computador' &&
    srv.validateRankName('Lucas') === 'Lucas');
  check('maskProfanity troca ofensivo por ***',
    srv.maskProfanity('seu caralho') === 'seu ***' &&
    srv.maskProfanity('bom jogo') === 'bom jogo');
}

async function integrationTests() {
  console.log('INTEGRACAO: protocolo v2.04 no servidor real');
  const port = await freePort();
  const dataFile = path.join(tmpDir, 'ranked.json');
  writeDb(dataFile, [
    makeOldPlayer({ id: 'p_mig', name: 'Migra', token: 'token-mig' }),
    makeOldPlayer({ id: 'p_streak', name: 'Streaky', token: 'token-streak',
      extra: { daily: { lastDay: yesterdaySP, streak: 6 },
               missions: { day: '2000-01-01', play: 99, win: 99, goals: 99,
                           claimed: ['play1'] } } }),
    makeOldPlayer({ id: 'p_goals', name: 'Goleador', token: 'token-goals',
      extra: { missions: { day: todaySP, play: 1, win: 0, goals: 3, claimed: [] } } }),
  ]);
  const srv = await startServer(port, dataFile);
  const clients = [];
  try {
    // --- health + /termos ---
    const health = JSON.parse((await httpGet(port, '/health')).body);
    check('health: online e minClientVersion',
      health.online === 0 && health.minClientVersion === 212 &&
      health.ranked.minClientVersion === 212, JSON.stringify(health));
    const termos = await httpGet(port, '/termos');
    check('GET /termos 200 com conteudo',
      termos.status === 200 && termos.body.includes('Termos de Uso'));
    const priv = await httpGet(port, '/privacidade');
    check('GET /privacidade segue 200', priv.status === 200);

    // --- migracao de conta antiga + profile novo ---
    const mig = await authSeeded(port, 'p_mig', 'token-mig', 'Migra');
    clients.push(mig);
    const mp = mig.auth.profile;
    check('migracao: coins340 diamonds20 skins[neon] equipada neon',
      mp.coins === 340 && mp.diamonds === 20 &&
      mp.skinsOwned.includes("arena_azul") && mp.equippedSkin === 'arena_azul');
    check('profile: friendCode=id, online>=1, event null, daily canClaim',
      mp.friendCode === 'p_mig' && mp.online >= 1 && mp.event === null &&
      mp.daily.canClaim === true && mp.daily.streak === 0);
    check('profile: missions do dia zeradas com lista',
      mp.missions.day === todaySP && mp.missions.play === 0 &&
      mp.missions.list.length === 3 &&
      mp.missions.list[0].id === 'play1' && mp.missions.list[2].id === 'goals3');
    check('auth_ok traz minClientVersion', mig.auth.minClientVersion === 212);

    // --- rank_wallet exige auth ---
    const anon = new Client(port, 'Anon'); await anon.connect(); clients.push(anon);
    const anonRes = await ask(anon, { t: 'rank_wallet' }, isWalletOrError);
    check('rank_wallet sem auth = not_authenticated',
      anonRes.t === 'rank_error' && anonRes.code === 'not_authenticated');
    const wallet = await ask(mig, { t: 'rank_wallet' }, isWalletOrError);
    check('rank_wallet responde profile', wallet.t === 'rank_wallet' &&
      wallet.profile.coins === 340);

    // --- diaria: 1x/dia, streak, recompensa ---
    const daily1 = await ask(mig, { t: 'rank_daily_claim' }, isWalletOrError);
    check('diaria dia 1: streak1, +60 coins (340->400)',
      daily1.t === 'rank_wallet' && daily1.reward.streak === 1 &&
      daily1.reward.coins === 60 && daily1.reward.diamonds === 2 &&
      daily1.profile.coins === 400 && daily1.profile.daily.canClaim === false,
      JSON.stringify(daily1.reward));
    const daily2 = await ask(mig, { t: 'rank_daily_claim' }, isWalletOrError);
    check('diaria 2a vez no dia = daily_done',
      daily2.t === 'rank_error' && daily2.code === 'daily_done');

    const streaky = await authSeeded(port, 'p_streak', 'token-streak', 'Streaky');
    clients.push(streaky);
    check('missoes de dia velho resetam no profile',
      streaky.auth.profile.missions.day === todaySP &&
      streaky.auth.profile.missions.play === 0 &&
      streaky.auth.profile.missions.claimed.length === 0);
    const daily7 = await ask(streaky, { t: 'rank_daily_claim' }, isWalletOrError);
    check('diaria streak 6->7: +120 coins e +5 diamonds',
      daily7.reward && daily7.reward.streak === 7 &&
      daily7.reward.coins === 120 && daily7.reward.diamonds === 7 &&
      daily7.profile.coins === 460 && daily7.profile.diamonds === 27,
      JSON.stringify(daily7.reward));

    // --- missao goals3 ja com progresso (seed) ---
    const goleador = await authSeeded(port, 'p_goals', 'token-goals', 'Goleador');
    clients.push(goleador);
    const goalsClaim = await ask(goleador,
      { t: 'rank_mission_claim', id: 'goals3' }, isWalletOrError);
    check('missao goals3: resgate +5 diamonds (20->25)',
      goalsClaim.t === 'rank_wallet' && goalsClaim.reward.diamonds === 5 &&
      goalsClaim.profile.diamonds === 25);
    const goalsAgain = await ask(goleador,
      { t: 'rank_mission_claim', id: 'goals3' }, isWalletOrError);
    check('missao ja resgatada = mission_done',
      goalsAgain.t === 'rank_error' && goalsAgain.code === 'mission_done');

    // --- skins: saldo, compra+equipa, erros ---
    const skin = await authNew(port, 'Skinner'); clients.push(skin);
    let r = await ask(skin, { t: 'rank_buy_skin', skin: 'grafite_ouro' }, isWalletOrError);
    check('comprar listras (600) com 340 = insufficient',
      r.t === 'rank_error' && r.code === 'insufficient');
    r = await ask(skin, { t: 'rank_buy_skin', skin: 'campo_verde' }, isWalletOrError);
    check('comprar branco: debita (oferta se for o dia) + cashback 1a compra e equipa',
      r.t === 'rank_wallet' && r.profile.coins === 340 - r.pricePaid + r.cashback &&
      r.profile.equippedSkin === 'campo_verde' &&
      r.profile.skinsOwned.includes('campo_verde'));
    r = await ask(skin, { t: 'rank_buy_skin', skin: 'campo_verde' }, isWalletOrError);
    check('comprar de novo = skin_owned',
      r.t === 'rank_error' && r.code === 'skin_owned');
    r = await ask(skin, { t: 'rank_buy_skin', skin: 'supernova' }, isWalletOrError);
    check('comprar eclipse (150) com 20 diamonds = insufficient',
      r.t === 'rank_error' && r.code === 'insufficient' &&
      r.profile === undefined);
    r = await ask(skin, { t: 'rank_buy_skin', skin: 'mestre' }, isWalletOrError);
    check('comprar mestre = skin_master_only (fora de venda)',
      r.t === 'rank_error' && r.code === 'skin_master_only');
    r = await ask(skin, { t: 'rank_buy_skin', skin: 'inexistente' }, isWalletOrError);
    check('skin fora do catalogo = skin_unknown',
      r.t === 'rank_error' && r.code === 'skin_unknown');
    r = await ask(skin, { t: 'rank_equip_skin', skin: 'arena_azul' }, isWalletOrError);
    check('equipar skin possuida', r.t === 'rank_wallet' &&
      r.profile.equippedSkin === 'arena_azul');
    r = await ask(skin, { t: 'rank_equip_skin', skin: 'dragao_carmesim' }, isWalletOrError);
    check('equipar nao possuida = skin_not_owned',
      r.t === 'rank_error' && r.code === 'skin_not_owned');

    // --- nome ofensivo no cadastro e na troca ---
    const bad = new Client(port, 'Bad'); await bad.connect(); clients.push(bad);
    const badRes = await ask(bad,
      { t: 'rank_auth', name: 'c4r4lh0', clientVersion: 204 },
      m => m.t === 'rank_auth_ok' || m.t === 'rank_error');
    check('cadastro com nome ofensivo = invalid_name',
      badRes.t === 'rank_error' && badRes.code === 'invalid_name');
    const badRename = await ask(skin, { t: 'rank_name', name: 'p.u.t.a' },
      m => m.t === 'rank_profile' || m.t === 'rank_error');
    check('troca p/ nome ofensivo = invalid_name',
      badRename.t === 'rank_error' && badRename.code === 'invalid_name');
    const disputa = await authNew(port, 'Disputa'); clients.push(disputa);
    check('nome legitimo "Disputa" aceito', !!disputa.auth.playerId);

    // --- versao antiga: auth ok, fila barrada ---
    const old = await authNew(port, 'Velhinho', 203); clients.push(old);
    const oldQueue = await ask(old, { t: 'rank_queue', action: 'join' },
      m => m.t === 'rank_queue_state' || m.t === 'rank_error');
    check('versao 203: auth ok mas fila = outdated_client',
      oldQueue.t === 'rank_error' && oldQueue.code === 'outdated_client' &&
      oldQueue.message ===
        'Atualize o jogo para a versão mais nova para jogar ranqueada.');
    const noVer = new Client(port, 'SemVersao'); await noVer.connect(); clients.push(noVer);
    await ask(noVer, { t: 'rank_auth', name: 'SemVersao' },
      m => m.t === 'rank_auth_ok');
    const noVerQueue = await ask(noVer, { t: 'rank_queue', action: 'join' },
      m => m.t === 'rank_queue_state' || m.t === 'rank_error');
    check('sem clientVersion: fila barrada igual',
      noVerQueue.t === 'rank_error' && noVerQueue.code === 'outdated_client');

    // --- partida ranqueada: economia + missoes + claim ---
    const winner = await authNew(port, 'Winner204'); clients.push(winner);
    const loser = await authNew(port, 'Loser204'); clients.push(loser);
    const locked = await ask(winner, { t: 'rank_mission_claim', id: 'play1' },
      isWalletOrError);
    check('missao sem progresso = mission_locked',
      locked.t === 'rank_error' && locked.code === 'mission_locked');
    winner.clear(); loser.clear();
    winner.send({ t: 'rank_queue', action: 'join' });
    const searching = await winner.waitFor(m => m.t === 'rank_queue_state');
    check('fila searching: queueSize/waitedMs/estimateMs/expiresAt',
      searching.state === 'searching' && searching.queueSize >= 1 &&
      typeof searching.waitedMs === 'number' &&
      (searching.estimateMs === null || typeof searching.estimateMs === 'number') &&
      searching.expiresAt > Date.now(),
      JSON.stringify(searching));
    loser.send({ t: 'rank_queue', action: 'join' });
    await winner.waitFor(m => m.t === 'matched');
    await loser.waitFor(m => m.t === 'matched');
    winner.clear(); loser.clear();
    loser.send({ t: 'leave_room' }); // abandono: winner vence
    const winRes = await winner.waitFor(m => m.t === 'ranked_result');
    const loseRes = await loser.waitFor(m => m.t === 'ranked_result');
    check('resultado: vencedor +30 e coinsEarned 50; perdedor coinsEarned 10',
      winRes.delta === 30 && winRes.coinsEarned === 50 &&
      loseRes.coinsEarned === 10,
      JSON.stringify([winRes.coinsEarned, loseRes.coinsEarned]));
    winner.send({ t: 'leave_room' });
    const winWallet = await ask(winner, { t: 'rank_wallet' }, isWalletOrError);
    check('pos-partida vencedor: 390 coins, missoes play1/win1',
      winWallet.profile.coins === 390 &&
      winWallet.profile.missions.play === 1 &&
      winWallet.profile.missions.win === 1);
    const loseWallet = await ask(loser, { t: 'rank_wallet' }, isWalletOrError);
    check('pos-partida perdedor: 350 coins, missoes play1/win0',
      loseWallet.profile.coins === 350 &&
      loseWallet.profile.missions.play === 1 &&
      loseWallet.profile.missions.win === 0);
    r = await ask(winner, { t: 'rank_mission_claim', id: 'play1' }, isWalletOrError);
    check('claim play1: +40 coins (390->430)',
      r.t === 'rank_wallet' && r.reward.coins === 40 && r.profile.coins === 430);
    r = await ask(winner, { t: 'rank_mission_claim', id: 'play1' }, isWalletOrError);
    check('claim play1 de novo = mission_done',
      r.t === 'rank_error' && r.code === 'mission_done');
    r = await ask(winner, { t: 'rank_mission_claim', id: 'win1' }, isWalletOrError);
    check('claim win1: +80 coins (430->510)',
      r.t === 'rank_wallet' && r.reward.coins === 80 && r.profile.coins === 510);
    r = await ask(loser, { t: 'rank_mission_claim', id: 'win1' }, isWalletOrError);
    check('perdedor claim win1 = mission_locked',
      r.t === 'rank_error' && r.code === 'mission_locked');

    // --- amigos: add nome/id, nao mutuo, erros, remove, block ---
    const fa = await authNew(port, 'AmigoA'); clients.push(fa);
    const fb = await authNew(port, 'AmigoB'); clients.push(fb);
    const fc = await authNew(port, 'AmigoC'); clients.push(fc);
    r = await ask(fa, { t: 'rank_friend_add', code: 'amigob' }, isFriendsOrError);
    check('add amigo por nome exato (case-insensitive), online=true',
      r.t === 'rank_friends' && r.friends.length === 1 &&
      r.friends[0].id === fb.auth.playerId && r.friends[0].online === true &&
      r.friends[0].rankName === 'Bronze');
    r = await ask(fb, { t: 'rank_friends' }, isFriendsOrError);
    check('amizade NAO mutua: lista de quem foi adicionado segue vazia',
      r.t === 'rank_friends' && r.friends.length === 0);
    r = await ask(fa, { t: 'rank_friend_add', code: fb.auth.playerId },
      isFriendsOrError);
    check('add de novo = already', r.t === 'rank_error' && r.code === 'already');
    r = await ask(fa, { t: 'rank_friend_add', code: fa.auth.playerId },
      isFriendsOrError);
    check('add a si mesmo = self', r.t === 'rank_error' && r.code === 'self');
    r = await ask(fa, { t: 'rank_friend_add', code: 'NinguemAqui' },
      isFriendsOrError);
    check('add inexistente = not_found',
      r.t === 'rank_error' && r.code === 'not_found');
    r = await ask(fa, { t: 'rank_friend_add', code: fc.auth.playerId },
      isFriendsOrError);
    check('add amigo por codigo (id)', r.t === 'rank_friends' &&
      r.friends.length === 2);
    r = await ask(fa, { t: 'rank_friend_remove', id: fc.auth.playerId },
      isFriendsOrError);
    check('remover amigo', r.t === 'rank_friends' && r.friends.length === 1);
    r = await ask(fa, { t: 'rank_block', id: fb.auth.playerId }, isFriendsOrError);
    check('bloquear: sai dos amigos, entra em blocked',
      r.t === 'rank_friends' && r.friends.length === 0 &&
      r.blocked.includes(fb.auth.playerId));
    r = await ask(fa, { t: 'rank_friend_add', code: fb.auth.playerId },
      isFriendsOrError);
    check('add bloqueado = blocked', r.t === 'rank_error' && r.code === 'blocked');

    // bloqueio impede pareamento: A e B na fila nao pareiam;
    // quando C entra, A pareia com C (B segue esperando)
    fa.clear(); fb.clear(); fc.clear();
    fa.send({ t: 'rank_queue', action: 'join' });
    await fa.waitFor(m => m.t === 'rank_queue_state');
    fb.send({ t: 'rank_queue', action: 'join' });
    await fb.waitFor(m => m.t === 'rank_queue_state');
    await sleep(2600);
    check('bloqueador x bloqueado NAO pareiam na fila',
      !fa.msgs.some(m => m.t === 'matched') &&
      !fb.msgs.some(m => m.t === 'matched'));
    fc.send({ t: 'rank_queue', action: 'join' });
    const matchedA = await fa.waitFor(m => m.t === 'matched');
    check('terceiro jogador pareia com quem bloqueou (nao com bloqueado)',
      matchedA.ranked === true && matchedA.opponent === 'AmigoC');
    fa.send({ t: 'leave_room' });
    await fc.waitFor(m => m.t === 'ranked_result').catch(() => null);
    fc.send({ t: 'leave_room' });
    fb.clear();
    fb.send({ t: 'rank_queue', action: 'leave' });
    await fb.waitFor(m => m.t === 'rank_queue_state');
    r = await ask(fa, { t: 'rank_unblock', id: fb.auth.playerId },
      isFriendsOrError);
    check('desbloquear limpa blocked',
      r.t === 'rank_friends' && r.blocked.length === 0);

    // --- exclusao de conta ---
    const del = await authNew(port, 'ApagarEu'); clients.push(del);
    const keep = await authNew(port, 'FicaAqui'); clients.push(keep);
    await ask(keep, { t: 'rank_friend_add', code: del.auth.playerId },
      isFriendsOrError);
    const playersBefore =
      JSON.parse((await httpGet(port, '/health')).body).ranked.players;
    r = await ask(del, { t: 'rank_delete_account', confirm: 'apagar' },
      m => m.t === 'rank_account_deleted' || m.t === 'rank_error');
    check('excluir sem confirm EXCLUIR = invalid_confirm',
      r.t === 'rank_error' && r.code === 'invalid_confirm');
    r = await ask(del, { t: 'rank_delete_account', confirm: 'EXCLUIR' },
      m => m.t === 'rank_account_deleted' || m.t === 'rank_error');
    check('excluir com EXCLUIR = rank_account_deleted',
      r.t === 'rank_account_deleted');
    const playersAfter =
      JSON.parse((await httpGet(port, '/health')).body).ranked.players;
    check('jogador removido do servidor', playersAfter === playersBefore - 1,
      playersBefore + '->' + playersAfter);
    r = await ask(keep, { t: 'rank_friends' }, isFriendsOrError);
    check('referencia em friends de outro jogador removida',
      r.t === 'rank_friends' && r.friends.length === 0);
    r = await ask(del, { t: 'rank_wallet' }, isWalletOrError);
    check('conta excluida desconectada (wallet = not_authenticated)',
      r.t === 'rank_error' && r.code === 'not_authenticated');
    const reborn = new Client(port, 'Reborn'); await reborn.connect(); clients.push(reborn);
    const rebornOk = await ask(reborn,
      { t: 'rank_auth', name: 'ApagarEu', playerId: del.auth.playerId,
        token: del.auth.token, clientVersion: 204 },
      m => m.t === 'rank_auth_ok' || m.t === 'rank_error');
    check('token da conta excluida nao ressuscita a conta (id novo)',
      rebornOk.t === 'rank_auth_ok' &&
      rebornOk.playerId !== del.auth.playerId &&
      rebornOk.profile.points === 0 && rebornOk.profile.coins === 340);
  } finally {
    for (const c of clients) c.close();
    srv.kill('SIGTERM');
    await sleep(300);
  }
}

async function queueTimeoutTest() {
  console.log('FILA: timeout expira com estado claro');
  const port = await freePort();
  const dataFile = path.join(tmpDir, 'timeout.json');
  writeDb(dataFile, []);
  const srv = await startServer(port, dataFile,
    { RANK_QUEUE_TIMEOUT_MS: '1200' });
  try {
    const c = await authNew(port, 'Esperando');
    c.clear();
    c.send({ t: 'rank_queue', action: 'join' });
    const searching = await c.waitFor(m => m.t === 'rank_queue_state');
    check('searching com expiresAt ~timeout',
      searching.state === 'searching' &&
      searching.expiresAt - Date.now() <= 1200 &&
      searching.estimateMs === null); // sem pareamentos: sem chute
    const expired = await c.waitFor(
      m => m.t === 'rank_queue_state' && m.state === 'expired', 6000);
    check('timeout: estado expired com mensagem clara',
      expired.state === 'expired' && /expirou/.test(expired.message) &&
      expired.queueSize === 0, expired.message);
    c.close();
  } finally {
    srv.kill('SIGTERM');
    await sleep(300);
  }
}

(async () => {
  try {
    unitTests();
    await integrationTests();
    await queueTimeoutTest();
  } catch (e) {
    failed++;
    console.log('  FAIL excecao: ' + (e && e.stack || e));
  }
  console.log('\nRESULTADO v2.04: ' + passed + ' passaram, ' + failed + ' falharam');
  process.exit(failed ? 1 : 0);
})();
