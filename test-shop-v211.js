// Teste da loja v2.11 do X1 ARENA (so servidor): skins de
// conquista + limitada de temporada, oferta do dia (-30%),
// cashback de 1a compra/dia, presente p/ amigo idempotente,
// conjuntos/titulos, profile.shop, MIN_CLIENT_VERSION=211.
// Unitario importa server.js com RANKED_DATA_FILE temporario
// (pending no boot concede conquista); integracao sobe o
// servidor real (2 instancias: prazo vigente e prazo vencido
// via SHOP_SEASONAL_ENDS_AT, env so de teste/ops).
// Uso: node test-shop-v211.js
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
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'x1-v211-'));

// ---------- cliente WebSocket minimo (padrao test-v204) ----------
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
async function ask(client, msg, pred) {
  client.clear();
  client.send(msg);
  return client.waitFor(pred || (m => m.t.startsWith('rank_')));
}
const isWalletOrError = m => m.t === 'rank_wallet' || m.t === 'rank_error';
const isGiftOrError = m => m.t === 'rank_gift_ok' || m.t === 'rank_error';

function freePort() {
  return new Promise(resolve => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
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
function makePlayer(o) {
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
    coins: 340, diamonds: 20,
    skinsOwned: ['neon', 'classicoazul'], equippedSkin: 'neon',
    friends: [], blocked: [],
    missions: { day: '', play: 0, win: 0, goals: 0, claimed: [] },
    daily: { lastDay: '', streak: 0 },
  }, o.extra || {});
}
function writeDb(file, players, extra) {
  const db = Object.assign({ players: {}, matches: {}, audit: [],
    reports: [], flags: [], pendingNotices: {} }, extra || {});
  for (const p of players) db.players[p.id] = p;
  fs.writeFileSync(file, JSON.stringify(db));
}
async function startServer(port, dataFile, env) {
  const srv = spawn('node', ['server.js'], {
    cwd: __dirname,
    env: { ...process.env, PORT: String(port), RANKED_DATA_FILE: dataFile,
      MATCH_SECONDS: '30', RECONNECT_GRACE_MS: '1200', SWEEP_MS: '500',
      GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '', PUBLIC_ORIGIN: '',
      SHOP_SEASONAL_ENDS_AT: '', ...(env || {}) },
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
           clientVersion: clientVersion == null ? 211 : clientVersion });
  const ok = await c.waitFor(m => m.t === 'rank_auth_ok' || m.t === 'rank_error');
  if (ok.t !== 'rank_auth_ok') throw new Error('auth falhou p/ ' + name + ': ' + JSON.stringify(ok));
  c.auth = ok;
  return c;
}

