// Simulação v1.75: DOIS clientes reais do jogo (script do
// assets/index.html em vm) contra o servidor real, com
// latência/jitter/perda injetados. Mede divergência da bola e
// dos corpos entre as duas telas. Uso: node test-sync.js [filtro]
'use strict';
const fs = require('fs'), vm = require('vm'), net = require('net'),
      crypto = require('crypto'), { spawn } = require('child_process');
const PORT = 18175;
const html = fs.readFileSync(process.env.HOME + '/workspace/futebol-x1-apk/assets/index.html', 'utf8');
let script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
script += `;globalThis.__fx={online,P,C,B,cfg,onlineConnect,onlineSend,onlineStep,kickPress,kickRelease,passPress,passRelease,
 setJoy(x,y){joyVec.x=x;joyVec.y=y},
 get score(){return score},get timeLeft(){return timeLeft}};`;
const ctxStub = new Proxy({ canvas: { width: 900, height: 430 },
  measureText: () => ({ width: 50 }),
  createLinearGradient: () => ({ addColorStop() {} }),
  createRadialGradient: () => ({ addColorStop() {} }),
  createPattern: () => ({}), getImageData: () => ({ data: new Uint8ClampedArray(4) }) },
  { get(t, k) { if (k in t) return t[k]; return () => {}; }, set(t, k, v) { t[k] = v; return true; } });
