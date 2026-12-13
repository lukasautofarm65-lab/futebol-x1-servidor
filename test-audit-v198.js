// Regressao auditoria v1.98 (correcoes controladas S1/S2/S3):
// (a) disputa simultanea: 2 claims opostos = 1 kick; toque apos
//     a janela de 70ms funciona (interceptacao)
// (b) parar inputs no meio: jogador para/desarma, socket vivo
// (c) sala com graca de reconexao nao e destruida pela varredura
// (d) fragmentacao WS acima do teto derruba; fragmento pequeno
//     legitimo aceito; ping limitado; dados apos close ignorados
// (e) disputa corpo a corpo/canto sem penetracao final no state
// Uso: node test-audit-v198.js
'use strict';
const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const net = require('net');
const PORT = 18198;
let passed = 0, failed = 0;
function check(name, cond, extra) {
  if (cond) { passed++; console.log('  OK  ' + name + (extra ? ' — ' + extra : '')); }
  else { failed++; console.log('  FALHA ' + name + (extra ? ' — ' + extra : '')); }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
class Client {
  constructor(name) { this.name = name; this.msgs = []; this.waiters = [];
    this.seq = 0; this.pongs = 0; this.sockClosed = false; }
  connect() {
    return new Promise((resolve, reject) => {
      const key = crypto.randomBytes(16).toString('base64');
      const sock = net.connect(PORT, '127.0.0.1', () => {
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
          if (opcode === 0x0a) { this.pongs++; continue; }
          if (opcode !== 0x1) continue;
          let m; try { m = JSON.parse(payload.toString('utf8')); } catch (e) { continue; }
          this.msgs.push(m);
          this.waiters = this.waiters.filter(w => !w(m));
        }
      });
      sock.on('close', () => { this.sockClosed = true; });
      sock.on('error', () => { this.sockClosed = true; });
    });
  }
  frame(opcode, payload, fin = true) {
    const mask = crypto.randomBytes(4);
    let head;
    if (payload.length < 126) { head = Buffer.alloc(2); head[1] = 0x80 | payload.length; }
    else if (payload.length < 65536) { head = Buffer.alloc(4); head[1] = 0x80 | 126; head.writeUInt16BE(payload.length, 2); }
    else { head = Buffer.alloc(10); head[1] = 0x80 | 127; head.writeBigUInt64BE(BigInt(payload.length), 2); }
    head[0] = (fin ? 0x80 : 0) | opcode;
    const masked = Buffer.from(payload);
    for (let i = 0; i < masked.length; i++) masked[i] ^= mask[i & 3];
    return Buffer.concat([head, mask, masked]);
  }
  sendRaw(opcode, payload, fin = true) { this.sock.write(this.frame(opcode, payload, fin)); }
  send(obj) { this.sendRaw(0x1, Buffer.from(JSON.stringify(obj))); }
  input(x, y, extra = {}) {
    this.send({ t: 'input', seq: ++this.seq, x, y, kick: false, pass: false,
                kh: false, ph: false, kp: 0, pp: 0, ...extra });
  }
  waitFor(pred, timeout = 6000) {
    const found = this.msgs.find(pred);
    if (found) return Promise.resolve(found);
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(this.name + ': timeout')), timeout);
      this.waiters.push(m => { if (pred(m)) { clearTimeout(t); resolve(m); return true; } return false; });
    });
  }
  lastState() { return [...this.msgs].reverse().find(m => m.t === 'state'); }
  kicks() { return this.msgs.filter(m => m.t === 'kick'); }
  close() { try { this.sock.destroy(); } catch (e) {} }
}
function health() {
  return new Promise((resolve, reject) => {
    http.get('http://127.0.0.1:' + PORT + '/health', res => {
      let s = ''; res.on('data', c => s += c);
      res.on('end', () => { try { resolve(JSON.parse(s)); } catch (e) { reject(e); } });
    }).on('error', reject);
  });
}
async function startMatch(aName, bName) {
  const A = new Client(aName), B = new Client(bName);
  await A.connect(); await B.connect();
  A.send({ t: 'hello', name: aName }); B.send({ t: 'hello', name: bName });
  A.send({ t: 'create_room', visibility: 'private', name: aName });
  const room = await A.waitFor(m => m.t === 'room');
  B.send({ t: 'join_code', code: room.room.code, name: bName });
  await B.waitFor(m => m.t === 'room');
  A.send({ t: 'start_match' });
  await A.waitFor(m => m.t === 'matched');
  await B.waitFor(m => m.t === 'matched');
  await sleep(250);
  return { A, B, code: room.room.code };
}
async function cleanup(...clients) {
  for (const c of clients) { try { c.send({ t: 'leave_room' }); } catch (e) {} }
  await sleep(150);
  for (const c of clients) c.close();
  await sleep(150);
}
function rssKB(pid) {
  try {
    const m = fs.readFileSync('/proc/' + pid + '/status', 'utf8').match(/VmRSS:\s+(\d+)/);
    return m ? Number(m[1]) : -1;
  } catch (e) { return -1; }
}

