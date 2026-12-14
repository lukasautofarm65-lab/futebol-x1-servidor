// Auditoria sincronizacao + DB (DOUBLE KICK) — 2 clientes reais
// (script do assets/index.html em vm) vs servidor real, rede
// modelada como TCP/WebSocket de verdade: ORDEM PRESERVADA
// (perda = retransmissao + head-of-line, nao reordenacao; o
// test-sync.js antigo reordenava, o que o TCP nao faz).
// Mede: divergencia bola/corpos a 10/50/100/200ms+jitter+perda;
// DB passe->chute (intervalos 60/120/200ms), tabela na parede
// SINGLE->2o chute, eventos kick/kick_reject por tela.
// Uso: node test-db-sync.js [div|db|wall|all]
'use strict';
const fs = require('fs'), vm = require('vm'), net = require('net'),
      crypto = require('crypto'), { spawn } = require('child_process');
const PORT = 18229;
const html = fs.readFileSync(process.env.HOME + '/workspace/futebol-x1-apk/assets/index.html', 'utf8');
let script = html.match(/<script>([\s\S]*)<\/script>/)[1];
script += `;globalThis.__fx={online,P,C,B,cfg,onlineConnect,onlineSend,onlineStep,
 kickPress,kickRelease,passPress,passRelease,step,buildPlayers,resetPositions,
 setJoy(x,y){joyVec.x=x;joyVec.y=y},
 setPlayers(a){players=a},setCount(v){count=v},setPlaying(v){playing=v},
 setKickoffOff(){kickoff.active=false},
 get score(){return score}};`;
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
// Rede TCP: cada direcao entrega EM ORDEM; perda vira atraso de
// retransmissao (120-200ms) e segura tudo que vem atras (HOL).
function netCfg(rtt, jitter, loss, seed) {
  let s = seed;
  const rnd = () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; };
  const mk = () => {
    let d = Math.max(0, rtt / 2 + (rnd() * 2 - 1) * jitter / 2);
    if (loss && rnd() < loss) d += 120 + rnd() * 80;
    return d;
  };
  return { delayUp: mk, delayDown: mk };
}
class FakeWS {
  constructor(url, cfg, log) {
    this.readyState = 0; this.cfg = cfg; this.log = log;
    this.buf = Buffer.alloc(0); this.up = false;
    this.nextUp = 0; this.nextDown = 0;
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
        const now = Date.now();
        const at = Math.max(now + this.cfg.delayDown(), this.nextDown);
        this.nextDown = at;
        setTimeout(() => {
          if (this.readyState !== 1 || !this.onmessage) return;
          try { const m = JSON.parse(payload);
            if (m.t === 'kick' || m.t === 'kick_reject' || m.t === 'goal')
              this.log.push({ dir: 'in', t: m.t, side: m.side, power: m.power, id: m.id, reason: m.reason, at: Date.now() });
          } catch (e) {}
          this.onmessage({ data: payload });
        }, Math.max(0, at - now));
      }
    });
    this.sock.on('error', () => {});
    this.sock.on('close', () => { this.readyState = 3; this.onclose && this.onclose(); });
  }
  send(str) {
    try { const m = JSON.parse(str);
      if (m.t === 'kick_fire') this.log.push({ dir: 'out', t: m.t, power: m.power, id: m.id, at: Date.now() });
    } catch (e) {}
    const now = Date.now();
    const at = Math.max(now + this.cfg.delayUp(), this.nextUp);
    this.nextUp = at;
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
    }, Math.max(0, at - now));
  }
  close() { this.readyState = 3; try { this.sock.destroy(); } catch (e) {} }
}
function makeClient(name, cfg) {
  const els = {}, log = [];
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
    WebSocket: class extends FakeWS { constructor(url) { super(url, cfg, log); } } };
  sandbox.window = sandbox; sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(script, sandbox, { filename: 'index.html.js' });
  const fx = sandbox.__fx; fx.cfg.name = name; els.name.value = name; fx.log = log;
  return fx;
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
const q = (arr, p) => { const a = [...arr].sort((x, y) => x - y);
  return a.length ? a[Math.min(a.length - 1, Math.floor(p * a.length))] : 0; };
const r1 = v => +v.toFixed(1);

