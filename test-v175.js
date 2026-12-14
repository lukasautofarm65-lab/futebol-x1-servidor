// Regressao v1.75: duplo disparo claim+latch, claim exploravel,
// relogio/gol-de-ouro/fim autoritativos, retomada com estado.
// Uso: node test-v175.js
'use strict';
const { spawn } = require('child_process');
const crypto = require('crypto');
const net = require('net');
const PORT = 18176;
let passed = 0, failed = 0;
function check(name, cond, extra) {
  if (cond) { passed++; console.log('  OK  ' + name + (extra ? ' — ' + extra : '')); }
  else { failed++; console.log('  FALHA ' + name + (extra ? ' — ' + extra : '')); }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
class Client {
  constructor(name) { this.name = name; this.msgs = []; this.waiters = []; }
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
  lastState() { return [...this.msgs].reverse().find(m => m.t === 'state'); }
  close() { try { this.sock.destroy(); } catch (e) {} }
}
async function main() {
  const srv = spawn('node', ['server.js'], { cwd: __dirname,
    env: { ...process.env, PORT: String(PORT), MATCH_SECONDS: '4' }, stdio: 'ignore' });
  await sleep(500);
  try {
    const A = new Client('Alice'), B = new Client('Bob');
    await A.connect(); await B.connect();
    A.send({ t: 'hello', name: 'Alice' }); B.send({ t: 'hello', name: 'Bob' });
    A.send({ t: 'create_room', visibility: 'private', name: 'Alice' });
    const room = await A.waitFor(m => m.t === 'room');
    B.send({ t: 'join_code', code: room.room.code, name: 'Bob' });
    await B.waitFor(m => m.t === 'room');
    A.send({ t: 'start_match' });
    const matchedA = await A.waitFor(m => m.t === 'matched');
    // v2.02: saida de bola sorteada com barreira — quem corre
    // ate a bola e o lado que sai (o adversario fica fora do
    // circulo central por 5s, regra nova do Lucas)
    const koSide = matchedA.koSide ? 1 : 0;
    const D = koSide ? B : A, dirX = koSide ? -1 : 1;
    await B.waitFor(m => m.t === 'matched');
    await sleep(300);
    let st = A.lastState();
    check('state traz relogio do servidor (pausado na contagem v2.30)', typeof st.timeLeft === 'number' && st.timeLeft <= 4,
      'timeLeft=' + st.timeLeft);

    // A corre ate a bola
    let seq = 0;
    const drive = setInterval(() => {
      D.send({ t: 'input', seq: ++seq, x: dirX, y: 0, kick: false, pass: false,
               kh: false, ph: false, kp: 0, pp: 0 });
    }, 33);
    await sleep(700); clearInterval(drive);
    st = A.lastState();
    const me = st.players[koSide], ball = st.ball;
    check('A encostou na bola', Math.hypot(ball.x - me.x, ball.y - me.y) < 90,
      'dist=' + Math.round(Math.hypot(ball.x - me.x, ball.y - me.y)));

    // passe previsto (claim) + input com pp=1 logo depois, como o cliente
    const kicksBefore = D.msgs.filter(m => m.t === 'kick').length;
    D.send({ t: 'kick_fire', power: 350, eff: 350, tr: 10, id: 1,
             bx: ball.x, by: ball.y, bvx: 340 * dirX, bvy: 0, px: me.x, py: me.y, ax: dirX, ay: 0 });
    D.send({ t: 'input', seq: ++seq, x: dirX, y: 0, kick: false, pass: true,
             kh: false, ph: false, kp: 0, pp: 1, pax: dirX, pay: 0 });
    await sleep(900);
    const kicks = D.msgs.filter(m => m.t === 'kick').length - kicksBefore;
    check('passe dispara 1x (sem duplo claim+latch)', kicks === 1, 'eventos kick=' + kicks);

    // claim exploravel: passe lancando a 830 p/ tras
    st = A.lastState();
    const b2 = st.ball, me2 = st.players[0];
    const kicks2 = A.msgs.filter(m => m.t === 'kick').length;
    A.send({ t: 'kick_fire', power: 350, eff: 350, tr: 60, id: 2,
             bx: b2.x, by: b2.y, bvx: -830, bvy: 0, px: me2.x, py: me2.y, ax: 1, ay: 0 });
    await sleep(400);
    check('claim exploravel recusado',
      A.msgs.filter(m => m.t === 'kick').length === kicks2);

    // relogio: 4s empatado -> gol de ouro autoritativo
    const gg = await A.waitFor(m => m.t === 'golden_goal', 6000).catch(() => null);
    check('gol de ouro vem do servidor', !!gg);

    // retomada: B cai e volta pelo codigo com estado completo
    B.close(); await sleep(400);
    const B2 = new Client('Bob');
    await B2.connect();
    B2.send({ t: 'hello', name: 'Bob' });
    B2.send({ t: 'join_code', code: room.room.code, name: 'Bob' });
    const resumed = await B2.waitFor(m => m.t === 'matched').catch(() => null);
    check('retomada com score/tempo/seqBase',
      !!(resumed && resumed.resumed && Array.isArray(resumed.score) &&
         typeof resumed.timeLeft === 'number' && typeof resumed.seqBase === 'number'),
      resumed ? JSON.stringify({ score: resumed.score, timeLeft: resumed.timeLeft, seqBase: resumed.seqBase }) : 'sem matched');
    A.close(); B2.close();
  } finally { srv.kill(); }
  console.log(`\n${passed} ok, ${failed} falhas`);
  process.exit(failed ? 1 : 0);
}
main().catch(e => { console.error('ERRO', e); process.exit(1); });
