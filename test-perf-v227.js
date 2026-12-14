// v2.27 performance: coalescencia rooms/save, heartbeat,
// frame WS unico, kick_reject, cache sortedPlayers, health.
// Uso: node test-perf-v227.js
'use strict';
const fs = require('fs'), os = require('os'), path = require('path');
const http = require('http'), net = require('net'), crypto = require('crypto');
const { spawn } = require('child_process');
let passed = 0, failed = 0;
function check(name, cond, extra) {
  if (cond) { passed++; console.log('  PASS ' + name + (extra ? ' — ' + extra : '')); }
  else { failed++; console.log('  FAIL ' + name + (extra ? ' — ' + extra : '')); }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'x1-perf227-'));

// ---------- unitario (processo proprio, arquivo temporario) ----------
async function unitTests() {
  console.log('UNITARIO');
  const dataFile = path.join(tmpDir, 'unit.json');
  process.env.RANKED_DATA_FILE = dataFile;
  process.env.SAVE_COALESCE_MS = '150';
  delete require.cache[require.resolve('./server.js')];
  const S = require('./server.js');

  // wsFrame: cabecalhos 2/4/10 bytes, frame reutilizavel
  const f1 = S.wsFrame(Buffer.from('oi'));
  check('wsFrame curto', f1[0] === 0x81 && f1[1] === 2 && f1.length === 4);
  const f2 = S.wsFrame(Buffer.alloc(200));
  check('wsFrame medio', f2[1] === 126 && f2.readUInt16BE(2) === 200 && f2.length === 204);
  const f3 = S.wsFrame(Buffer.alloc(70000));
  check('wsFrame grande', f3[1] === 127 && Number(f3.readBigUInt64BE(2)) === 70000);

  // sortedPlayers: cache + invalidacao (mesma ordenacao/desempate)
  const mk = (id, points, w, l, at) => ({ id, name: id, points,
    pointsReachedAt: at, createdAt: at,
    stats: { w, d: 0, l, gf: 0, ga: 0, streak: 0, bestStreak: 0, peakPoints: points } });
  const db = S.rankedDb();
  db.players = { a: mk('a', 100, 5, 1, 10), b: mk('b', 100, 7, 2, 20),
                 c: mk('c', 300, 1, 9, 30) };
  S.invalidateSortedPlayers();
  const s1 = S.sortedPlayers();
  check('sorted ordem pontos/vitorias', s1.map(p => p.id).join('') === 'cba',
    s1.map(p => p.id).join(','));
  check('sorted cache identidade', S.sortedPlayers() === s1);
  check('positionOf via cache', S.positionOf('b') === 2 && S.positionOf('zz') === null);
  db.players.a.points = 500;
  check('sem invalidar, cache segura', S.sortedPlayers()[0].id === 'c');
  S.invalidateSortedPlayers();
  check('invalidado, nova ordem', S.sortedPlayers()[0].id === 'a');

  // save cosmetico coalescido: rajada = 1 escrita apos a janela
  db.players.a.name = 'NomeCoalescido';
  for (let i = 0; i < 20; i++) S.scheduleSaveRankedDb();
  check('save dirty agendado', S.perfState().saveDirty === true);
  await sleep(40);
  check('arquivo ainda nao escrito na janela', !fs.existsSync(dataFile));
  await sleep(300);
  const saved = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
  check('save coalescido gravou', saved.players.a.name === 'NomeCoalescido');
  check('save nao esta mais dirty', S.perfState().saveDirty === false);
  const bakAt1 = S.perfState().lastBakAt;
  check('.bak rotacionou na 1a escrita', bakAt1 > 0);
  // segunda escrita dentro de 1 min nao rotaciona de novo
  const bak1Before = fs.existsSync(dataFile + '.bak1')
    ? fs.readFileSync(dataFile + '.bak1', 'utf8') : null;
  db.players.a.name = 'SegundaEscrita';
  S.scheduleSaveRankedDb();
  await sleep(300);
  const saved2 = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
  check('segunda escrita gravou', saved2.players.a.name === 'SegundaEscrita');
  check('.bak nao rotaciona <1min', S.perfState().lastBakAt === bakAt1 &&
    (bak1Before === null ||
     fs.readFileSync(dataFile + '.bak1', 'utf8') === bak1Before));
  // flush sincrono (caminho SIGTERM) grava na hora
  db.players.a.name = 'FlushSync';
  S.scheduleSaveRankedDb();
  S.flushSaveRankedDbSync();
  check('flush sincrono imediato',
    JSON.parse(fs.readFileSync(dataFile, 'utf8')).players.a.name === 'FlushSync');

  // kick_reject imediato, snapshot corretivo coalescido ~10/s
  const writes = [];
  const fakeSock = () => ({ destroyed: false, writableLength: 0,
    write(b) { writes.push(Buffer.from(b)); } });
  const m = new S.Match({ gone: false, socket: fakeSock() },
                        { gone: false, socket: fakeSock() });
  clearInterval(m.timer);
  let states = 0;
  m.broadcast = o => { if (o.t === 'state') states++; };
  for (let i = 0; i < 20; i++)
    m.applyKickClaim(0, { power: 999, id: i + 1 }); // poder invalido = reject
  const rejects = writes.filter(w => w.includes('kick_reject')).length;
  check('kick_reject imediato x20', rejects === 20, 'rejects=' + rejects);
  check('snapshot corretivo coalescido (1 na rajada)', states === 1,
    'states=' + states);
  await sleep(130);
  m.applyKickClaim(0, { power: 999, id: 99 });
  check('snapshot corretivo volta apos 100ms', states === 2, 'states=' + states);

  // healthBody: Buffer reaproveitado sem mudanca de contadores
  check('healthBody cache identidade', S.healthBody() === S.healthBody());

  // broadcastState sem cliente vivo nao monta payload
  const m2 = new S.Match({ gone: true, socket: fakeSock() },
                         { gone: true, socket: fakeSock() });
  clearInterval(m2.timer);
  let called = 0;
  m2.broadcast = () => { called++; };
  m2.broadcastState();
  check('broadcastState pulado sem vivo', called === 0);
  const m3 = new S.Match({ gone: true }, { gone: true }); // fake sem socket
  clearInterval(m3.timer);
  m3.broadcast = () => { called++; };
  m3.broadcastState();
  check('broadcastState fake sem socket (compat teste)', called === 1);
}