// ---------- unitario ----------
function unitTests() {
  console.log('UNITARIO: catalogo, oferta, cashback, conquista, conjuntos');
  // pending no boot: A a 1 vitoria/gols/sequencia/partida dos
  // marcos; vence 2x0 e cruza 10v/50g/420pts/seq5/25 partidas
  const hist = (n, result, score) => Array.from({ length: n }, (_, i) => ({
    matchId: 'seed_' + result + i, oppId: 'p_x', oppName: 'X',
    oppRankName: 'Bronze', score, result, at: Date.now() - 86400000,
    before: 0, delta: 0, after: 0, reason: 'time' }));
  const a = makePlayer({ id: 'p_unit_a', name: 'UnitA', token: 't-a', extra: {
    points: 390,
    stats: { w: 9, d: 0, l: 15, gf: 48, ga: 30, streak: 4, bestStreak: 4, peakPoints: 390 },
    history: [...hist(9, 'win', [5, 0]), ...hist(3, 'win', [1, 0]),
              ...hist(12, 'loss', [0, 2]), ...hist(3, 'loss', [0, 2])].slice(0, 24),
  } });
  // ajusta historico p/ bater stats (9v/15d, gf 48, ga 30)
  a.history = [...hist(9, 'win', [5, 0]), ...hist(15, 'loss', [0, 2])];
  a.history[0].score = [8, 0]; // gf = 8+8*5=48
  const b = makePlayer({ id: 'p_unit_b', name: 'UnitB', token: 't-b', extra: {
    stats: { w: 0, d: 0, l: 24, gf: 0, ga: 48, streak: -24, bestStreak: 0, peakPoints: 0 },
    history: hist(24, 'loss', [0, 2]),
  } });
  const file = path.join(tmpDir, 'unit.json');
  writeDb(file, [a, b], {
    audit: [{ playerId: 'p_unit_a', matchId: 'seed', before: 0, after: 390,
              delta: 390, reason: 'time', at: Date.now() - 86400000, origin: 'match' }],
    matches: { m_unit: { matchId: 'm_unit', status: 'pending',
      ids: ['p_unit_a', 'p_unit_b'], score: [2, 0], reason: 'time',
      at: Date.now(), goalEvents: [], ranksAtStart: ['Prata', 'Bronze'],
      namesAtStart: ['UnitA', 'UnitB'], abandonSide: null } },
  });
  process.env.RANKED_DATA_FILE = file;
  delete process.env.SHOP_SEASONAL_ENDS_AT;
  const srv = require('./server.js'); // boot aplica o pending 1x
  const db = srv.rankedDb();
  const pa = db.players.p_unit_a, pb = db.players.p_unit_b;

  check('MIN_CLIENT_VERSION=211', srv.MIN_CLIENT_VERSION === 211);
  const cat = srv.SKIN_CATALOG;
  check('catalogo: 6 conquista nao compraveis + limitada 120d + mestre',
    ['conq_vitorias', 'conq_gols', 'conq_ouro', 'conq_diamante',
     'conq_sequencia', 'conq_partidas'].every(id => cat[id] && cat[id].achievement && !cat[id].coins && !cat[id].diamonds) &&
    cat.temporada_solsticio.diamonds === 120 && cat.temporada_solsticio.seasonal === true &&
    cat.mestre.master === true);
  check('precos base preservados (fogo120d eclipse150d branco300c listras600c)',
    cat.fogo.diamonds === 120 && cat.eclipse.diamonds === 150 &&
    cat.branco.coins === 300 && cat.listras.coins === 600 &&
    cat.neon.diamonds === 25 && cat.classicoazul.coins === 200);

  check('conquista pos-partida: A ganha vitorias/gols/ouro/sequencia/partidas',
    ['conq_vitorias', 'conq_gols', 'conq_ouro', 'conq_sequencia', 'conq_partidas']
      .every(id => pa.skinsOwned.includes(id)) &&
    !pa.skinsOwned.includes('conq_diamante'),
    pa.skinsOwned.join(','));
  check('conquista pos-partida: B (25 partidas) ganha conq_partidas',
    pb.skinsOwned.includes('conq_partidas'));
  const before = pa.skinsOwned.slice();
  srv.grantAchievementSkins(pa); srv.grantAchievementSkins(pa);
  check('concessao idempotente (repetir nao duplica)',
    JSON.stringify(pa.skinsOwned) === JSON.stringify(before));
  pa.points = 0; srv.grantAchievementSkins(pa);
  check('conquista permanente (pontos cairem nao remove)',
    pa.skinsOwned.includes('conq_ouro'));
  pa.points = 420;

  // oferta deterministica + rotacao + desconto
  const t0 = Date.parse('2026-12-13T12:00:00-03:00');
  const o1 = srv.dailyOffer(t0), o2 = srv.dailyOffer(t0 + 3600000);
  check('oferta deterministica no mesmo dia SP',
    JSON.stringify(o1) === JSON.stringify(o2), JSON.stringify(o1));
  check('oferta: -30% piso min1, endsAt fim do dia -03',
    o1.discountPct === 30 &&
    o1.price === Math.max(1, Math.floor(o1.basePrice * 0.7)) &&
    o1.endsAt === '2026-12-13T23:59:59-03:00' &&
    (o1.currency === 'coins' || o1.currency === 'diamonds'));
  const seen = new Set();
  for (let d = 0; d < srv.OFFER_SKINS.length; d++)
    seen.add(srv.dailyOffer(t0 + d * 86400000).skin);
  check('oferta rotaciona por todas as elegiveis (sem mestre/conq/limitada/iniciais)',
    seen.size === srv.OFFER_SKINS.length &&
    !seen.has('mestre') && !seen.has('temporada_solsticio') &&
    !seen.has('neon') && !seen.has('classicoazul') &&
    ![...seen].some(id => id.startsWith('conq_')),
    srv.OFFER_SKINS.length + ' elegiveis');
  const pricedOffer = srv.priceForSkin(o1.skin, t0);
  const otherSkin = srv.OFFER_SKINS.find(id => id !== o1.skin);
  const pricedOther = srv.priceForSkin(otherSkin, t0);
  check('priceForSkin: oferta com desconto, outra no preco base',
    pricedOffer.price === o1.price && pricedOffer.discountPct === 30 &&
    pricedOther.price === pricedOther.basePrice && pricedOther.discountPct === 0);
  check('priceForSkin: conquista/mestre sem preco',
    srv.priceForSkin('conq_ouro', t0) === null &&
    srv.priceForSkin('mestre', t0) === null);

  // limitada: fronteira do prazo
  const endMs = Date.parse('2027-01-31T23:59:59-03:00');
  check('limitada: disponivel ate 2027-01-31T23:59:59-03:00, depois nao',
    srv.SEASONAL_ENDS_AT === '2027-01-31T23:59:59-03:00' &&
    srv.seasonalAvailable(endMs) === true &&
    srv.seasonalAvailable(endMs + 1000) === false);

  // cashback (regra documentada)
  check('cashback: coins 20% piso; diamantes 5 coins/diamante',
    srv.cashbackCoinsFor('coins', 300) === 60 &&
    srv.cashbackCoinsFor('coins', 201) === 40 &&
    srv.cashbackCoinsFor('diamonds', 25) === 125 &&
    srv.cashbackCoinsFor('diamonds', 120) === 600);

  // conjuntos/titulos + shopView
  const collector = makePlayer({ id: 'p_col', name: 'Col', token: 't-c', extra: {
    skinsOwned: ['neon', 'classicoazul', 'fogo', 'lava', 'fenix', 'sol', 'galaxia'],
    shopState: { lastFirstPurchaseDay: srv.dayKey(), giftReqs: {} },
  } });
  srv.normalizePlayer(collector);
  const view = srv.shopView(collector);
  const fogo = view.sets.find(s => s.id === 'fogo');
  const gal = view.sets.find(s => s.id === 'galaxia');
  check('conjuntos: fogo completo 4/4, galaxia parcial 1/4, 4 conjuntos',
    view.sets.length === 4 && fogo.complete && fogo.owned === 4 && fogo.total === 4 &&
    !gal.complete && gal.owned === 1 && gal.total === 4);
  check('titulos: so o do conjunto completo',
    JSON.stringify(view.titles) === JSON.stringify(['Coração de Fogo']),
    view.titles.join(','));
  check('shopView: seasonal/offer/bonus/achievementSkins no formato',
    view.seasonal.skin === 'temporada_solsticio' &&
    view.seasonal.endsAt === '2027-01-31T23:59:59-03:00' &&
    typeof view.seasonal.available === 'boolean' &&
    view.offer.skin && view.firstPurchaseBonusAvailable === false &&
    view.achievementSkins.length === 6 &&
    view.achievementSkins.every(a2 => 'skin' in a2 && 'owned' in a2 &&
      'progress' in a2 && 'target' in a2 && 'label' in a2));
  collector.shopState.lastFirstPurchaseDay = '2000-01-01';
  check('bonus 1a compra: disponivel em dia novo',
    srv.shopView(collector).firstPurchaseBonusAvailable === true);
  // progresso limitado a meta
  const pro = makePlayer({ id: 'p_pro', name: 'Pro', token: 't-p', extra: {
    points: 1500,
    stats: { w: 30, d: 0, l: 0, gf: 99, ga: 0, streak: 9, bestStreak: 9, peakPoints: 1500 },
  } });
  srv.normalizePlayer(pro);
  const pv = srv.shopView(pro);
  check('achievementSkins: progresso limitado a meta + posse concedida',
    pv.achievementSkins.find(a2 => a2.skin === 'conq_vitorias').progress === 10 &&
    pv.achievementSkins.every(a2 => a2.owned) === true &&
    pv.achievementSkins.find(a2 => a2.skin === 'conq_diamante').owned === true);
}