async function startMatch(rtt, jitter, loss) {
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
  await sleep(500 + rtt * 2);
  if (!A.online.active || !B.online.active) throw new Error('partida nao iniciou');
  return { A, B };
}
function drive(A, B, ms, fn) {
  return new Promise(resolve => {
    const t0 = Date.now(); let last = performance.now();
    const samples = [];
    const iv = setInterval(() => {
      const now = performance.now();
      const dt = Math.min(0.05, (now - last) / 1000); last = now;
      const t = (Date.now() - t0) / 1000;
      fn(t, A, B);
      A.onlineStep(dt); B.onlineStep(dt);
      samples.push({
        ballDiv: Math.hypot(A.B.x - B.B.x, A.B.y - B.B.y),
        pDiv: Math.hypot(A.P.x - B.C.x, A.P.y - B.C.y),
        cDiv: Math.hypot(A.C.x - B.P.x, A.C.y - B.P.y),
        ballSpd: Math.hypot(A.B.vx, A.B.vy), dPA: Math.hypot(A.B.x-A.P.x,A.B.y-A.P.y), dPB: Math.hypot(B.B.x-B.P.x,B.B.y-B.P.y),
        nan: [A.B.x, A.B.y, B.B.x, B.B.y].some(v => !Number.isFinite(v)) });
      if (Date.now() - t0 >= ms) { clearInterval(iv); resolve(samples); }
    }, 1000 / 90);
  });
}
async function divergence(label, rtt, jitter, loss) {
  const { A, B } = await startMatch(rtt, jitter, loss);
  // Coreografia fechada: os dois perseguem a bola e chutam p/
  // a parede (tabela) alternando — bola em voo/contato o tempo
  // todo, sem gol p/ nao medir teleporte de reset como divergencia.
  const st = { aNext: 1.0, bNext: 1.8, aDir: -1, bDir: 1, aHold: 0, bHold: 0 };
  const samples = await drive(A, B, 9000, (t) => {
    const chase = (fx, off) => {
      const dx = (fx.B.x + off) - fx.P.x, dy = fx.B.y - fx.P.y, d = Math.hypot(dx, dy) || 1;
      fx.setJoy(dx / d, dy / d);
      return Math.hypot(fx.B.x - fx.P.x, fx.B.y - fx.P.y);
    };
    if (t < st.aHold) A.setJoy(0.3, st.aDir * 0.95);
    else {
      const d = chase(A, -55);
      if (t > st.aNext && d < 64) {
        st.aNext = t + 1.7; st.aDir *= -1; st.aHold = t + 0.09;
        A.setJoy(0.3, st.aDir * 0.95); A.kickPress();
        setTimeout(() => A.kickRelease(), 80);
      }
    }
    if (t < st.bHold) B.setJoy(-0.3, st.bDir * 0.95);
    else {
      const d = chase(B, 55);
      if (t > st.bNext && d < 64) {
        st.bNext = t + 1.9; st.bDir *= -1; st.bHold = t + 0.09;
        B.setJoy(-0.3, st.bDir * 0.95);
        if (Math.random() < 0.5) { B.passPress(); setTimeout(() => B.passRelease(), 80); }
        else { B.kickPress(); setTimeout(() => B.kickRelease(), 80); }
      }
    }
  });
  const s = samples.slice(45);
  const goals = A.log.filter(e => e.t === 'goal').length;
  const res = { label, rtt, jitter, loss,
    ballMed: r1(q(s.map(x => x.ballDiv), 0.5)), ballP95: r1(q(s.map(x => x.ballDiv), 0.95)),
    ballMax: r1(Math.max(...s.map(x => x.ballDiv))),
    ballGt20pct: r1(100 * s.filter(x => x.ballDiv > 20).length / s.length),
    pMed: r1(q(s.map(x => x.pDiv), 0.5)), cMed: r1(q(s.map(x => x.cDiv), 0.5)),
    pP95: r1(q(s.map(x => x.pDiv), 0.95)), cP95: r1(q(s.map(x => x.cDiv), 0.95)),
    ballSpdMed: Math.round(q(s.map(x => x.ballSpd), 0.5)),
    divSlow: r1(q(s.filter(x=>x.ballSpd<150).map(x=>x.ballDiv),0.5)),
    divFast: r1(q(s.filter(x=>x.ballSpd>=300).map(x=>x.ballDiv),0.5)),
    divNear: r1(q(s.filter(x=>Math.min(x.dPA,x.dPB)<90).map(x=>x.ballDiv),0.5)),
    divFar: r1(q(s.filter(x=>Math.min(x.dPA,x.dPB)>=90).map(x=>x.ballDiv),0.5)), goals,
    kicksA: A.log.filter(e => e.t === 'kick').length,
    rejectsA: A.log.filter(e => e.t === 'kick_reject').length,
    rejectsB: B.log.filter(e => e.t === 'kick_reject').length,
    nan: s.some(x => x.nan),
    pingA: Math.round(A.online.ping || 0), pingB: Math.round(B.online.ping || 0) };
  console.log(JSON.stringify(res));
  A.online.ws && A.online.ws.close(); B.online.ws && B.online.ws.close();
  return res;
}
// Aproxima A da bola (fechado) ate ficar a ~55px a esquerda dela.
async function approach(A, B, rtt) {
  await drive(A, B, 4000, (t) => {
    B.setJoy(0, 0);
    const tx = A.B.x - 55, ty = A.B.y;
    const dx = tx - A.P.x, dy = ty - A.P.y, d = Math.hypot(dx, dy);
    if (d < 8) A.setJoy(0, 0); else A.setJoy(dx / d, dy / d);
    if (t > 0.5 && Math.hypot(A.B.x - A.P.x, A.B.y - A.P.y) < 62 &&
        Math.hypot(A.P.vx, A.P.vy) < 60) A._ready = 1;
  }).then(async () => {});
  // drive roda tempo fixo; refaz curto ate pronto (max ~4s total ja rodou)
  return Math.hypot(A.B.x - A.P.x, A.B.y - A.P.y);
}
async function dbOnline(rtt, jitter, loss, intervalMs) {
  const { A, B } = await startMatch(rtt, jitter, loss);
  // abordagem com saida antecipada via drive curto repetido
  for (let k = 0; k < 60; k++) {
    await drive(A, B, 100, () => {
      B.setJoy(0, 1);
      const dx = (A.B.x - 52) - A.P.x, dy = A.B.y - A.P.y, d = Math.hypot(dx, dy) || 1;
      const mag = Math.min(1, d / 25);
      A.setJoy(d < 6 ? 0 : dx / d * mag, d < 6 ? 0 : dy / d * mag);
    });
    if (Math.hypot(A.B.x - A.P.x, A.B.y - A.P.y) < 60) break;
  }
  A.log.length = 0; B.log.length = 0;
  const startDist = Math.hypot(A.B.x - A.P.x, A.B.y - A.P.y);
  let phase = 0; const tPress = {}; let distAtKick = null, minDistHold = 1e9, spdAtPass = null;
  const samples = await drive(A, B, 2600, (t) => {
    B.setJoy(0, 0);
    if (phase === 0) { phase = 1; tPress.pass = Date.now();
      spdAtPass = [Math.round(Math.hypot(A.P.vx, A.P.vy)), Math.round(Math.hypot(A.B.vx, A.B.vy))];
      A.setJoy(0.2, -0.98); A.passPress();
      setTimeout(() => A.passRelease(), 50); }
    else if (phase === 1 && Date.now() - tPress.pass >= intervalMs) {
      phase = 2; tPress.kick = Date.now();
      distAtKick = Math.hypot(A.B.x - A.P.x, A.B.y - A.P.y);
      A.setJoy(0.98, -0.2); A.kickPress();
      setTimeout(() => A.kickRelease(), 350); }
    else if (phase === 1) { // intercepta a trajetoria p/ emendar
      const dx = (A.B.x + A.B.vx * 0.18) - A.P.x, dy = (A.B.y + A.B.vy * 0.18) - A.P.y, d = Math.hypot(dx, dy) || 1;
      A.setJoy(dx / d, dy / d); }
    else { const dx = (A.B.x + A.B.vx * 0.15) - A.P.x, dy = (A.B.y + A.B.vy * 0.15) - A.P.y, d = Math.hypot(dx, dy) || 1;
      A.setJoy(dx / d, dy / d);
      if (Date.now() - tPress.kick < 400)
        minDistHold = Math.min(minDistHold, Math.hypot(A.B.x - A.P.x, A.B.y - A.P.y)); }
  });
  const ev = log => log.map(e => e.t + (e.power ? ':' + e.power : '') + (e.id ? '#' + e.id : '') + (e.reason ? '(' + e.reason + ')' : '')).join(',');
  const res = { kind: 'DB passe->chute', rtt, jitter, loss, intervalMs,
    startDist: r1(startDist), spdAtPass, distAtKick: distAtKick && r1(distAtKick), minDistHold: r1(minDistHold), sideA: A.online.side, posA:[Math.round(A.P.x),Math.round(A.P.y)], posBall:[Math.round(A.B.x),Math.round(A.B.y)], posC:[Math.round(A.C.x),Math.round(A.C.y)],
    claimsA: A.log.filter(e => e.t === 'kick_fire').length,
    kicksA: A.log.filter(e => e.t === 'kick').map(e => e.power),
    kicksB: B.log.filter(e => e.t === 'kick').map(e => e.power),
    rejectsA: A.log.filter(e => e.t === 'kick_reject').length,
    ballDivMed: r1(q(samples.map(x => x.ballDiv), 0.5)),
    ballDivP95: r1(q(samples.map(x => x.ballDiv), 0.95)),
    ballDivMax: r1(Math.max(...samples.map(x => x.ballDiv))),
    finalBallA: [Math.round(A.B.x), Math.round(A.B.y)],
    finalBallB: [Math.round(B.B.x), Math.round(B.B.y)],
    evA: ev(A.log) };
  console.log(JSON.stringify(res));
  A.online.ws && A.online.ws.close(); B.online.ws && B.online.ws.close();
  return res;
}
async function wallOnline(rtt, jitter, loss) {
  const { A, B } = await startMatch(rtt, jitter, loss);
  for (let k = 0; k < 60; k++) {
    await drive(A, B, 100, () => {
      B.setJoy(0, 1);
      const dx = (A.B.x - 52) - A.P.x, dy = A.B.y - A.P.y, d = Math.hypot(dx, dy) || 1;
      const mag = Math.min(1, d / 25);
      A.setJoy(d < 6 ? 0 : dx / d * mag, d < 6 ? 0 : dy / d * mag);
    });
    if (Math.hypot(A.B.x - A.P.x, A.B.y - A.P.y) < 60) break;
  }
  A.log.length = 0; B.log.length = 0;
  let phase = 0, t1 = 0, t2 = 0, minBallY = 1e9;
  const samples = await drive(A, B, 4000, () => {
    B.setJoy(0, 0);
    minBallY = Math.min(minBallY, A.B.y);
    if (phase === 0) { phase = 1; t1 = Date.now();
      A.setJoy(0.35, -0.94); A.kickPress();           // SINGLE na parede de cima
      setTimeout(() => A.kickRelease(), 60); }
    else if (phase === 1) {
      const dx = A.B.x - A.P.x, dy = A.B.y - A.P.y, d = Math.hypot(dx, dy) || 1;
      A.setJoy(dx / d, dy / d);                        // persegue o rebote
      if (A.B.vy > 60 && d < 100 && Date.now() - t1 > 250) {
        phase = 2; t2 = Date.now();
        A.setJoy(0.95, 0.3); A.kickPress();            // 2o chute (DB da tabela)
        setTimeout(() => A.kickRelease(), 250); } }
    else A.setJoy(0.5, 0.2);
  });
  const res = { kind: 'tabela parede SINGLE->chute', rtt, jitter, loss,
    pressIntervalMs: t2 ? t2 - t1 : null, minBallY: r1(minBallY),
    claimsA: A.log.filter(e => e.t === 'kick_fire').length,
    kicksA: A.log.filter(e => e.t === 'kick').map(e => e.power),
    kicksB: B.log.filter(e => e.t === 'kick').map(e => e.power),
    rejectsA: A.log.filter(e => e.t === 'kick_reject').length,
    ballDivMed: r1(q(samples.map(x => x.ballDiv), 0.5)),
    ballDivP95: r1(q(samples.map(x => x.ballDiv), 0.95)),
    ballDivMax: r1(Math.max(...samples.map(x => x.ballDiv))),
    finalBallA: [Math.round(A.B.x), Math.round(A.B.y)],
    finalBallB: [Math.round(B.B.x), Math.round(B.B.y)] };
  console.log(JSON.stringify(res));
  A.online.ws && A.online.ws.close(); B.online.ws && B.online.ws.close();
  return res;
}
function dbOffline(intervalMs) {
  const fx = makeClient('Off', netCfg(0, 0, 0, 1));
  fx.buildPlayers(); fx.resetPositions(0);
  fx.setPlaying(true); fx.setCount(0); fx.setKickoffOff();
  fx.setPlayers([fx.P]);
  fx.P.x = 475; fx.P.y = 290; fx.P.vx = 240; fx.P.vy = 0; // em conducao
  fx.B.x = 530; fx.B.y = 290; fx.B.vx = 200; fx.B.vy = 0;
  const speeds = [];
  fx.setJoy(0.2, -0.98); fx.passPress(); fx.passRelease();
  speeds.push(Math.round(Math.hypot(fx.B.vx, fx.B.vy)));
  const steps = Math.round(intervalMs / 1000 * 60);
  for (let i = 0; i < steps; i++) {
    const dx = (fx.B.x + fx.B.vx * 0.18) - fx.P.x, dy = (fx.B.y + fx.B.vy * 0.18) - fx.P.y, d = Math.hypot(dx, dy) || 1;
    fx.setJoy(dx / d, dy / d); fx.step(1 / 60);
  }
  const distAtKick = Math.hypot(fx.B.x - fx.P.x, fx.B.y - fx.P.y);
  fx.setJoy(0.98, -0.2); fx.kickPress();
  let firedAt = Math.hypot(fx.B.vx, fx.B.vy) > 500 ? 0 : null;
  for (let i = 0; i < 30 && firedAt === null; i++) {
    const dx = fx.B.x - fx.P.x, dy = fx.B.y - fx.P.y, d = Math.hypot(dx, dy) || 1;
    fx.setJoy(dx / d, dy / d); fx.step(1 / 60);
    if (Math.hypot(fx.B.vx, fx.B.vy) > 500) firedAt = Math.round((i + 1) * 1000 / 60);
  }
  fx.kickRelease();
  speeds.push(Math.round(Math.hypot(fx.B.vx, fx.B.vy)));
  for (let i = 0; i < 90; i++) { fx.setJoy(0.6, -0.2); fx.step(1 / 60); }
  console.log(JSON.stringify({ kind: 'DB offline', intervalMs,
    distAtKick: r1(distAtKick), firedAfterMs: firedAt, speeds,
    finalBall: [Math.round(fx.B.x), Math.round(fx.B.y)] }));
}
(async () => {
  const mode = process.argv[2] || 'all';
  if (mode === 'offline' || mode === 'all')
    for (const i of [45, 60, 90, 120, 180, 250]) dbOffline(i);
  if (mode === 'offline') process.exit(0);
  const srv = spawn('node', ['server.js'], { cwd: __dirname,
    env: { ...process.env, PORT: String(PORT),
           RANKED_DATA_FILE: '/tmp/x1audit-ranked.json' }, stdio: ['ignore','ignore','pipe'] });
  let srvErr = ''; srv.stderr.on('data', d => { srvErr += d; });
  process.on('exit', () => { try { srv.kill(); } catch (e) {} });
  await sleep(700);
  if (srv.exitCode !== null) throw new Error('servidor nao subiu (porta ocupada?): ' + srvErr);
  try {
    if (mode === 'div' || mode === 'all') {
      for (const [l, r, j, lo] of [['10ms', 10, 4, 0], ['50ms', 50, 20, 0],
        ['100ms', 100, 40, 0], ['200ms', 200, 60, 0],
        ['jitter54+-80', 54, 80, 0], ['perda5%-54ms', 54, 20, 0.05],
        ['perda15%-100ms', 100, 40, 0.15]]) {
        await divergence(l, r, j, lo); await sleep(400);
      }
    }
    if (mode === 'db' || mode === 'all') {
      for (const rtt of [10, 50, 100, 200])
        for (const iv of [60, 120, 200]) {
          await dbOnline(rtt, rtt / 2.5, 0, iv); await sleep(300);
        }
      await dbOnline(54, 80, 0.05, 120); await sleep(300);
    }
    if (mode === 'wall' || mode === 'all') {
      for (const rtt of [10, 50, 100, 200]) {
        await wallOnline(rtt, rtt / 2.5, 0); await sleep(300);
      }
      await wallOnline(54, 80, 0.05);
    }
  } finally { srv.kill(); }
  process.exit(0);
})().catch(e => { console.error('ERRO', e); process.exit(1); });