// ---------- integracao (servidor real, arquivo temporario) ----------
class Client {
  constructor(port, name, opts = {}) {
    this.port = port; this.name = name; this.msgs = []; this.waiters = [];
    this.autoPong = opts.autoPong !== false; this.pings = 0; this.closed = false;
  }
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
          const opcode = buf[0] & 0x0f;
          let len = buf[1] & 0x7f, off = 2;
          if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
          else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); off = 10; }
          if (buf.length < off + len) return;
          const payload = buf.subarray(off, off + len);
          buf = buf.subarray(off + len);
          if (opcode === 0x9) { // ping do servidor
            this.pings++;
            if (this.autoPong) this.sendRaw(0xa, Buffer.alloc(0));
            continue;
          }
          if (opcode !== 0x1) continue;
          let msg; try { msg = JSON.parse(payload.toString('utf8')); } catch (e) { continue; }
          this.msgs.push(msg);
          this.waiters = this.waiters.filter(w => !w(msg));
        }
      });
      sock.on('close', () => { this.closed = true; });
      sock.on('error', () => { this.closed = true; });
    });
  }
  sendRaw(opcode, payload) {
    const mask = crypto.randomBytes(4);
    let head;
    if (payload.length < 126) { head = Buffer.alloc(2); head[1] = 0x80 | payload.length; }
    else { head = Buffer.alloc(4); head[1] = 0x80 | 126; head.writeUInt16BE(payload.length, 2); }
    head[0] = 0x80 | opcode;
    const masked = Buffer.from(payload);
    for (let i = 0; i < masked.length; i++) masked[i] ^= mask[i & 3];
    try { this.sock.write(Buffer.concat([head, mask, masked])); } catch (e) {}
  }
  send(obj) { this.sendRaw(0x1, Buffer.from(JSON.stringify(obj))); }
  waitFor(pred, timeout = 6000) {
    const found = this.msgs.find(pred);
    if (found) return Promise.resolve(found);
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(this.name + ': timeout')), timeout);
      this.waiters.push(m => { if (pred(m)) { clearTimeout(t); resolve(m); return true; } return false; });
    });
  }
  roomsMsgs() { return this.msgs.filter(m => m.t === 'rooms'); }
  clear() { this.msgs = []; }
  close() { try { this.sock.destroy(); } catch (e) {} }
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
function freePort() {
  return new Promise(resolve => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
}

async function integrationTests() {
  console.log('INTEGRACAO');
  const port = await freePort();
  const dataFile = path.join(tmpDir, 'ranked.json');
  const srv = spawn('node', ['server.js'], { cwd: __dirname,
    env: { ...process.env, PORT: String(port), RANKED_DATA_FILE: dataFile,
      HEARTBEAT_PING_MS: '100', HEARTBEAT_TIMEOUT_MS: '450',
      ROOMS_COALESCE_MS: '300', SAVE_COALESCE_MS: '1000',
      RECONNECT_GRACE_MS: '60000' },
    stdio: ['ignore', 'pipe', 'pipe'] });
  let srvErr = ''; srv.stderr.on('data', d => srvErr += d);
  const clients = [];
  const mkClient = async (name, opts) => {
    const c = new Client(port, name, opts); await c.connect(); clients.push(c); return c;
  };
  try {
    for (let i = 0; i < 50; i++) {
      try { const h = await httpGet(port, '/health'); if (h.status === 200) break; }
      catch (e) {}
      await sleep(120);
    }
    // health cache 1s + paginas pre-montadas
    const h1 = JSON.parse((await httpGet(port, '/health')).body);
    check('health ok rooms=0', h1.ok === true && h1.rooms === 0);
    const home = await httpGet(port, '/');
    check('pagina inicial pre-montada', home.status === 200 &&
      home.body.includes('X1') && /max-age=300/.test(home.headers['cache-control'] || '') &&
      Number(home.headers['content-length']) === Buffer.byteLength(home.body));

    // broadcastRooms coalescido: rajada de 6 salas
    const observer = await mkClient('Observer');
    observer.send({ t: 'hello', name: 'Observer' });
    await observer.waitFor(m => m.t === 'rooms');
    const creators = [];
    for (let i = 0; i < 6; i++) creators.push(await mkClient('Criador' + i));
    // health cache 1s + assinatura: contador nunca mente
    await httpGet(port, '/health'); // aquece o cache (rooms=0)
    creators[0].send({ t: 'create_room', visibility: 'public', name: 'Criador0' });
    await creators[0].waitFor(m => m.t === 'room');
    const hFresh = JSON.parse((await httpGet(port, '/health')).body);
    check('health reflete mudanca na hora (assinatura)', hFresh.rooms === 1,
      'rooms=' + hFresh.rooms);
    creators[0].send({ t: 'close_room' });
    await sleep(450); // drena flush trailing da lista
    observer.clear();
    for (let i = 0; i < 6; i++)
      creators[i].send({ t: 'create_room', visibility: 'public', name: 'Criador' + i });
    await sleep(700);
    const burst = observer.roomsMsgs();
    const lastList = burst[burst.length - 1];
    check('rooms coalescido na rajada (<=3 msgs)', burst.length >= 1 && burst.length <= 3,
      'msgs=' + burst.length);
    check('lista final com 6 salas', !!lastList && lastList.rooms.length === 6,
      lastList && ('rooms=' + lastList.rooms.length));

    // hello responde direto, mesmo dentro da janela de coalescencia
    creators[0].send({ t: 'close_room' }); // dispara broadcastRooms
    const t0 = Date.now();
    const helloClient = await mkClient('HelloDireto');
    helloClient.send({ t: 'hello', name: 'HelloDireto' });
    const helloRooms = await helloClient.waitFor(m => m.t === 'rooms', 2000);
    check('hello direto sem esperar janela', Date.now() - t0 < 900 &&
      helloRooms.rooms.length === 5,
      'ms=' + (Date.now() - t0) + ' rooms=' + helloRooms.rooms.length);

    // disconnect sem sala nao broadcast
    await sleep(450); // drena trailing
    observer.clear();
    const ghost = await mkClient('Ghost');
    ghost.send({ t: 'hello', name: 'Ghost' });
    await ghost.waitFor(m => m.t === 'rooms');
    ghost.close();
    await sleep(500);
    check('disconnect sem sala: sem broadcast rooms',
      observer.roomsMsgs().length === 0,
      'msgs=' + observer.roomsMsgs().length);

    // heartbeat: silencioso cai, pong sobrevive, ping de app sobrevive
    const silent = await mkClient('Silent', { autoPong: false });
    const ponger = await mkClient('Ponger', { autoPong: true });
    const appPinger = await mkClient('AppPinger', { autoPong: false });
    const appIv = setInterval(() =>
      appPinger.send({ t: 'ping', ts: Date.now() }), 100);
    await sleep(1400);
    clearInterval(appIv);
    check('heartbeat derruba silencioso', silent.closed === true);
    check('heartbeat mantem quem responde pong',
      ponger.closed === false && ponger.pings >= 3, 'pings=' + ponger.pings);
    check('heartbeat mantem ping de aplicacao', appPinger.closed === false);

    // heartbeat em sala: cai na graca (parceiro ve connected=false)
    const host = await mkClient('HostHb', { autoPong: true });
    host.send({ t: 'create_room', visibility: 'public', name: 'HostHb' });
    const hostRoom = await host.waitFor(m => m.t === 'room');
    const guest = await mkClient('GuestHb', { autoPong: true });
    guest.send({ t: 'join_room', roomId: hostRoom.room.id, name: 'GuestHb' });
    await guest.waitFor(m => m.t === 'room' && m.room.players[1]);
    guest.clear();
    host.autoPong = false; // para de responder: servidor termina
    const graceView = await guest.waitFor(m => m.t === 'room' &&
      m.room.players[0] && m.room.players[0].connected === false, 4000);
    for (let i = 0; i < 20 && !host.closed; i++) await sleep(50);
    check('terminate cai na graca de reconexao', !!graceView && host.closed);

    // save: conta nova critica sincrona; nome cosmetico coalescido;
    // SIGTERM flush grava o pendente
    const acc = await mkClient('ContaPerf');
    acc.send({ t: 'rank_auth', name: 'ContaPerf', clientVersion: 212 });
    const authOk = await acc.waitFor(m => m.t === 'rank_auth_ok');
    const pid = authOk.playerId;
    const fileNow = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
    check('conta nova persistida sincrono (critico)',
      !!fileNow.players[pid] && fileNow.players[pid].name === 'ContaPerf');
    acc.clear();
    acc.send({ t: 'rank_name', name: 'NomeNovoPerf' });
    await acc.waitFor(m => m.t === 'rank_profile');
    const fileMid = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
    check('nome cosmetico ainda coalescendo (<1s)',
      fileMid.players[pid].name === 'ContaPerf',
      'arquivo=' + fileMid.players[pid].name);
    srv.kill('SIGTERM');
    await new Promise(r => srv.on('exit', r));
    const fileEnd = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
    check('SIGTERM flush gravou cosmetico pendente',
      fileEnd.players[pid].name === 'NomeNovoPerf',
      'arquivo=' + fileEnd.players[pid].name);
  } finally {
    for (const c of clients) c.close();
    try { srv.kill('SIGKILL'); } catch (e) {}
    if (srvErr) console.log('srv stderr:', srvErr.slice(0, 400));
  }
}

(async () => {
  await unitTests();
  await integrationTests();
  console.log('perf v2.27: ' + passed + ' PASS, ' + failed + ' FAIL');
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
