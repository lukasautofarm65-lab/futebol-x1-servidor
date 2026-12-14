// v2.47 CONTATO REAL ONLINE: unidade servidor/cliente + E2E
// 2 clientes reais vs servidor local, latencias 0/60/120/200ms.
// Uso: node test-contato-v247.js [unit|e2e|all]
'use strict';
const fs = require('fs'), vm = require('vm'), net = require('net'),
      crypto = require('crypto'), { spawn } = require('child_process');
const PORT = 18247;
const html = fs.readFileSync(process.env.HOME + '/workspace/futebol-x1-apk/assets/index.html', 'utf8');
let script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
script += `;globalThis.__fx={online,P,C,B,cfg,onlineConnect,onlineSend,onlineStep,
 kickPress,kickRelease,passPress,passRelease,step,buildPlayers,resetPositions,
 onlineTryKick,onlineBufferKick,onlineBallStep,onlineArmedContactStep,tryKick,kickReach,onlineContactReach,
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
  const el = { id, value: '', textContent: '', innerHTML: '', dataset: {}, style: {},
    offsetWidth: 100, offsetHeight: 100, offsetLeft: 0, offsetTop: 0,
    clientWidth: 900, clientHeight: 430, width: 900, height: 430, disabled: false,
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    addEventListener() {}, removeEventListener() {}, setPointerCapture() {},
    setAttribute() {}, getAttribute() { return null; }, removeAttribute() {},
    getBoundingClientRect() { return { left: 0, top: 0, width: 900, height: 430 }; },
    querySelector() { return makeEl('q'); }, querySelectorAll() { return []; },
    appendChild(c) { return c; }, prepend(c) { return c; }, removeChild() {}, replaceChildren() {}, remove() {}, click() {}, focus() {}, blur() {},
    children: [], childNodes: [], getContext() { return ctxStub; } };
  return new Proxy(el, { get(t,k){ if(k in t) return t[k]; return () => makeEl(String(k)); }, set(t,k,v){ t[k]=v; return true; } });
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
      querySelector() { return makeEl('q'); }, querySelectorAll() { return []; }, createElement() { return makeEl('c'); }, body: makeEl('body'), documentElement: makeEl('html'),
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

let passed = 0, failed = 0;
function check(name, cond, extra) {
  if (cond) { passed++; console.log('  OK  ' + name + (extra ? ' — ' + extra : '')); }
  else { failed++; console.log('  FALHA ' + name + (extra ? ' — ' + extra : '')); }
}
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const spd = o => Math.hypot(o.vx, o.vy);

function unitServer() {
  process.env.RANKED_DATA_FILE = '/tmp/x1-contato-v247-ranked.json';
  delete require.cache[require.resolve('./server.js')];
  const { Match, CONTACT_R, CONTACT_EPS } = require('./server.js');
  check('constantes contato', CONTACT_R === 53 && CONTACT_EPS === 1e-6,
    'CONTACT_R=' + CONTACT_R + ' eps=' + CONTACT_EPS);
  function mk(gap) {
    const rejects = [[], []];
    const mkClient = side => ({ gone: false, socket: { destroyed: false, writableLength: 0,
      write(buf) { let len = buf[1] & 0x7f, off = 2;
        if (len === 126) { len = buf.readUInt16BE(2); off = 4; }
        try { const m = JSON.parse(buf.subarray(off, off + len).toString('utf8'));
          if (m.t === 'kick_reject') rejects[side].push(m); } catch (e) {} } } });
    const m = new Match(mkClient(0), mkClient(1));
    clearInterval(m.timer); m.msgs = []; m.kickDist = [];
    m.broadcast = o => { m.msgs.push(o);
      if (o.t === 'kick') m.kickDist.push(dist(m.ball, m.players[o.side])); };
    m.koActive = false;
    m.players[0].x = 477 - gap; m.players[0].y = 290;
    m.players[1].x = 850; m.players[1].y = 290;
    m.ball = { x: 530, y: 290, vx: 0, vy: 0 };
    m.rejects = rejects;
    return m;
  }
  const kicks = m => m.msgs.filter(o => o.t === 'kick');
  function press(m, isPass, held = true) {
    const p = m.players[0], now = Date.now();
    p.input = { x: 0, y: 0, kick: !isPass, pass: !!isPass, // parado: gap nao fecha sozinho
      kh: !isPass && held, ph: !!isPass && held, kp: isPass ? 0 : 1, pp: isPass ? 1 : 0 };
    if (isPass) { p.passPresses = 1; p.passLatch = now + 500; p.passPressAt = now;
      p.passCancelAt = held ? 0 : now + 530; p.passAim = { x: 1, y: 0 }; }
    else { p.kickPresses = 1; p.kickLatch = now + 500; p.kickPressAt = now;
      p.kickCancelAt = held ? 0 : now + 530; p.kickAim = { x: 1, y: 0 }; }
    p.lastInputAt = now;
  }
  for (const isPass of [false, true]) {
    const label = isPass ? 'PASSE' : 'CHUTE';
    let m = mk(0); press(m, isPass); m.step(1 / 60);
    check(label + ' contato exato d=53 dispara', kicks(m).length === 1 &&
      kicks(m)[0].power === (isPass ? 350 : 640) && spd(m.ball) > 250,
      'd=' + m.kickDist[0].toFixed(6) + ' spd=' + Math.round(spd(m.ball)));
    m.destroy();
    for (const gap of [0.5, 1, 2, 18, 25, 147]) {
      m = mk(gap); press(m, isPass); m.step(1 / 60);
      check(label + ' gap ' + gap + ' bloqueado', kicks(m).length === 0 && spd(m.ball) === 0,
        'd=' + (53 + gap) + ' kicks=' + kicks(m).length + ' spd=' + spd(m.ball));
      m.destroy();
    }
  }
  // antecipado: aperta com gap, corre, so dispara ao encostar
  {
    const m = mk(20); press(m, false, false);
    m.players[0].vx = 278;
    let firedAt = -1;
    for (let i = 0; i < 31; i++) { m.step(1 / 60);
      if (kicks(m).length && firedAt < 0) firedAt = i; }
    check('antecipado dispara so no contato', kicks(m).length === 1 &&
      m.kickDist[0] <= 53.000001, 'tick=' + firedAt + ' dEvento=' +
      (m.kickDist[0] || 0).toFixed(6));
    m.destroy();
  }
  // antecipado sem contato ate expirar
  {
    const m = mk(10); press(m, false, false);
    const p = m.players[0], now = Date.now();
    p.kickPressAt = now - 600; p.kickLatch = now - 100; p.kickCancelAt = now - 70;
    p.input.x = 0;
    for (let i = 0; i < 10; i++) m.step(1 / 60);
    check('antecipado expirado sem contato: nenhum efeito',
      kicks(m).length === 0 && spd(m.ball) === 0, 'kicks=' + kicks(m).length);
    m.destroy();
  }
  // swept tangente entre amostras do sub-passo
  {
    const m = mk(0);
    m.ball = { x: 530, y: 288.3, vx: 0, vy: 830 };
    press(m, false); m.step(1 / 60);
    check('swept tangente detecta contato sem expandir raio',
      kicks(m).length === 1 && m.kickDist[0] <= 53.03,
      'dEvento=' + (m.kickDist[0] || 0).toFixed(4));
    m.destroy();
  }
  // claim forjado: foto encostada, servidor com gap
  {
    const m = mk(25);
    m.applyKickClaim(0, { power: 640, eff: 640, tr: 0, age: 0, id: 1,
      bx: 505, by: 290, bvx: 620, bvy: 0, px: 452, py: 290, ax: 1, ay: 0 });
    const immediateRejects = m.rejects[0].length;
    m.players[0].pendingKickClaim.expiresAt = Date.now() - 1;
    m.step(1 / 60);
    check('claim forjado com gap oficial negado apos expirar', kicks(m).length === 0 &&
      spd(m.ball) === 0 && immediateRejects === 0 &&
      m.rejects[0][0] && m.rejects[0][0].reason === 'no_contact' &&
      m.players[0].kickResolved === 0,
      'reason=' + (m.rejects[0][0] || {}).reason + ' resolved=' + m.players[0].kickResolved);
    m.destroy();
  }
  // claim pendente: sem contato agora, dispara no contato oficial
  {
    const m = mk(10);
    m.applyKickClaim(0, { power: 350, eff: 350, tr: 100, age: 0, id: 1,
      bx: 530, by: 290, bvx: 100, bvy: -330, px: 477, py: 290, ax: 0.2, ay: -0.98 });
    const before = kicks(m).length;
    m.players[0].x = 477; m.step(1 / 60);
    check('claim pendente dispara somente no contato oficial',
      before === 0 && kicks(m).length === 1 && kicks(m)[0].power === 350,
      'antes=' + before + ' depois=' + kicks(m).length);
    m.destroy();
    const m2 = mk(10);
    m2.applyKickClaim(0, { power: 640, eff: 640, tr: 100, age: 0, id: 1,
      bx: 530, by: 290, bvx: 620, bvy: 0, px: 477, py: 290, ax: 1, ay: 0 });
    m2.players[0].pendingKickClaim.expiresAt = Date.now() - 1;
    m2.players[0].x = 477; m2.step(1 / 60);
    check('claim pendente expirado nao dispara', kicks(m2).length === 0);
    m2.destroy();
  }
  // historico autoritativo: contato real ha <200ms, bola separou
  {
    const m = mk(0); m.step(1 / 60); // registra contato d=53
    m.ball.x += 10; m.ball.vx = 100; // gap atual 10
    m.applyKickClaim(0, { power: 640, eff: 640, tr: 50, age: 0, id: 1,
      bx: 530, by: 290, bvx: 620, bvy: 0, px: 477, py: 290, ax: 1, ay: 0 });
    check('claim com contato oficial recente (historico) aceito',
      kicks(m).length === 1, 'kicks=' + kicks(m).length);
    m.destroy();
    const m2 = mk(0); m2.step(1 / 60);
    m2.contactHistory.forEach(h => { h.at = Date.now() - 201; });
    m2.ball.x += 10;
    m2.applyKickClaim(0, { power: 640, eff: 640, tr: 50, age: 0, id: 1,
      bx: 530, by: 290, bvx: 620, bvy: 0, px: 477, py: 290, ax: 1, ay: 0 });
    check('historico velho >200ms nao valida chute', kicks(m2).length === 0);
    m2.destroy();
  }
  // claim gap pequeno e claim exato
  {
    let m = mk(0.5);
    m.applyKickClaim(0, { power: 640, eff: 640, tr: 0, age: 0, id: 1,
      bx: 530, by: 290, bvx: 620, bvy: 0, px: 476.5, py: 290, ax: 1, ay: 0 });
    check('claim gap 0,5 negado', kicks(m).length === 0 &&
      m.rejects[0][0].reason === 'no_contact', 'd=53.5');
    m.destroy();
    m = mk(0);
    m.applyKickClaim(0, { power: 640, eff: 640, tr: 0, age: 0, id: 1,
      bx: 530, by: 290, bvx: 620, bvy: 0, px: 477, py: 290, ax: 1, ay: 0 });
    check('claim contato exato aceito e recalculado', kicks(m).length === 1 &&
      spd(m.ball) > 600, 'spd=' + Math.round(spd(m.ball)));
    m.destroy();
  }
  // fake/colocado/forte no contato
  for (const [kind, aim, eff] of [['fake', { x: -0.98, y: 0.2 }, 243],
      ['colocado', { x: 0.45, y: -0.45 }, 640], ['forte', { x: 0.98, y: -0.2 }, 640]]) {
    const m = mk(0), p = m.players[0];
    p.input = { x: aim.x, y: aim.y, kick: true, pass: false, kh: true, ph: false, kp: 1, pp: 0 };
    p.kickPresses = 1; p.kickLatch = Date.now() + 500; p.kickAim = aim; p.lastInputAt = Date.now();
    m.step(1 / 60);
    check('tecnica ' + kind + ' no contato', kicks(m).length === 1 &&
      kicks(m)[0].power === eff, 'power=' + (kicks(m)[0] || {}).power +
      ' spd=' + Math.round(spd(m.ball)));
    m.destroy();
  }
}

function unitClient() {
  const fx = makeClient('Unit', netCfg(0, 0, 0, 1));
  fx.setPlaying(true); fx.setCount(0); fx.setKickoffOff();
  fx.online.active = true; fx.online.goalFx = null;
  const sent = [];
  fx.online.ws = { readyState: 1, bufferedAmount: 0,
    send(s) { sent.push(JSON.parse(s)); } };
  function setup(gap) {
    fx.P.x = 477 - gap; fx.P.y = 290; fx.P.vx = 0; fx.P.vy = 0;
    fx.P.kickHeld = false; fx.P.passHeld = false;
    fx.B.x = 530; fx.B.y = 290; fx.B.vx = 0; fx.B.vy = 0;
    fx.online.cdKick = 0; fx.online.cdPass = 0;
    fx.online.armedKick = false; fx.online.armedPass = false;
    fx.setJoy(1, 0); sent.length = 0;
  }
  check('cliente online reach=53, offline reach=71',
    fx.onlineContactReach() === 53 && fx.kickReach(fx.P) === 71,
    'online=' + fx.onlineContactReach() + ' offline=' + fx.kickReach(fx.P));
  for (const power of [640, 350]) {
    setup(0);
    const ok = fx.onlineTryKick(power);
    check('cliente ' + power + ' contato exato prevê', ok && spd(fx.B) > 250 &&
      sent.length === 1 && Math.hypot(sent[0].bx - sent[0].px, sent[0].by - sent[0].py) <= 53.001,
      'spd=' + Math.round(spd(fx.B)) + ' claims=' + sent.length);
    for (const gap of [0.5, 1, 2, 18, 25]) {
      setup(gap);
      const fired = fx.onlineTryKick(power);
      check('cliente ' + power + ' gap ' + gap + ' não prevê', !fired &&
        spd(fx.B) === 0 && sent.length === 0, 'd=' + (53 + gap));
    }
  }
  // buffer antecipado + bola entrando em contato no sub-passo
  setup(18); fx.B.vx = -300; fx.setJoy(1, 0);
  fx.onlineBufferKick(640);
  const before = sent.length;
  for (let i = 0; i < 6 && !sent.length; i++) fx.onlineBallStep(1 / 60);
  check('cliente antecipado só dispara ao encostar', before === 0 &&
    sent.length === 1 && spd(fx.B) > 500,
    'claimsAntes=' + before + ' claimsDepois=' + sent.length +
    ' spd=' + Math.round(spd(fx.B)));
  // buffer expirado
  setup(0); fx.online.armedKick = true; fx.online.bufKickUntil = performance.now() - 1;
  fx.P.kickHeld = false;
  const firedExpired = fx.onlineArmedContactStep(fx.B.x, fx.B.y);
  check('cliente buffer expirado sem efeito', !firedExpired && spd(fx.B) === 0);
  // offline preservado no alcance antigo
  fx.online.active = false; setup(18); fx.P.cdKick = 0;
  const off = fx.tryKick(fx.P, 640);
  check('offline d=71 continua chutando', off && spd(fx.B) > 500,
    'spd=' + Math.round(spd(fx.B)));
  setup(18.1); fx.P.cdKick = 0;
  check('offline d=71,1 continua bloqueado', !fx.tryKick(fx.P, 640) && spd(fx.B) === 0);
}

async function approach(A, B, offset, maxMs = 5000) {
  const t0 = Date.now();
  while (Date.now() - t0 < maxMs) {
    await drive(A, B, 100, () => {
      B.setJoy(0, 0);
      const tx = A.B.x + offset, ty = A.B.y;
      const dx = tx - A.P.x, dy = ty - A.P.y, d = Math.hypot(dx, dy) || 1;
      const mag = Math.min(1, d / 25);
      A.setJoy(d < 5 ? 0 : dx / d * mag, d < 5 ? 0 : dy / d * mag);
    });
    if (Math.abs(dist(A.P, A.B) - Math.abs(offset)) < 7 && spd(A.P) < 90) break;
  }
  A.setJoy(0, 0);
  await drive(A, B, 600, () => { A.setJoy(0, 0); B.setJoy(0, 0); });
  return dist(A.P, A.B);
}

async function e2eLatency(rtt) {
  const { A, B } = await startMatch(rtt, 0, 0);
  try {
    await drive(A, B, 3400, () => { A.setJoy(0, 0); B.setJoy(0, 0); }); // barreira 3s
    // forjado longe
    A.log.length = 0; B.log.length = 0;
    const dFar = dist(A.P, A.B);
    A.onlineSend({ t: 'kick_fire', power: 640, eff: 640, age: 0, tr: 0,
      id: A.online.kickPresses + 1, bx: A.P.x + 53, by: A.P.y,
      bvx: 620, bvy: 0, px: A.P.x, py: A.P.y, ax: 1, ay: 0 });
    await drive(A, B, 1200, () => { A.setJoy(0, 0); B.setJoy(0, 0); });
    check('E2E ' + rtt + 'ms claim forjado longe negado',
      A.log.some(e => e.t === 'kick_reject' && e.reason === 'no_contact') &&
      !A.log.some(e => e.t === 'kick'),
      'dLocal=' + r1(dFar) + ' rejects=' + A.log.filter(e => e.t === 'kick_reject').length);
    // gap: para a ~65 (gap ~12), aperta na direção da bola
    const dGap = await approach(A, B, -80);
    A.log.length = 0; B.log.length = 0;
    A.setJoy(1, 0); A.kickPress(); setTimeout(() => A.kickRelease(), 60);
    await drive(A, B, 800, () => { A.setJoy(0, 0); B.setJoy(0, 0); });
    check('E2E ' + rtt + 'ms chute com gap sem efeito',
      !A.log.some(e => e.t === 'kick') && !A.log.some(e => e.t === 'kick_fire'),
      'dLocal=' + r1(dGap) + ' kicks=' + A.log.filter(e => e.t === 'kick').length +
      ' claims=' + A.log.filter(e => e.t === 'kick_fire').length);
    // contato: persegue até encostar e chuta
    A.log.length = 0; B.log.length = 0;
    let pressed = false, dPress = null;
    await drive(A, B, 5000, () => {
      B.setJoy(0, 0);
      const dx = (A.B.x - 50) - A.P.x, dy = A.B.y - A.P.y, d = Math.hypot(dx, dy) || 1;
      A.setJoy(dx / d, dy / d);
      if (!pressed && dist(A.P, A.B) <= 54) {
        pressed = true; dPress = dist(A.P, A.B);
        A.setJoy(0.98, -0.2); A.kickPress();
        setTimeout(() => A.kickRelease(), 120);
      }
    });
    check('E2E ' + rtt + 'ms contato dispara nos dois clientes',
      pressed && A.log.some(e => e.t === 'kick' && e.power === 640) &&
      B.log.some(e => e.t === 'kick' && e.power === 640),
      'dPress=' + (dPress && r1(dPress)) + ' kicksA=' +
      A.log.filter(e => e.t === 'kick').length + ' kicksB=' +
      B.log.filter(e => e.t === 'kick').length +
      ' rejects=' + A.log.filter(e => e.t === 'kick_reject').map(e => e.reason).join(','));
  } finally {
    A.online.ws && A.online.ws.close(); B.online.ws && B.online.ws.close();
  }
}

async function e2eDB(rtt) {
  const { A, B } = await startMatch(rtt, 0, 0);
  try {
    await drive(A, B, 3400, () => { A.setJoy(0, 0); B.setJoy(0, 0); });
    await approach(A, B, -52);
    A.log.length = 0; B.log.length = 0;
    let phase = 0, tPass = 0, dKickPress = null;
    await drive(A, B, 6000, () => {
      B.setJoy(0, 0);
      if (phase === 0) {
        if (dist(A.P, A.B) > 54) {
          const dx = (A.B.x - 50) - A.P.x, dy = A.B.y - A.P.y, d = Math.hypot(dx, dy) || 1;
          A.setJoy(dx / d, dy / d);
        } else {
          phase = 1; tPass = Date.now();
          A.setJoy(0.2, -0.98); A.passPress();
          setTimeout(() => A.passRelease(), 60);
        }
      } else if (phase === 1) {
        const dx = (A.B.x + A.B.vx * 0.18) - A.P.x;
        const dy = (A.B.y + A.B.vy * 0.18) - A.P.y;
        const d = Math.hypot(dx, dy) || 1;
        A.setJoy(dx / d, dy / d);
        if (Date.now() - tPass >= 120 && dist(A.P, A.B) < 95) {
          phase = 2; dKickPress = dist(A.P, A.B);
          A.setJoy(0.98, -0.2); A.kickPress();
          setTimeout(() => A.kickRelease(), 60); // tap antecipado
        }
      } else {
        const dx = (A.B.x + A.B.vx * 0.15) - A.P.x;
        const dy = (A.B.y + A.B.vy * 0.15) - A.P.y;
        const d = Math.hypot(dx, dy) || 1;
        A.setJoy(dx / d, dy / d);
      }
    });
    const powers = A.log.filter(e => e.t === 'kick').map(e => e.power);
    check('E2E DB tap antecipado ' + rtt + 'ms com contato real',
      powers.includes(350) && powers.includes(640),
      'dKickPress=' + (dKickPress && r1(dKickPress)) + ' powers=' + powers.join(',') +
      ' claims=' + A.log.filter(e => e.t === 'kick_fire').map(e => e.power).join(',') +
      ' rejects=' + A.log.filter(e => e.t === 'kick_reject').map(e => e.reason).join(','));
  } finally {
    A.online.ws && A.online.ws.close(); B.online.ws && B.online.ws.close();
  }
}

async function e2eWall(rtt) {
  const { A, B } = await startMatch(rtt, 0, 0);
  try {
    await drive(A, B, 3400, () => { A.setJoy(0, 0); B.setJoy(0, 0); });
    await approach(A, B, -52);
    A.log.length = 0; B.log.length = 0;
    let phase = 0, t1 = 0, minY = 1e9, maxY = -1e9;
    await drive(A, B, 6000, () => {
      B.setJoy(0, 0); minY = Math.min(minY, A.B.y); maxY = Math.max(maxY, A.B.y);
      if (phase === 0) {
        if (dist(A.P, A.B) > 54 || A.P.y > A.B.y + 4) {
          const dx = (A.B.x - 50) - A.P.x, dy = A.B.y - A.P.y, d = Math.hypot(dx, dy) || 1;
          A.setJoy(dx / d, dy / d);
        } else {
          phase = 1; t1 = Date.now();
          A.setJoy(0.2, -0.98); A.kickPress();
          setTimeout(() => A.kickRelease(), 60);
        }
      } else if (phase === 1) {
        const dx = (A.B.x + A.B.vx * 0.15) - A.P.x, dy = (A.B.y + A.B.vy * 0.15) - A.P.y, d = Math.hypot(dx, dy) || 1;
        A.setJoy(dx / d, dy / d);
        if (A.B.vy > 60 && dist(A.P, A.B) < 78 && Date.now() - t1 > 250) {
          phase = 2; A.setJoy(0.95, 0.3); A.kickPress();
          setTimeout(() => A.kickRelease(), 60);
        }
      } else A.setJoy(0.5, 0.2);
    });
    const powers = A.log.filter(e => e.t === 'kick').map(e => e.power);
    check('E2E tabela ' + rtt + 'ms segundo toque no contato',
      powers.length >= 2 && powers[0] === 640 && (minY < 45 || maxY > 535),
      'powers=' + powers.join(',') + ' minY=' + r1(minY) + ' maxY=' + r1(maxY) + ' ballA=' + [Math.round(A.B.x),Math.round(A.B.y),Math.round(A.B.vx),Math.round(A.B.vy)].join('/') + ' posA=' + [Math.round(A.P.x),Math.round(A.P.y)].join('/') + ' claims=' + A.log.filter(e=>e.t==='kick_fire').map(e=>e.power).join(',') + ' rejects=' + A.log.filter(e=>e.t==='kick_reject').map(e=>e.reason).join(','));
  } finally {
    A.online.ws && A.online.ws.close(); B.online.ws && B.online.ws.close();
  }
}

async function e2eFake(rtt) {
  const { A, B } = await startMatch(rtt);
  await drive(A, B, 3400, () => { A.setJoy(0, 0); B.setJoy(0, 0); });
  A.log.length = 0; B.log.length = 0;
  let pressed = false;
  await drive(A, B, 4000, () => {
    B.setJoy(0, 0);
    if (!pressed) {
      const dx = (A.B.x - 45) - A.P.x, dy = A.B.y - A.P.y, d = Math.hypot(dx, dy) || 1;
      A.setJoy(dx / d, dy / d);
      if (dist(A.P, A.B) <= 53.5) {
        pressed = true;
        A.setJoy(-0.98, 0.2); A.kickPress();
        setTimeout(() => A.kickRelease(), 80);
      }
    } else A.setJoy(-0.98, 0.2);
  });
  const powers = A.log.filter(e => e.t === 'kick').map(e => e.power);
  check('E2E fake ' + rtt + 'ms no contato', powers.includes(243),
    'powers=' + powers.join(',') + ' claims=' + A.log.filter(e=>e.t==='kick_fire').map(e=>e.power+'/'+e.eff).join(',') + ' rejects=' + A.log.filter(e=>e.t==='kick_reject').map(e=>e.reason).join(',') + ' dFinal=' + r1(dist(A.P,A.B)) + ' posA=' + [Math.round(A.P.x),Math.round(A.P.y)].join('/') + ' ballA=' + [Math.round(A.B.x),Math.round(A.B.y)].join('/'));
  A.online.ws && A.online.ws.close(); B.online.ws && B.online.ws.close();
  await sleep(200);
}
(async () => {
  const mode = process.argv[2] || 'all';
  if (mode === 'unit' || mode === 'all') { unitServer(); unitClient(); }
  if (mode === 'unit') {
    console.log(failed ? `\n${failed} FALHA(S), ${passed} OK` : `\nTODOS OK (${passed})`);
    process.exit(failed ? 1 : 0);
  }
  const srv = spawn('node', ['server.js'], { cwd: __dirname,
    env: { ...process.env, PORT: String(PORT),
      RANKED_DATA_FILE: '/tmp/x1-contato-v247-e2e-ranked.json' },
    stdio: ['ignore', 'ignore', 'pipe'] });
  let srvErr = ''; srv.stderr.on('data', d => { srvErr += d; });
  process.on('exit', () => { try { srv.kill(); } catch (e) {} });
  await sleep(700);
  if (srv.exitCode !== null) throw new Error('servidor nao subiu: ' + srvErr);
  try {
    if (!process.env.ONLY_FAKE && !process.env.ONLY_WALL) for (const rtt of [0, 60, 120, 200]) { await e2eLatency(rtt); await sleep(300); }
    if (!process.env.ONLY_FAKE && !process.env.ONLY_WALL) for (const rtt of [0, 60, 120, 200]) { await e2eDB(rtt); await sleep(300); }
    if (!process.env.ONLY_FAKE) { await e2eWall(60); await sleep(300);
    await e2eWall(200); await sleep(300); }
    if (!process.env.ONLY_WALL) { await e2eFake(60); await e2eFake(200); }
  } finally { srv.kill(); }
  console.log(failed ? `\n${failed} FALHA(S), ${passed} OK` : `\nTODOS OK (${passed})`);
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error('ERRO', e); process.exit(1); });