// ---------- integracao: prazo vigente ----------
async function integrationTests() {
  console.log('INTEGRACAO: compra/oferta/cashback/presente/perfil (prazo vigente)');
  const port = await freePort();
  const dataFile = path.join(tmpDir, 'ranked.json');
  writeDb(dataFile, [
    makePlayer({ id: 'p_buyer', name: 'Buyer', token: 'tok-buyer', extra: {
      coins: 10000, diamonds: 1000, friends: ['p_friend'] } }),
    makePlayer({ id: 'p_friend', name: 'Friend', token: 'tok-friend' }),
    makePlayer({ id: 'p_stranger', name: 'Stranger', token: 'tok-stranger' }),
    makePlayer({ id: 'p_poor', name: 'Poor', token: 'tok-poor', extra: {
      coins: 0, diamonds: 10, friends: ['p_friend'] } }),
    makePlayer({ id: 'p_achiever', name: 'Achiever', token: 'tok-ach', extra: {
      points: 1020,
      stats: { w: 10, d: 5, l: 10, gf: 50, ga: 40, streak: 5, bestStreak: 5, peakPoints: 1020 },
      history: [
        ...Array.from({ length: 10 }, (_, i) => ({ matchId: 'seed_w' + i, oppId: 'p_x', oppName: 'X', oppRankName: 'Bronze', score: [5, 0], result: 'win', at: Date.now() - 86400000, before: 0, delta: 0, after: 0, reason: 'time' })),
        ...Array.from({ length: 5 }, (_, i) => ({ matchId: 'seed_d' + i, oppId: 'p_x', oppName: 'X', oppRankName: 'Bronze', score: [0, 0], result: 'draw', at: Date.now() - 86400000, before: 0, delta: 0, after: 0, reason: 'time' })),
        ...Array.from({ length: 10 }, (_, i) => ({ matchId: 'seed_l' + i, oppId: 'p_x', oppName: 'X', oppRankName: 'Bronze', score: [0, 4], result: 'loss', at: Date.now() - 86400000, before: 0, delta: 0, after: 0, reason: 'time' })),
      ],
      skinsOwned: ['neon', 'classicoazul', 'fogo', 'lava', 'fenix', 'sol'],
    } }),
  ], { audit: [{ playerId: 'p_achiever', matchId: 'seed', before: 0,
      after: 1020, delta: 1020, reason: 'time',
      at: Date.now() - 86400000, origin: 'match' }] });
  const srv = await startServer(port, dataFile);
  const clients = [];
  try {
    const buyer = await authSeeded(port, 'p_buyer', 'tok-buyer', 'Buyer');
    clients.push(buyer);
    const bp = buyer.auth.profile;
    check('auth_ok minClientVersion=211 + profile.shop completo',
      buyer.auth.minClientVersion === 211 && bp.shop &&
      bp.shop.offer.skin && bp.shop.seasonal.skin === 'temporada_solsticio' &&
      bp.shop.seasonal.available === true &&
      bp.shop.firstPurchaseBonusAvailable === true &&
      Array.isArray(bp.shop.titles) && bp.shop.sets.length === 4 &&
      bp.shop.achievementSkins.length === 6);
    check('campos antigos do profile preservados',
      bp.coins === 10000 && bp.diamonds === 1000 &&
      bp.skinsOwned.includes('neon') && bp.equippedSkin === 'neon' &&
      bp.missions && bp.daily && bp.event === null);

    // fila exige 211
    const old = await authSeeded(port, 'p_stranger', 'tok-stranger', 'Stranger', 210);
    clients.push(old);
    let r = await ask(old, { t: 'rank_queue', action: 'join', clientVersion: 210 },
      m => m.t === 'rank_error' || m.t === 'rank_queue_state');
    check('fila com cliente 210 = outdated_client',
      r.t === 'rank_error' && r.code === 'outdated_client');

    // conquista concedida no auth/perfil + titulo de conjunto
    const ach = await authSeeded(port, 'p_achiever', 'tok-ach', 'Achiever');
    clients.push(ach);
    const ap = ach.auth.profile;
    check('auth concede todas as 6 skins de conquista batidas',
      ['conq_vitorias', 'conq_gols', 'conq_ouro', 'conq_diamante',
       'conq_sequencia', 'conq_partidas']
        .every(id => ap.skinsOwned.includes(id)), ap.skinsOwned.join(','));
    check('profile.shop.titles/sets do colecionador de fogo',
      ap.shop.titles.includes('Coração de Fogo') &&
      ap.shop.sets.find(s => s.id === 'fogo').complete === true);
    r = await ask(ach, { t: 'rank_equip_skin', skin: 'conq_diamante' }, isWalletOrError);
    check('equipar skin de conquista possuida funciona',
      r.t === 'rank_wallet' && r.profile.equippedSkin === 'conq_diamante');

    // compra da oferta: desconto + cashback 1a compra
    const offer = bp.shop.offer;
    const balBefore = { coins: bp.coins, diamonds: bp.diamonds };
    r = await ask(buyer, { t: 'rank_buy_skin', skin: offer.skin }, isWalletOrError);
    const expCashback = offer.currency === 'diamonds'
      ? offer.price * 5 : Math.floor(offer.price * 0.2);
    check('comprar oferta cobra preco com desconto e equipa',
      r.t === 'rank_wallet' && r.pricePaid === offer.price &&
      r.currency === offer.currency &&
      r.purchase.discountPct === 30 && r.purchase.basePrice === offer.basePrice &&
      r.profile.equippedSkin === offer.skin &&
      r.profile[offer.currency] === balBefore[offer.currency] - offer.price +
        (offer.currency === 'coins' ? expCashback : 0),
      JSON.stringify(r.purchase));
    check('cashback 1a compra creditado em coins + bonus consumido',
      r.cashback === expCashback && r.purchase.cashbackCoins === expCashback &&
      r.purchase.firstPurchaseBonus === true &&
      r.profile.shop.firstPurchaseBonusAvailable === false &&
      (offer.currency === 'diamonds'
        ? r.profile.coins === balBefore.coins + expCashback : true));

    // 2a compra no dia: preco base, sem cashback (compra normal)
    const normalSkin = ['branco', 'preto', 'verde', 'roxo']
      .find(id => id !== offer.skin);
    const normalPrice = { branco: 300, preto: 350, verde: 300, roxo: 450 }[normalSkin];
    const coinsBefore2 = r.profile.coins;
    r = await ask(buyer, { t: 'rank_buy_skin', skin: normalSkin }, isWalletOrError);
    check('compra normal preservada: preco base, equipa, cashback 0 (1x/dia)',
      r.t === 'rank_wallet' && r.pricePaid === normalPrice &&
      r.currency === 'coins' && r.cashback === 0 &&
      r.purchase.firstPurchaseBonus === false &&
      r.profile.coins === coinsBefore2 - normalPrice &&
      r.profile.equippedSkin === normalSkin);

    // erros de compra
    r = await ask(buyer, { t: 'rank_buy_skin', skin: 'conq_gols' }, isWalletOrError);
    check('comprar conquista = skin_achievement_only',
      r.t === 'rank_error' && r.code === 'skin_achievement_only');
    r = await ask(buyer, { t: 'rank_buy_skin', skin: 'mestre' }, isWalletOrError);
    check('comprar mestre = skin_master_only (preservado)',
      r.t === 'rank_error' && r.code === 'skin_master_only');
    r = await ask(buyer, { t: 'rank_buy_skin', skin: normalSkin }, isWalletOrError);
    check('comprar ja possuida = skin_owned',
      r.t === 'rank_error' && r.code === 'skin_owned');
    const poor = await authSeeded(port, 'p_poor', 'tok-poor', 'Poor');
    clients.push(poor);
    r = await ask(poor, { t: 'rank_buy_skin', skin: 'eclipse' }, isWalletOrError);
    check('sem saldo = insufficient (preservado)',
      r.t === 'rank_error' && r.code === 'insufficient');

    // limitada dentro do prazo: compra normal
    const diaBefore = (await ask(buyer, { t: 'rank_wallet' }, isWalletOrError)).profile.diamonds;
    r = await ask(buyer, { t: 'rank_buy_skin', skin: 'temporada_solsticio' }, isWalletOrError);
    const seasonalPrice = offer.skin === 'temporada_solsticio' ? offer.price : 120;
    check('limitada dentro do prazo compravel por 120 diamantes',
      r.t === 'rank_wallet' && r.pricePaid === seasonalPrice &&
      r.profile.diamonds === diaBefore - seasonalPrice &&
      r.profile.shop.seasonal.owned === true);

    // presente: sucesso + idempotencia
    const friend = await authSeeded(port, 'p_friend', 'tok-friend', 'Friend');
    clients.push(friend);
    const buyerDia = (await ask(buyer, { t: 'rank_wallet' }, isWalletOrError)).profile.diamonds;
    r = await ask(buyer, { t: 'rank_gift_skin', skin: 'pirata',
      friendId: 'p_friend', reqId: 'gift-1' }, isGiftOrError);
    check('presente sucesso: debita base 40d, profile do presenteador',
      r.t === 'rank_gift_ok' && r.duplicate === false &&
      r.pricePaid === 40 && r.currency === 'diamonds' &&
      r.profile.diamonds === buyerDia - 40);
    const notice = await friend.waitFor(m => m.t === 'rank_gift_received', 3000)
      .catch(() => null);
    check('amigo online avisado e ja possui a skin',
      !!notice && notice.skin === 'pirata' &&
      notice.profile.skinsOwned.includes('pirata'));
    r = await ask(buyer, { t: 'rank_gift_skin', skin: 'pirata',
      friendId: 'p_friend', reqId: 'gift-1' }, isGiftOrError);
    check('presente mesmo reqId = duplicado, sem debitar de novo',
      r.t === 'rank_gift_ok' && r.duplicate === true &&
      r.profile.diamonds === buyerDia - 40);
    // presente da limitada dentro do prazo
    r = await ask(buyer, { t: 'rank_gift_skin', skin: 'temporada_solsticio',
      friendId: 'p_friend', reqId: 'gift-2' }, isGiftOrError);
    check('presente da limitada dentro do prazo ok (120d)',
      r.t === 'rank_gift_ok' && r.pricePaid === 120 &&
      r.profile.diamonds === buyerDia - 160);

    // erros de presente
    r = await ask(buyer, { t: 'rank_gift_skin', skin: 'pirata',
      friendId: 'p_friend', reqId: 'gift-3' }, isGiftOrError);
    check('presente amigo ja possui = skin_owned',
      r.t === 'rank_error' && r.code === 'skin_owned');
    r = await ask(buyer, { t: 'rank_gift_skin', skin: 'robo',
      friendId: 'p_stranger', reqId: 'gift-4' }, isGiftOrError);
    check('presente nao amigo = not_friend',
      r.t === 'rank_error' && r.code === 'not_friend');
    r = await ask(poor, { t: 'rank_gift_skin', skin: 'robo',
      friendId: 'p_friend', reqId: 'gift-poor' }, isGiftOrError);
    check('presente sem saldo = insufficient',
      r.t === 'rank_error' && r.code === 'insufficient');
    r = await ask(buyer, { t: 'rank_gift_skin', skin: 'branco',
      friendId: 'p_friend', reqId: 'gift-5' }, isGiftOrError);
    check('presente skin de moedas = skin_not_giftable',
      r.t === 'rank_error' && r.code === 'skin_not_giftable');
    r = await ask(buyer, { t: 'rank_gift_skin', skin: 'conq_ouro',
      friendId: 'p_friend', reqId: 'gift-6' }, isGiftOrError);
    check('presente conquista = skin_not_giftable',
      r.t === 'rank_error' && r.code === 'skin_not_giftable');
    r = await ask(buyer, { t: 'rank_gift_skin', skin: 'mestre',
      friendId: 'p_friend', reqId: 'gift-7' }, isGiftOrError);
    check('presente mestre = skin_not_giftable',
      r.t === 'rank_error' && r.code === 'skin_not_giftable');
    r = await ask(buyer, { t: 'rank_gift_skin', skin: 'robo',
      friendId: 'p_friend' }, isGiftOrError);
    check('presente sem reqId = invalid_req',
      r.t === 'rank_error' && r.code === 'invalid_req');

    // auditoria persistida
    await sleep(200);
    const saved = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
    const purchases = (saved.shopAudit || []).filter(e => e.type === 'purchase');
    const gifts = (saved.shopAudit || []).filter(e => e.type === 'gift');
    check('shopAudit registra compras (c/ cashback) e presentes',
      purchases.length >= 3 && purchases[0].cashbackCoins === expCashback &&
      gifts.length === 2 && gifts[0].reqId === 'gift-1' &&
      saved.players.p_friend.skinsOwned.includes('pirata') &&
      saved.players.p_friend.skinsOwned.includes('temporada_solsticio'));
  } finally {
    for (const c of clients) c.close();
    srv.kill('SIGTERM');
    await sleep(300);
  }
}