async function main() {
  const srv = spawn('node', ['server.js'], { cwd: __dirname,
    env: { ...process.env, PORT: String(PORT), SWEEP_MS: '200',
           RECONNECT_GRACE_MS: '2500' }, stdio: 'ignore' });
  await sleep(600);
  try {
    // ---------- (a) disputa simultanea ----------
    console.log('(a) disputa simultanea de claims');
    {
      const { A, B } = await startMatch('Alice', 'Bob');
      const st = A.lastState(), ball = st.ball;
      // fotos plausiveis dos dois lados, mesmo instante
      A.send({ t: 'kick_fire', power: 640, eff: 640, tr: 0, id: 1,
               bx: ball.x, by: ball.y, bvx: 620, bvy: 0,
               px: ball.x - 50, py: ball.y, ax: 1, ay: 0 });
      B.send({ t: 'kick_fire', power: 640, eff: 640, tr: 0, id: 1,
               bx: ball.x, by: ball.y, bvx: -620, bvy: 0,
               px: ball.x + 50, py: ball.y, ax: -1, ay: 0 });
      await sleep(300);
      const k1 = A.kicks();
      check('dois claims simultaneos = exatamente 1 kick', k1.length === 1,
        'kicks=' + k1.length + (k1[0] ? ' lado=' + k1[0].side : ''));
      // segundo toque apos a janela (interceptacao do perdedor)
      const loser = k1.length ? 1 - k1[0].side : 1;
      const L = loser === 0 ? A : B;
      const st2 = A.lastState(), b2 = st2.ball;
      const dir = loser === 0 ? 1 : -1;
      L.send({ t: 'kick_fire', power: 640, eff: 640, tr: 0, id: 2,
               bx: b2.x, by: b2.y, bvx: 620 * dir, bvy: 0,
               px: b2.x - 50 * dir, py: b2.y, ax: dir, ay: 0 });
      await sleep(300);
      check('segundo toque apos a janela funciona', A.kicks().length === 2,
        'kicks=' + A.kicks().length + ' bola=' + JSON.stringify(A.lastState().ball));
      await cleanup(A, B);
    }

    // ---------- (b) input vencido ----------
    console.log('(b) parar inputs no meio da partida');
    {
      const { A, B } = await startMatch('Carol', 'Dave');
      const drive = setInterval(() => A.input(0, 1), 33); // corre p/ baixo
      await sleep(650); clearInterval(drive);
      const tStop = Date.now();
      let st = A.lastState();
      const v0 = Math.hypot(st.players[0].vx, st.players[0].vy);
      await sleep(560);
      st = A.lastState();
      const v1 = Math.hypot(st.players[0].vx, st.players[0].vy);
      const y1 = st.players[0].y;
      await sleep(700);
      st = A.lastState();
      const v2 = Math.hypot(st.players[0].vx, st.players[0].vy);
      check('jogador desacelera apos parar inputs (<=~0,56s)',
        v0 > 200 && v1 < v0 * 0.5,
        'v0=' + Math.round(v0) + ' v@560ms=' + Math.round(v1) +
        ' dt=' + (Date.now() - tStop) + 'ms');
      check('jogador para de vez e nao anda sozinho',
        v2 < 5 && Math.abs(st.players[0].y - y1) < 8,
        'v@1,26s=' + Math.round(v2) + ' dy=' + (st.players[0].y - y1).toFixed(1));
      // socket continua vivo: input novo volta a mover
      const drive2 = setInterval(() => A.input(0, -1), 33);
      await sleep(450); clearInterval(drive2);
      st = A.lastState();
      check('socket vivo apos input vencido (volta a mover)',
        st.players[0].vy < -100, 'vy=' + Math.round(st.players[0].vy));
      await cleanup(A, B);
    }

    // ---------- (e) corpo a corpo / canto ----------
    console.log('(e) disputa corpo a corpo e canto');
    {
      const { A, B } = await startMatch('Eve', 'Frank');
      const mark = A.msgs.length;
      const dA = setInterval(() => A.input(1, 0), 33);
      const dB = setInterval(() => B.input(-1, 0), 33);
      await sleep(2600); clearInterval(dA); clearInterval(dB);
      let minPB = 1e9, minBody = 1e9, n = 0;
      for (const m of A.msgs.slice(mark)) {
        if (m.t !== 'state') continue; n++;
        const [p0, p1] = m.players;
        minBody = Math.min(minBody, Math.hypot(p1.x - p0.x, p1.y - p0.y));
        minPB = Math.min(minPB,
          Math.hypot(m.ball.x - p0.x, m.ball.y - p0.y),
          Math.hypot(m.ball.x - p1.x, m.ball.y - p1.y));
      }
      check('disputa no meio: corpos >= 72-eps', minBody >= 71,
        'minCorpos=' + minBody.toFixed(2) + ' estados=' + n);
      check('disputa no meio: jogador x bola >= 53-eps', minPB >= 51.5,
        'minJogBola=' + minPB.toFixed(2));
      // os dois p/ o mesmo canto (prensa na mureta)
      const cA = setInterval(() => A.input(-0.7, 0.7), 33);
      const cB = setInterval(() => B.input(-0.7, 0.7), 33);
      await sleep(3200); clearInterval(cA); clearInterval(cB);
      await sleep(700); // input vence, freia, assenta
      const st = A.lastState(), [p0, p1] = st.players;
      const dBody = Math.hypot(p1.x - p0.x, p1.y - p0.y);
      const dPB = Math.min(Math.hypot(st.ball.x - p0.x, st.ball.y - p0.y),
                           Math.hypot(st.ball.x - p1.x, st.ball.y - p1.y));
      check('canto: corpos >= 72-eps no state final', dBody >= 71,
        'corpos=' + dBody.toFixed(2) + ' p0=' + p0.x + ',' + p0.y +
        ' p1=' + p1.x + ',' + p1.y);
      check('canto: jogador x bola >= 53-eps no state final', dPB >= 52,
        'jogBola=' + dPB.toFixed(2) + ' bola=' + st.ball.x + ',' + st.ball.y);
      await cleanup(A, B);
    }

    // ---------- (c) graca x varredura ----------
    console.log('(c) sala com graca nao e destruida pela varredura');
    {
      const h0 = await health();
      const { A, B, code } = await startMatch('Grace', 'Henry');
      A.close(); B.close(); // os dois caem juntos
      await sleep(1300); // >6 varreduras de 200ms, dentro da graca de 2,5s
      const h1 = await health();
      check('sala sobrevive a varredura durante a graca',
        h1.rooms === h0.rooms + 1 && h1.matches === h0.matches + 1,
        'salas ' + h0.rooms + '->' + h1.rooms + ' partidas ' +
        h0.matches + '->' + h1.matches);
      const A2 = new Client('Grace');
      await A2.connect();
      A2.send({ t: 'hello', name: 'Grace' });
      A2.send({ t: 'join_code', code, name: 'Grace' });
      const resumed = await A2.waitFor(m => m.t === 'matched', 3000).catch(() => null);
      check('reconexao dentro da graca retoma a partida',
        !!(resumed && resumed.resumed),
        resumed ? 'seqBase=' + resumed.seqBase : 'sem matched');
      A2.close();
      // gracas expiram -> sala some
      let h2 = await health();
      for (let i = 0; i < 40 && h2.rooms !== h0.rooms; i++) {
        await sleep(250); h2 = await health();
      }
      check('apos a graca expirar a sala e encerrada', h2.rooms === h0.rooms,
        'salas=' + h2.rooms);
    }

    // ---------- (d) fragmentacao / ping / pos-close ----------
    console.log('(d) fragmentacao WS, ping e pos-close');
    {
      const M = new Client('Mallory');
      await M.connect();
      const msg = Buffer.from(JSON.stringify({ t: 'hello', name: 'Mallory' }));
      const half = Math.floor(msg.length / 2);
      M.sendRaw(0x1, msg.subarray(0, half), false);
      M.sendRaw(0x0, msg.subarray(half), true);
      const rooms = await M.waitFor(m => m.t === 'rooms', 3000).catch(() => null);
      check('mensagem fragmentada pequena legitima aceita', !!rooms);
      // ping WS limitado (~10/s)
      for (let i = 0; i < 50; i++) M.sendRaw(0x9, Buffer.from('x'));
      await sleep(500);
      check('ping WS limitado (50 pings -> poucos pongs)',
        M.pongs >= 1 && M.pongs <= 16, 'pongs=' + M.pongs);
      M.close(); await sleep(200);

      const rssBefore = rssKB(srv.pid);
      const F = new Client('Flood');
      await F.connect();
      F.send({ t: 'hello', name: 'Flood' });
      await sleep(200);
      F.sendRaw(0x1, Buffer.alloc(60000, 0x61), false); // fragmento 1: 60KB
      await sleep(100);
      F.sendRaw(0x0, Buffer.alloc(60000, 0x61), false); // acumulado 120KB > 64KB
      await sleep(700);
      check('fragmentacao acima do teto derruba a conexao', F.sockClosed);
      const rssAfter = rssKB(srv.pid);
      check('RSS do servidor nao cresce com o flood',
        rssBefore < 0 || rssAfter - rssBefore < 20480,
        'rss ' + rssBefore + 'KB -> ' + rssAfter + 'KB');
      F.close();

      // dados apos frame de close ignorados
      const C = new Client('Closer');
      await C.connect();
      const hello = Buffer.from(JSON.stringify({ t: 'hello', name: 'Closer' }));
      C.sock.write(Buffer.concat([C.frame(0x8, Buffer.alloc(0)),
                                  C.frame(0x1, hello)]));
      await sleep(500);
      check('dados apos close ignorados (sem resposta)',
        !C.msgs.some(m => m.t === 'rooms') && C.sockClosed,
        'msgs=' + C.msgs.length + ' fechado=' + C.sockClosed);
      C.close();
    }
  } finally { srv.kill(); }
  console.log(`\n${passed} ok, ${failed} falhas`);
  process.exit(failed ? 1 : 0);
}
main().catch(e => { console.error('ERRO', e); process.exit(1); });