function makeEl(id) {
  return { id, value: '', textContent: '', innerHTML: '', dataset: {}, style: {},
    offsetWidth: 100, offsetHeight: 100, offsetLeft: 0, offsetTop: 0,
    clientWidth: 900, clientHeight: 430, width: 900, height: 430, disabled: false,
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    addEventListener() {}, removeEventListener() {}, setPointerCapture() {},
    getBoundingClientRect() { return { left: 0, top: 0, width: 900, height: 430 }; },
    querySelector() { return makeEl('q'); }, querySelectorAll() { return []; },
    appendChild(c) { return c; }, removeChild() {}, replaceChildren() {},
    children: [], childNodes: [], getContext() { return ctxStub; } };
}
class FakeWS {
  constructor(url, netCfg) {
    this.readyState = 0; this.netCfg = netCfg; this.buf = Buffer.alloc(0); this.up = false;
    const key = crypto.randomBytes(16).toString('base64');
    this.sock = net.connect(PORT, '127.0.0.1', () => {
      this.sock.write('GET / HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\n' +
        'Connection: Upgrade\r\nSec-WebSocket-Key: ' + key + '\r\nSec-WebSocket-Version: 13\r\n\r\n');
    });
    this.sock.on('data', chunk => {
      this.buf = Buffer.concat([this.buf, chunk]);
      if (!this.up) {
        const i = this.buf.indexOf('\r\n\r\n'); if (i < 0) return;
        this.up = true; this.buf = this.buf.subarray(i + 4);
        this.readyState = 1; this.onopen && this.onopen();
      }
      for (;;) {
        if (this.buf.length < 2) return;
        let len = this.buf[1] & 0x7f, off = 2;
        if (len === 126) { if (this.buf.length < 4) return; len = this.buf.readUInt16BE(2); off = 4; }
        else if (len === 127) { if (this.buf.length < 10) return; len = Number(this.buf.readBigUInt64BE(2)); off = 10; }
        if (this.buf.length < off + len) return;
        const payload = this.buf.subarray(off, off + len).toString('utf8');
        this.buf = this.buf.subarray(off + len);
        let d = this.netCfg.delayDown();
        if (d < 0) { // perda: estado some; controle retransmite (TCP)
          let t = ''; try { t = JSON.parse(payload).t; } catch (e) {}
          if (t === 'state') continue;
          d = 120 + Math.random() * 80;
        }
        setTimeout(() => { if (this.readyState === 1 && this.onmessage) this.onmessage({ data: payload }); }, d);
      }
    });
    this.sock.on('error', () => {});
    this.sock.on('close', () => { this.readyState = 3; this.onclose && this.onclose(); });
  }
  send(str) {
    let d = this.netCfg.delayUp();
    if (d < 0) d = 120 + Math.random() * 80;
    setTimeout(() => {
      if (this.readyState !== 1) return;
      const payload = Buffer.from(str), mask = crypto.randomBytes(4);
      let head;
      if (payload.length < 126) { head = Buffer.alloc(2); head[1] = 0x80 | payload.length; }
      else { head = Buffer.alloc(4); head[1] = 0x80 | 126; head.writeUInt16BE(payload.length, 2); }
      head[0] = 0x81;
      const masked = Buffer.from(payload);
      for (let i = 0; i < masked.length; i++) masked[i] ^= mask[i & 3];
      this.sock.write(Buffer.concat([head, mask, masked]));
    }, d);
  }
  close() { this.readyState = 3; try { this.sock.destroy(); } catch (e) {} }
}
function makeClient(name, netCfg) {
  const els = {};
  const sandbox = { console, setTimeout, clearTimeout, setInterval, clearInterval,
    performance, URLSearchParams, Math, JSON,
    innerWidth: 900, innerHeight: 430, devicePixelRatio: 2, location: { search: '' },
    localStorage: { _: {}, getItem(k) { return this._[k] || null; }, setItem(k, v) { this._[k] = v; } },
    document: { hidden: false,
      getElementById(id) { return els[id] || (els[id] = makeEl(id)); },
      querySelectorAll() { return []; }, createElement() { return makeEl('c'); },
      addEventListener() {} },
    addEventListener() {}, Image: class { constructor() { this.width = 100; this.height = 100; } },
    requestAnimationFrame() { return 0; }, cancelAnimationFrame() {},
    WebSocket: class extends FakeWS { constructor(url) { super(url, netCfg); } } };
  sandbox.window = sandbox; sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(script, sandbox, { filename: 'index.html.js' });
  const fx = sandbox.__fx; fx.cfg.name = name; els.name.value = name;
  return fx;
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
function netCfg(rtt, jitter, loss, seed) {
  let s = seed;
  const rnd = () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; };
  const mk = () => {
    if (loss && rnd() < loss) return -1;
    return Math.max(0, rtt / 2 + (rnd() * 2 - 1) * jitter / 2);
  };
  return { delayUp: mk, delayDown: mk };
}
async function scenario(label, rtt, jitter, loss) {
  const A = makeClient('Alice', netCfg(rtt, jitter, loss, 12345));
  const B = makeClient('Bob', netCfg(rtt, jitter, loss, 67890));
  await new Promise(res => A.onlineConnect(res));
  A.onlineSend({ t: 'create_room', visibility: 'private', name: 'Alice' });
  await sleep(300 + rtt * 2);
  const code = A.online.room && A.online.room.code;
  await new Promise(res => B.onlineConnect(res));
  B.onlineSend({ t: 'join_code', code, name: 'Bob' });
  await sleep(300 + rtt * 2);
  A.onlineSend({ t: 'start_match' });
  await sleep(400 + rtt * 2);
  if (!A.online.active || !B.online.active)
    throw new Error(label + ': partida nao iniciou');
  const samples = [];
  const t0 = Date.now(); let last = performance.now();
  const iv = setInterval(() => {
    const now = performance.now();
    const dt = Math.min(0.05, (now - last) / 1000); last = now;
    const t = (Date.now() - t0) / 1000;
    if (t < 1.2) { A.setJoy(1, 0); B.setJoy(-0.4, 0.3); }
    else if (t < 1.25) { A.setJoy(1, 0);
      if (!A._k1) { A._k1 = 1; A.kickPress(); setTimeout(() => A.kickRelease(), 120); } }
    else if (t < 3.5) { A.setJoy(0.8, Math.sin(t * 4) * 0.7); B.setJoy(-1, Math.cos(t * 3) * 0.6); }
    else if (t < 5.5) { A.setJoy(-0.6, -0.8); B.setJoy(-0.9, 0.2);
      if (t > 4.4 && !B._k1) { B._k1 = 1; B.kickPress(); setTimeout(() => B.kickRelease(), 120); } }
    else if (t < 7.5) { A.setJoy(Math.cos(t * 5), Math.sin(t * 5));
      B.setJoy(Math.sin(t * 4.3), Math.cos(t * 4.3));
      if (t > 6.2 && !A._k2) { A._k2 = 1; A.passPress(); setTimeout(() => A.passRelease(), 100); } }
    else { A.setJoy(0, 0); B.setJoy(0, 0); }
    A.onlineStep(dt); B.onlineStep(dt);
    if (t > 0.5) samples.push({
      ballDiv: Math.hypot(A.B.x - B.B.x, A.B.y - B.B.y),
      pDiv: Math.hypot(A.P.x - B.C.x, A.P.y - B.C.y),
      cDiv: Math.hypot(A.C.x - B.P.x, A.C.y - B.P.y),
      minBody: Math.min(Math.hypot(A.P.x - A.C.x, A.P.y - A.C.y),
                        Math.hypot(B.P.x - B.C.x, B.P.y - B.C.y)),
      nan: [A.B.x, A.B.y, B.B.x, B.B.y, A.P.x, B.P.x].some(v => !Number.isFinite(v)) });
  }, 1000 / 90);
  await sleep(9000); clearInterval(iv);
  const q = (arr, p) => { const a = [...arr].sort((x, y) => x - y);
    return a[Math.min(a.length - 1, Math.floor(p * a.length))]; };
  const med = k => q(samples.map(s => s[k]), 0.5);
  const p95 = k => q(samples.map(s => s[k]), 0.95);
  const res = { label, rtt, jitter, loss,
    ballDivMed: +med('ballDiv').toFixed(1), ballDivP95: +p95('ballDiv').toFixed(1),
    ballDivMax: +Math.max(...samples.map(s => s.ballDiv)).toFixed(1),
    pDivMed: +med('pDiv').toFixed(1), cDivMed: +med('cDiv').toFixed(1),
    minBody: +Math.min(...samples.map(s => s.minBody)).toFixed(1),
    nan: samples.some(s => s.nan),
    pingA: Math.round(A.online.ping || 0), pingB: Math.round(B.online.ping || 0) };
  console.log(JSON.stringify(res));
  A.online.ws && A.online.ws.close(); B.online.ws && B.online.ws.close();
  return res;
}
(async () => {
  const srv = spawn('node', ['server.js'], { cwd: __dirname,
    env: { ...process.env, PORT: String(PORT), RANKED_DATA_FILE: '/tmp/x1-ranked-test.json' }, stdio: 'ignore' });
  await sleep(600);
  try {
    const only = process.argv[2];
    const all = [['mesma-rede-10ms', 10, 4, 0], ['50ms', 50, 20, 0],
      ['100ms', 100, 40, 0], ['200ms', 200, 60, 0],
      ['jitter-54+-80', 54, 80, 0], ['perda-5%-54ms', 54, 20, 0.05],
      ['perda-15%-100ms', 100, 40, 0.15]];
    for (const [l, r, j, lo] of all) {
      if (only && !l.includes(only)) continue;
      await scenario(l, r, j, lo); await sleep(400);
    }
  } finally { srv.kill(); }
})().catch(e => { console.error('ERRO', e); process.exit(1); });