// ---------- integracao: prazo da limitada vencido ----------
async function expiredTests() {
  console.log('INTEGRACAO: limitada apos o prazo (compra/presente bloqueados, posse mantida)');
  const port = await freePort();
  const dataFile = path.join(tmpDir, 'expired.json');
  writeDb(dataFile, [
    makePlayer({ id: 'p_owner', name: 'Owner', token: 'tok-owner', extra: {
      diamonds: 1000, friends: ['p_pal'],
      skinsOwned: ['neon', 'classicoazul', 'temporada_solsticio'] } }),
    makePlayer({ id: 'p_pal', name: 'Pal', token: 'tok-pal' }),
  ]);
  const srv = await startServer(port, dataFile,
    { SHOP_SEASONAL_ENDS_AT: '2020-01-31T23:59:59-03:00' });
  const clients = [];
  try {
    const owner = await authSeeded(port, 'p_owner', 'tok-owner', 'Owner');
    clients.push(owner);
    check('seasonal.available=false apos o prazo, posse mantida',
      owner.auth.profile.shop.seasonal.available === false &&
      owner.auth.profile.shop.seasonal.owned === true &&
      owner.auth.profile.skinsOwned.includes('temporada_solsticio'));
    let r = await ask(owner, { t: 'rank_equip_skin', skin: 'temporada_solsticio' },
      isWalletOrError);
    check('equipar limitada apos o prazo segue valendo',
      r.t === 'rank_wallet' && r.profile.equippedSkin === 'temporada_solsticio');
    const pal = await authSeeded(port, 'p_pal', 'tok-pal', 'Pal');
    clients.push(pal);
    r = await ask(pal, { t: 'rank_buy_skin', skin: 'temporada_solsticio' },
      isWalletOrError);
    check('comprar limitada apos o prazo = skin_seasonal_expired',
      r.t === 'rank_error' && r.code === 'skin_seasonal_expired');
    r = await ask(owner, { t: 'rank_gift_skin', skin: 'temporada_solsticio',
      friendId: 'p_pal', reqId: 'gift-exp' }, isGiftOrError);
    check('presentear limitada apos o prazo = skin_seasonal_expired',
      r.t === 'rank_error' && r.code === 'skin_seasonal_expired');
  } finally {
    for (const c of clients) c.close();
    srv.kill('SIGTERM');
    await sleep(300);
  }
}

(async () => {
  unitTests();
  await integrationTests();
  await expiredTests();
  console.log('\nRESULTADO: ' + passed + ' passaram, ' + failed + ' falharam');
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error('ERRO:', e); process.exit(1); });
