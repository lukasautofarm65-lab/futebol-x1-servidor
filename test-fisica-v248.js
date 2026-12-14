// v2.48 FISICA ONLINE = OFFLINE: deterministico offline x
// servidor x predicao cliente (mesmo estado/inputs por tick),
// unidade claim/pending/history/fwdBall e E2E 2 clientes reais
// vs servidor local RTT 0/60/120/200ms (+jitter/perda/reconexao).
// Uso: node test-fisica-v248.js [unit|e2e|all]
'use strict';
const fs = require('fs'), vm = require('vm'), net = require('net'),
      crypto = require('crypto'), { spawn } = require('child_process');
const PORT = 18248;
const html = fs.readFileSync(process.env.HOME + '/workspace/futebol-x1-apk/assets/index.html', 'utf8');
let script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
script += `;globalThis.__fx={online,P,C,B,cfg,onlineConnect,onlineSend,onlineStep,onlineTick,
 kickPress,kickRelease,passPress,passRelease,step,physicsTick,buildPlayers,resetPositions,
 onlineTryKick,onlinePressAction,onlineFwdBall,tryKick,kickReach,onlineApplyGoal,onlineApplyKickoffReset,
 setJoy(x,y){joyVec.x=x;joyVec.y=y},
 setPlayers(a){players=a},setCount(v){count=v},setPlaying(v){playing=v},
 setKickoffOff(){kickoff.active=false},
 setOp(o){globalThis.__op=o},setOpArmed(v){globalThis.__opArmed=!!v},
 setup(o){playing=true;paused=false;count=0;score=[0,0];goalFx=null;goldenGoal=false;
  lastTouch=null;timeLeft=180;physAcc=0;
  humanTeam=o.side||0;players=[P,C];P.team=humanTeam;C.team=1-humanTeam;
  kickoff={team:o.koSide||0,active:!!o.ko,t:o.ko?3:0,vaiT:0};
  for(const [pl,s] of [[P,o.p],[C,o.c]]){pl.x=s[0];pl.y=s[1];pl.vx=s[2];pl.vy=s[3];
   pl.face=s[4];pl.cdKick=0;pl.cdPass=0;pl.aiCd=0;pl.aimHeld=false;pl.cmdVx=0;pl.cmdVy=0;
   pl.bt=0;pl.px=pl.x;pl.py=pl.y;pl.rx=pl.x;pl.ry=pl.y;}
  P.kickHeld=false;P.passHeld=false;P.kickArmed=false;C.kickHeld=false;C.passHeld=false;
  B.x=o.b[0];B.y=o.b[1];B.vx=o.b[2];B.vy=o.b[3];B.wind=!!o.wind;B.rollX=0;B.rollY=0;
  B.px=B.x;B.py=B.y;B.rx=B.x;B.ry=B.y;joyVec.x=0;joyVec.y=0;
  globalThis.__op={x:0,y:0,kh:false,ph:false};globalThis.__opArmed=false;
  online.active=!!o.online;online.side=humanTeam;online.goalFx=null;online.targets=null;
  online.hist=[];online.seq=0;online.errX=0;online.errY=0;online.cErrX=0;online.cErrY=0;
  online.ballErrX=0;online.ballErrY=0;online.armedKick=false;online.opArmedKick=false;
  online.opIn=null;online.opKickSeen=0;online.opPassSeen=0;online.kickPresses=0;
  online.passPresses=0;online.confKickId=0;online.confPassId=0;online.kickAt=0;
  online.acc=0;online.lastSend=0;online._sentX=undefined;online._sentKick=undefined;
  online.lastStateRef=null;online._opRef=null;online._ballRef=null;
  online._opTick=undefined;online._ballTick=undefined;online.stateBuf=[];},
 snap(){return {p:[P.x,P.y,P.vx,P.vy,P.face,P.cdKick,P.cdPass],
  c:[C.x,C.y,C.vx,C.vy,C.face,C.cdKick,C.cdPass],
  b:[B.x,B.y,B.vx,B.vy,B.wind?1:0],score:[score[0],score[1]],
  goal:(goalFx||online.goalFx)?1:0,ko:kickoff.active?1:0};},
 patchBot(){updateBots=function(dt){const op=globalThis.__op||{x:0,y:0};
   C.aimHeld=!!(op.kh||op.ph);
   if(op.passEdge)tryKick(C,PASS_POWER,{x:op.x,y:op.y});
   if(op.kh&&globalThis.__opArmed){
    if(tryKick(C,KICK_POWER,{x:op.x,y:op.y}))globalThis.__opArmed=false;}
   if(!op.kh)globalThis.__opArmed=false;
   if(!C.aiVec)C.aiVec={x:0,y:0};C.aiVec.x=op.x;C.aiVec.y=op.y;};},
 get score(){return score},get goalFx(){return goalFx},get kickoff(){return kickoff}};`;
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
            if (['kick','kick_reject','goal','kickoff_reset'].includes(m.t))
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
      if (m.t === 'kick_fire') this.log.push({ dir: 'out', t: m.t, power: m.power, eff: m.eff, id: m.id, at: Date.now() });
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
  const fx = sandbox.__fx; fx.cfg.name = name; els.name.value = name; fx.log = log; fx.sent = [];
  return fx;
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
const q = (arr, p) => { const a = [...arr].sort((x, y) => x - y);
  return a.length ? a[Math.min(a.length - 1, Math.floor(p * a.length))] : 0; };
const r1 = v => +v.toFixed(1);
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const spd = o => Math.hypot(o.vx, o.vy);
let passed = 0, failed = 0;
function check(name, cond, extra) {
  if (cond) { passed++; console.log('  OK  ' + name + (extra ? ' — ' + extra : '')); }
  else { failed++; console.log('  FALHA ' + name + (extra ? ' — ' + extra : '')); }
}

// ================= deterministico =================
process.env.RANKED_DATA_FILE = '/tmp/x1-fisica-v248-ranked.json';
const srvMod = require('./server.js');
const { Match, ACTION_R, COLLISION_R, CLAIM_PENDING_MS, ACTION_HISTORY_MS } = srvMod;

function mkServer(o) {
  const rejects = [[], []];
  const mkClient = side => ({ gone: false, socket: { destroyed: false, writableLength: 0,
    write(buf) { let len = buf[1] & 0x7f, off = 2;
      if (len === 126) { len = buf.readUInt16BE(2); off = 4; }
      try { const m = JSON.parse(buf.subarray(off, off + len).toString('utf8'));
        if (m.t === 'kick_reject') rejects[side].push(m); } catch (e) {} } } });
  const m = new Match(mkClient(0), mkClient(1));
  clearInterval(m.timer); m.msgs = []; m.broadcast = x => m.msgs.push(x);
  m.koActive = !!o.ko; m.koSide = o.koSide || 0;
  m.koUntil = Date.now() + (o.ko ? 3000 : -1000);
  m.timeLeft = 180; m.score = [0, 0]; m.goalSeq = null; m._goalScorer = -1;
  const setP = (p, s) => { p.x = s[0]; p.y = s[1]; p.vx = s[2]; p.vy = s[3]; p.face = s[4];
    p.kickCd = 0; p.passCd = 0; p.kickArmed = false; p.kickPresses = 0; p.passPresses = 0;
    p.kickResolved = 0; p.passResolved = 0; p.kickClaimId = -1; p.passClaimId = -1;
    p.pendingKickClaim = null; p.pendingPassClaim = null; p.lastInputAt = Date.now();
    p.input = { x: 0, y: 0, kick: false, pass: false, kh: false, ph: false, kp: 0, pp: 0 }; };
  setP(m.players[0], o.p); setP(m.players[1], o.c);
  m.ball = { x: o.b[0], y: o.b[1], vx: o.b[2], vy: o.b[3], wind: !!o.wind };
  m.actionHistory.head = 0; m.actionHistory.count = 0;
  m.rejects = rejects;
  return m;
}
function srvSnap(m) {
  const pp = p => [p.x, p.y, p.vx, p.vy, p.face, p.kickCd, p.passCd];
  return { p: pp(m.players[0]), c: pp(m.players[1]),
    b: [m.ball.x, m.ball.y, m.ball.vx, m.ball.vy, m.ball.wind ? 1 : 0],
    score: [...m.score], goal: m.goalSeq ? 1 : 0, ko: m.koActive ? 1 : 0 };
}
function claimFor(m, side, isPass, id, aim) {
  const p = m.players[side], b = m.ball;
  const dx = b.x - p.x, dy = b.y - p.y, d = Math.hypot(dx, dy);
  const ux = d > 0.001 ? dx / d : Math.cos(p.face);
  const uy = d > 0.001 ? dy / d : Math.sin(p.face);
  const am = Math.hypot(aim.x, aim.y);
  const fake = !isPass && am > 0.25 && d > ACTION_R * 0.82 &&
    (ux * aim.x + uy * aim.y) / am < -0.35;
  let mx = fake ? ux * 0.35 + aim.x * 0.65 : ux * 0.65 + aim.x * 0.35;
  let my = fake ? uy * 0.35 + aim.y * 0.65 : uy * 0.65 + aim.y * 0.35;
  const mm = Math.hypot(mx, my) || 1; mx /= mm; my /= mm;
  const power = isPass ? 350 : 640, eff = Math.round(fake ? power * 0.38 : power);
  return { power, eff, id, bx: b.x, by: b.y, bvx: mx * eff, bvy: my * eff,
    px: p.x, py: p.y, ax: aim.x, ay: aim.y };
}
const IN = o => Object.assign({ x: 0, y: 0, kh: false, ph: false }, o || {});

let OFF = null, ON = null;
function runScenario(sc) {
  OFF.setup(Object.assign({}, sc.setup, { online: false }));
  ON.setup(Object.assign({}, sc.setup, { online: true }));
  ON.sent.length = 0;
  ON.online.ws = { readyState: 1, bufferedAmount: 0,
    send(s) { ON.sent.push(JSON.parse(s)); } };
  const srv = mkServer(sc.setup);
  let pKp = 0, pPp = 0, cKp = 0, cPp = 0, msgIdx = 0, koTicks = 0;
  let maxDiv = 0, maxCdDiv = 0, divTick = -1, nan = false, minBody = 1e9;
  for (let t = 0; t < sc.ticks; t++) {
    const pin = IN(sc.p ? sc.p(t, OFF) : null), cin = IN(sc.c ? sc.c(t, OFF) : null);
    for (const inp of [pin, cin]) { const mm = Math.hypot(inp.x, inp.y);
      if (mm > 1) { inp.x /= mm; inp.y /= mm; } }
    if (pin.pressKick) pKp++; if (pin.pressPass) pPp++;
    if (cin.pressKick) cKp++; if (cin.pressPass) cPp++;
    // servidor: estado pre-tick p/ claims (ordem lado 0, lado 1)
    const pre = [0, 1].map(side => {
      const p = srv.players[side];
      return { d: Math.hypot(srv.ball.x - p.x, srv.ball.y - p.y),
        cdKick: p.kickCd, cdPass: p.passCd };
    });
    const setInp = (side, inp, kp, pp) => {
      const p = srv.players[side];
      p.input = { x: inp.x, y: inp.y, kick: !!inp.kh, pass: !!inp.ph,
        kh: !!inp.kh, ph: !!inp.ph, kp, pp };
      p.kickPresses = Math.max(p.kickPresses, kp);
      p.passPresses = Math.max(p.passPresses, pp);
      p.lastInputAt = Date.now();
    };
    setInp(0, pin, pKp, pPp); setInp(1, cin, cKp, cPp);
    const pressSrv = (side, inp, kp, pp) => {
      const p = srv.players[side];
      if (inp.pressKick) {
        if (pre[side].d <= ACTION_R && pre[side].cdKick <= 0 && !srv.goalSeq)
          srv.applyKickClaim(side, claimFor(srv, side, false, kp, inp));
        else if (inp.kh) p.kickArmed = true;
      }
      if (inp.pressPass && pre[side].d <= ACTION_R &&
          pre[side].cdPass <= 0 && !srv.goalSeq)
        srv.applyKickClaim(side, claimFor(srv, side, true, pp, inp));
      if (inp.releaseKick) p.kickArmed = false;
    };
    pressSrv(0, pin, pKp, pPp); pressSrv(1, cin, cKp, cPp);
    if (srv.koActive) { koTicks++; if (koTicks > 180) srv.koUntil = Date.now() - 1; } // offline libera no 181o decremento
    else koTicks = 0;
    // offline (humano + rival controlado no lugar do bot)
    OFF.setJoy(pin.x, pin.y);
    OFF.setOp(Object.assign({}, cin, { passEdge: !!cin.pressPass }));
    if (cin.pressKick && cin.kh) OFF.setOpArmed(true);
    if (cin.releaseKick) OFF.setOpArmed(false);
    if (pin.pressKick) OFF.kickPress();
    if (pin.pressPass) OFF.passPress();
    if (pin.releaseKick) OFF.kickRelease();
    if (pin.releasePass) OFF.passRelease();
    // predicao cliente
    ON.setJoy(pin.x, pin.y);
    ON.online.opIn = { x: cin.x, y: cin.y, aim: !!(cin.kh || cin.ph),
      kh: !!cin.kh, ph: !!cin.ph, kp: cKp, pp: cPp };
    if (pin.pressKick) ON.kickPress();
    if (pin.pressPass) ON.passPress();
    if (pin.releaseKick) ON.kickRelease();
    if (pin.releasePass) ON.passRelease();
    OFF.step(1 / 60);
    ON.onlineStep(1 / 60);
    srv.step(1 / 60);
    for (; msgIdx < srv.msgs.length; msgIdx++) {
      const m = srv.msgs[msgIdx];
      if (m.t === 'goal') ON.onlineApplyGoal(m);
      else if (m.t === 'kickoff_reset') ON.onlineApplyKickoffReset(m);
    }
    const so = OFF.snap(), sn = ON.snap(), ss = srvSnap(srv);
    for (const k of ['p', 'c', 'b']) {
      for (let i = 0; i < so[k].length; i++) {
        const vals = [so[k][i], sn[k][i], ss[k][i]];
        if (!vals.every(Number.isFinite)) nan = true;
        const div = Math.max(...vals) - Math.min(...vals);
        if (i >= 5) { if (div > maxCdDiv) maxCdDiv = div; }
        else if (div > maxDiv) { maxDiv = div; divTick = t; }
      }
    }
    if (so.score.join() !== sn.score.join() || so.score.join() !== ss.score.join() ||
        so.goal !== sn.goal || so.goal !== ss.goal || so.ko !== sn.ko || so.ko !== ss.ko) {
      maxDiv = Math.max(maxDiv, 999); divTick = t;
    }
    minBody = Math.min(minBody, dist(OFF.P, OFF.C));
  }
  const kicksSrv = srv.msgs.filter(o => o.t === 'kick').map(o => o.power);
  const claimsOn = ON.sent.filter(o => o.t === 'kick_fire').map(o => o.power);
  const claimsEff = ON.sent.filter(o => o.t === 'kick_fire').map(o => o.eff);
  const res = { maxDiv, maxCdDiv, divTick, nan, minBody, kicksSrv, claimsOn, claimsEff,
    ballSpd: spd(srv.ball), score: [...srv.score] };
  srv.destroy();
  check('det ' + sc.name, !nan && maxDiv < (sc.tol || 1e-4) && maxCdDiv <= 1 / 60 + 1e-9,
    'maxDiv=' + maxDiv.toExponential(2) + ' @tick' + divTick +
    ' cdDiv=' + maxCdDiv.toFixed(4) + ' kicksSrv=' + kicksSrv.join(',') +
    ' claimsOn=' + claimsOn.join(',') + ' minBody=' + r1(minBody));
  if (sc.expect) sc.expect(res);
  return res;
}

function deterministic() {
  OFF = makeClient('Off', netCfg(0, 0, 0, 1)); OFF.patchBot();
  ON = makeClient('On', netCfg(0, 0, 0, 2));
  const FAR_C = [850, 120, 0, 0, Math.PI], FAR_P = [210, 460, 0, 0, 0];
  runScenario({ name: 'aceleracao/freio/reversao/curva', ticks: 300,
    setup: { p: [300, 290, 0, 0, 0], c: [760, 290, 0, 0, Math.PI], b: [530, 100, 0, 0] },
    p: t => IN(t < 60 ? { x: 1, y: 0 } : t < 120 ? { x: 0.7, y: 0.7 } :
      t < 180 ? { x: -1, y: 0.2 } : t < 240 ? { x: 0, y: 0 } : { x: 0.2, y: -1 }),
    c: t => IN(t < 90 ? { x: -1, y: 0.3 } : t < 180 ? { x: 0.4, y: -0.9 } : { x: 0, y: 0 }) });
  runScenario({ name: 'conducao/empurrao', ticks: 240,
    setup: { p: [430, 290, 200, 0, 0], c: [700, 200, -100, 60, Math.PI], b: [483, 290, 120, 0] },
    p: () => IN({ x: 1, y: 0.15 }), c: () => IN({ x: -0.8, y: 0.4 }) });
  runScenario({ name: 'jogador-bola colisao', ticks: 180,
    setup: { p: [400, 290, 0, 0, 0], c: [660, 290, 0, 0, Math.PI], b: [530, 290, -620, 140] },
    p: () => IN({}), c: () => IN({}) });
  runScenario({ name: 'jogador-jogador', ticks: 240,
    setup: { p: [430, 290, 0, 0, 0], c: [630, 300, 0, 0, Math.PI], b: [530, 90, 0, 0] },
    p: t => IN(t < 150 ? { x: 1, y: 0.1 } : { x: 0.3, y: -1 }),
    c: t => IN(t < 150 ? { x: -1, y: -0.1 } : { x: -0.3, y: 1 }) });
  runScenario({ name: 'parede/tabela', ticks: 240,
    setup: { p: [300, 460, 0, 0, 0], c: FAR_C, b: [530, 200, 180, -620] },
    p: () => IN({ x: 0.6, y: -0.8 }), c: () => IN({}) });
  runScenario({ name: 'poste', ticks: 240,
    setup: { p: FAR_P, c: [850, 460, 0, 0, Math.PI], b: [950, 150, 620, 180] },
    p: () => IN({}), c: () => IN({}) });
  runScenario({ name: 'rede (atras do gol)', ticks: 240,
    setup: { p: FAR_P, c: [850, 460, 0, 0, Math.PI], b: [1090, 150, -220, 160] },
    p: () => IN({}), c: () => IN({}) });
  // tol 0.05: pin do gol viaja arredondado a 0.1 na msg (transporte)
  runScenario({ name: 'gol/comemoracao/kickoff', ticks: 420, tol: 0.05,
    setup: { p: [700, 290, 180, 40, 0], c: [900, 180, -120, 0, Math.PI], b: [1000, 290, 700, 0] },
    p: () => IN({ x: 1, y: 0 }), c: () => IN({ x: -1, y: 0 }),
    expect: r => check('det gol placar 1x0 apos reset', r.score[0] === 1 && r.score[1] === 0) });
  runScenario({ name: 'kickoff barreira 3s', ticks: 300, setup: { ko: true, koSide: 0,
      p: [424, 290, 0, 0, 0], c: [636, 290, 0, 0, Math.PI], b: [530, 290, 0, 0] },
    p: () => IN({ x: 1, y: 0 }), c: () => IN({ x: -1, y: 0 }) });
  for (const isPass of [false, true]) {
    const label = isPass ? 'PASSE' : 'CHUTE';
    runScenario({ name: label + ' d=71 dispara', ticks: 90,
      setup: { p: [459, 290, 0, 0, 0], c: FAR_C, b: [530, 290, 0, 0] },
      p: t => IN({ x: 0.98, y: -0.2, kh: !isPass && t < 6, ph: isPass && t < 6,
        pressKick: !isPass && t === 0, pressPass: isPass && t === 0,
        releaseKick: !isPass && t === 6, releasePass: isPass && t === 6 }),
      c: () => IN({}),
      expect: r => check('det ' + label + ' d=71 evento', r.kicksSrv.length === 1) });
    runScenario({ name: label + ' d=71.001 nao dispara', ticks: 90,
      setup: { p: [458.999, 290, 0, 0, 0], c: FAR_C, b: [530, 290, 0, 0] },
      p: t => IN({ x: 0, y: 0, kh: !isPass && t < 30, ph: isPass && t < 30,
        pressKick: !isPass && t === 0, pressPass: isPass && t === 0,
        releaseKick: !isPass && t === 30, releasePass: isPass && t === 30 }),
      c: () => IN({}),
      expect: r => check('det ' + label + ' d=71.001 sem evento/claim',
        r.kicksSrv.length === 0 && r.claimsOn.length === 0) });
  }
  const fakeD = ACTION_R * 0.82;
  for (const [d, eff] of [[fakeD - 0.01, 640], [fakeD + 0.01, 243], [65, 243]]) {
    runScenario({ name: 'fake d=' + d.toFixed(3), ticks: 60,
      setup: { p: [530 - d, 290, 0, 0, 0], c: FAR_C, b: [530, 290, 0, 0] },
      p: t => IN({ x: -0.98, y: 0.2, kh: t < 6, pressKick: t === 0, releaseKick: t === 6 }),
      c: () => IN({}),
      expect: r => check('det fake d=' + d.toFixed(3) + ' eff=' + eff,
        r.kicksSrv[0] === eff && r.claimsEff[0] === eff,
        'kicks=' + r.kicksSrv.join(',') + ' claimEff=' + r.claimsEff.join(',')) });
  }
  runScenario({ name: 'passe fora nao dispara depois', ticks: 110,
    setup: { p: [440, 290, 0, 0, 0], c: FAR_C, b: [530, 290, 0, 0] },
    p: t => IN({ x: 1, y: 0, ph: t < 90, pressPass: t === 0, releasePass: t === 90 }),
    c: () => IN({}),
    expect: r => check('det passe fora sem evento/claim',
      r.kicksSrv.length === 0 && r.claimsOn.length === 0) });
  runScenario({ name: 'chute segurado arma e dispara ao entrar', ticks: 90,
    setup: { p: [440, 290, 0, 0, 0], c: FAR_C, b: [530, 290, 0, 0] },
    p: t => IN({ x: 1, y: 0, kh: t < 80, pressKick: t === 0, releaseKick: t === 80 }),
    c: () => IN({}),
    expect: r => check('det chute armado evento 640', r.kicksSrv.join() === '640') });
  runScenario({ name: 'chute soltar desarma', ticks: 110,
    setup: { p: [440, 290, 0, 0, 0], c: FAR_C, b: [530, 290, 0, 0] },
    p: t => IN({ x: 1, y: 0, kh: t < 2, pressKick: t === 0, releaseKick: t === 2 }),
    c: () => IN({}),
    expect: r => check('det chute desarmado sem evento/claim',
      r.kicksSrv.length === 0 && r.claimsOn.length === 0) });
  runScenario({ name: 'DB passe->chute', ticks: 110,
    setup: { p: [477, 290, 120, 0, 0], c: FAR_C, b: [530, 290, 0, 0] },
    p: (t, fx) => { if (t < 8) return IN({ x: 0.2, y: -0.98, ph: t < 4,
        pressPass: t === 0, releasePass: t === 4 });
      const dx = (fx.B.x + fx.B.vx * 0.18) - fx.P.x;
      const dy = (fx.B.y + fx.B.vy * 0.18) - fx.P.y;
      const d = Math.hypot(dx, dy) || 1;
      return IN({ x: dx / d, y: dy / d, kh: t >= 16 && t < 70,
        pressKick: t === 16, releaseKick: t === 70 }); },
    c: () => IN({}),
    expect: r => check('det DB eventos 350,640', r.kicksSrv.join() === '350,640',
      'kicks=' + r.kicksSrv.join(',')) });
  let tabelaPressed = false;
  runScenario({ name: 'tabela segundo toque', ticks: 85,
    setup: { p: [530, 170, 0, 0, -Math.PI / 2], c: FAR_C, b: [530, 110, 0, 0] },
    p: (t, fx) => { if (t < 6) return IN({ x: 0.2, y: -0.98, kh: true,
        pressKick: t === 0, releaseKick: t === 6 });
      const dx = (fx.B.x + fx.B.vx * 0.15) - fx.P.x;
      const dy = (fx.B.y + fx.B.vy * 0.15) - fx.P.y;
      const d = Math.hypot(dx, dy) || 1;
      if (!tabelaPressed && t > 40 &&
          Math.hypot(fx.B.x - fx.P.x, fx.B.y - fx.P.y) <= 71) {
        tabelaPressed = true;
        return IN({ x: 0.95, y: 0.3, kh: true, pressKick: true }); }
      if (tabelaPressed) return IN({ x: 0.95, y: 0.3, kh: t < 160,
        releaseKick: t === 160 });
      return IN({ x: dx / d, y: dy / d, releaseKick: t === 6 }); },
    c: () => IN({}),
    expect: r => check('det tabela 2 toques 640', r.kicksSrv.filter(x => x === 640).length >= 2,
      'kicks=' + r.kicksSrv.join(',')) });
  runScenario({ name: 'rival chute d=65', ticks: 90,
    setup: { p: FAR_P, c: [595, 290, 0, 0, Math.PI], b: [530, 290, 0, 0] },
    p: () => IN({}),
    c: t => IN({ x: -0.98, y: -0.2, kh: t < 6, pressKick: t === 0, releaseKick: t === 6 }),
    expect: r => check('det rival chute evento', r.kicksSrv.join() === '640') });
  runScenario({ name: 'rival passe d=65', ticks: 90,
    setup: { p: FAR_P, c: [595, 290, 0, 0, Math.PI], b: [530, 290, 0, 0] },
    p: () => IN({}),
    c: t => IN({ x: -0.98, y: 0.2, ph: t < 6, pressPass: t === 0, releasePass: t === 6 }),
    expect: r => check('det rival passe evento', r.kicksSrv.join() === '350') });
  runScenario({ name: 'dois chutes mesmo tick (sem disputa)', ticks: 90,
    setup: { p: [465, 290, 0, 0, 0], c: [595, 290, 0, 0, Math.PI], b: [530, 290, 0, 0] },
    p: t => IN({ x: 1, y: 0, kh: t < 6, pressKick: t === 0, releaseKick: t === 6 }),
    c: t => IN({ x: -1, y: 0, kh: t < 6, pressKick: t === 0, releaseKick: t === 6 }),
    expect: r => check('det dois chutes mesmo tick', r.kicksSrv.join() === '640,640',
      'kicks=' + r.kicksSrv.join(',')) });
  runScenario({ name: 'degenerado centro/face chute', ticks: 120,
    setup: { p: [530, 290, 0, 0, 0.7], c: FAR_C, b: [530, 290, 0, 0] },
    p: t => IN({ x: Math.cos(0.7), y: Math.sin(0.7), kh: t < 6,
      pressKick: t === 0, releaseKick: t === 6 }),
    c: () => IN({}) });
  runScenario({ name: 'degenerado centro/face separacao', ticks: 120,
    setup: { p: [530, 290, 0, 0, 0.7], c: FAR_C, b: [530, 290, 0, 0] },
    p: () => IN({}), c: () => IN({}) });
  runScenario({ name: 'prensa parede', ticks: 240,
    setup: { p: [500, 40, 260, 0, 0], c: [560, 40, -260, 0, Math.PI], b: [530, 18, 0, 0] },
    p: () => IN({ x: 1, y: 0 }), c: () => IN({ x: -1, y: 0 }) });
}

// ================= unidade =================
function unit() {
  check('constantes ACTION_R=71 COLLISION_R=53', ACTION_R === 71 && COLLISION_R === 53,
    'ACTION_R=' + ACTION_R + ' COLLISION_R=' + COLLISION_R +
    ' pendingMs=' + CLAIM_PENDING_MS + ' historyMs=' + ACTION_HISTORY_MS);
  check('cliente sem regra 53/buffer/swept',
    !/onlineContactReach|ONLINE_CONTACT|bufKickUntil|bufPassUntil|armedPass|onlineArmedContactStep/.test(html));
  const fx = makeClient('Unit', netCfg(0, 0, 0, 3));
  check('cliente kickReach=71', fx.kickReach(fx.P) === 71);
  // claim forjado: foto 65, oficial 106, age/tr nao afrouxam
  {
    const m = mkServer({ p: [424, 290, 0, 0, 0], c: [636, 290, 0, 0, Math.PI], b: [530, 290, 0, 0] });
    const t0 = Date.now();
    m.applyKickClaim(0, { power: 640, eff: 640, id: 1, age: 0, tr: 10000,
      bx: 489, by: 290, bvx: 620, bvy: 0, px: 424, py: 290, ax: 1, ay: 0 });
    const pend = m.players[0].pendingKickClaim;
    check('forjado foto65/oficial106 pending curto server-side',
      !!pend && pend.expiresAt - t0 <= CLAIM_PENDING_MS + 5 &&
      m.msgs.filter(o => o.t === 'kick').length === 0,
      'janela=' + (pend && (pend.expiresAt - t0)) + 'ms');
    pend.expiresAt = Date.now() - 1; m.step(1 / 60);
    check('forjado expirado negado no_contact sem efeito',
      m.msgs.filter(o => o.t === 'kick').length === 0 && spd(m.ball) === 0 &&
      m.rejects[0].some(r => r.reason === 'no_contact'));
    m.destroy();
  }
  // foto alem de 71.002 negada na hora
  {
    const m = mkServer({ p: [459, 290, 0, 0, 0], c: [850, 120, 0, 0, Math.PI], b: [530, 290, 0, 0] });
    m.applyKickClaim(0, { power: 640, eff: 640, id: 1, bx: 530.01, by: 290,
      bvx: 620, bvy: 0, px: 459, py: 290, ax: 1, ay: 0 });
    check('foto d=71.01 negada na hora', !m.players[0].pendingKickClaim &&
      m.rejects[0].some(r => r.reason === 'no_contact'));
    m.destroy();
  }
  // pending legitimo: geometria oficial confirma dentro da janela
  {
    const m = mkServer({ p: [450, 290, 0, 0, 0], c: [850, 120, 0, 0, Math.PI], b: [530, 290, 0, 0] });
    m.applyKickClaim(0, { power: 640, eff: 640, id: 1, bx: 530, by: 290,
      bvx: 620, bvy: 0, px: 465, py: 290, ax: 1, ay: 0 });
    const before = m.msgs.filter(o => o.t === 'kick').length;
    m.players[0].x = 465; m.step(1 / 60);
    check('pending confirma ao oficial entrar em 71',
      before === 0 && m.msgs.filter(o => o.t === 'kick').length === 1);
    m.destroy();
  }
  // historico oficial recente valida; velho nao
  {
    const m = mkServer({ p: [465, 290, 0, 0, 0], c: [850, 120, 0, 0, Math.PI], b: [530, 290, 0, 0] });
    m.step(1 / 60); // registra d=65
    m.ball.x = 560; m.ball.vx = 100; // oficial agora d=95
    m.applyKickClaim(0, { power: 640, eff: 640, id: 1, bx: 530, by: 290,
      bvx: 620, bvy: 0, px: 465, py: 290, ax: 1, ay: 0 });
    check('historico oficial <=71 valida claim em transito',
      m.msgs.filter(o => o.t === 'kick').length === 1);
    m.destroy();
    const m2 = mkServer({ p: [465, 290, 0, 0, 0], c: [850, 120, 0, 0, Math.PI], b: [530, 290, 0, 0] });
    m2.step(1 / 60);
    for (const slot of m2.actionHistory.buf) slot.at -= ACTION_HISTORY_MS + 50;
    m2.ball.x = 560;
    m2.applyKickClaim(0, { power: 640, eff: 640, id: 1, bx: 530, by: 290,
      bvx: 620, bvy: 0, px: 465, py: 290, ax: 1, ay: 0 });
    check('historico velho nao valida (pending sem disparo)',
      m2.msgs.filter(o => o.t === 'kick').length === 0 && !!m2.players[0].pendingKickClaim);
    m2.destroy();
  }
  // fake disparado na predicao (foto d=65) honrado mesmo se o
  // oficial esta a 53: eff nunca maior que o do aperto
  {
    const m = mkServer({ p: [477, 290, 0, 0, 0], c: [850, 120, 0, 0, Math.PI], b: [530, 290, 0, 0] });
    m.applyKickClaim(0, { power: 640, eff: 243, id: 1, bx: 530, by: 290,
      bvx: -200, bvy: 50, px: 465, py: 290, ax: -0.98, ay: 0.2 });
    const k = m.msgs.filter(o => o.t === 'kick');
    check('fake da predicao honrado (eff243, oficial d=53)',
      k.length === 1 && k[0].power === 243, 'kicks=' + k.map(o => o.power).join(','));
    m.destroy();
  }
  // passe sem latch de input; chute release desarma
  {
    const m = mkServer({ p: [465, 290, 0, 0, 0], c: [850, 120, 0, 0, Math.PI], b: [530, 290, 0, 0] });
    const p = m.players[0];
    p.input = { x: 1, y: 0, kick: false, pass: true, kh: false, ph: true, kp: 0, pp: 1 };
    p.passPresses = 1; p.lastInputAt = Date.now();
    m.step(1 / 60);
    check('passe so input (sem claim) nao dispara', m.msgs.filter(o => o.t === 'kick').length === 0);
    p.input = { x: 1, y: 0, kick: false, pass: false, kh: false, ph: false, kp: 1, pp: 1 };
    p.kickPresses = 1; p.kickArmed = true; p.lastInputAt = Date.now();
    m.step(1 / 60);
    check('chute kh=false desarma sem disparar',
      m.msgs.filter(o => o.t === 'kick').length === 0 && !p.kickArmed);
    m.destroy();
  }
  // duplicado/cooldown idempotencia
  {
    const m = mkServer({ p: [465, 290, 0, 0, 0], c: [850, 120, 0, 0, Math.PI], b: [530, 290, 0, 0] });
    const claim = id => ({ power: 640, eff: 640, id, bx: 530, by: 290,
      bvx: 620, bvy: 0, px: 465, py: 290, ax: 1, ay: 0 });
    m.applyKickClaim(0, claim(1));
    m.ball = { x: 530, y: 290, vx: 0, vy: 0, wind: false };
    m.applyKickClaim(0, claim(1)); // duplicado
    m.applyKickClaim(0, claim(2)); // cooldown
    check('claim duplicado nao duplica; cooldown barra',
      m.msgs.filter(o => o.t === 'kick').length === 1 &&
      m.rejects[0].some(r => r.reason === 'cooldown'));
    m.destroy();
  }
  // reset servidor/cliente
  {
    const m = mkServer({ p: [424, 290, 0, 0, 0], c: [636, 290, 0, 0, Math.PI], b: [530, 290, 0, 0] });
    const p = m.players[0];
    p.kickPresses = 7; p.passPresses = 3; p.ack = 42; p.pendingAck = 45;
    p.kickArmed = true; p.input = { x: 1, y: 0, kick: true, pass: true, kh: true, ph: true, kp: 7, pp: 3 };
    m.resetPositions(1);
    const np = m.players[0];
    check('reset servidor zera held/armed/input, preserva contadores/ack',
      !np.kickArmed && np.input.x === 0 && !np.input.kh && !np.input.ph &&
      np.kickPresses === 7 && np.passPresses === 3 && np.ack === 42 && np.pendingAck === 45 &&
      np.face === 0 && m.players[1].face === Math.PI);
    m.destroy();
    fx.setup({ online: true, p: [424, 290, 0, 0, 0], c: [636, 290, 0, 0, Math.PI], b: [530, 290, 0, 0] });
    fx.online.kickPresses = 7; fx.online.passPresses = 3; fx.online.seq = 42;
    fx.P.kickHeld = true; fx.P.passHeld = true; fx.online.armedKick = true;
    fx.onlineApplyKickoffReset({ koSide: 1, koMs: 3000 });
    check('reset cliente zera held/armed, preserva contadores/seq',
      !fx.P.kickHeld && !fx.P.passHeld && !fx.online.armedKick &&
      fx.online.kickPresses === 7 && fx.online.seq === 42 && fx.B.x === 530);
  }
  // onlineFwdBall = bola offline sozinha
  for (const [name, b0] of [
    ['parede', [530, 120, 180, -620]], ['poste', [950, 150, 620, 180]],
    ['rede', [1090, 150, -220, 160]], ['abertura/caixa', [1010, 205, 500, 60]],
    ['parada<7', [530, 290, 6, 0]], ['drag', [300, 290, 640, -200]]]) {
    fx.setup({ online: false, p: [100, 520, 0, 0, 0], c: [960, 60, 0, 0, Math.PI], b: b0 });
    const fwd = fx.onlineFwdBall({ x: b0[0], y: b0[1], vx: b0[2], vy: b0[3] }, 0.5);
    const fr = [fwd.x, fwd.y, fwd.vx, fwd.vy];
    fx.setPlayers([fx.P]);
    for (let i = 0; i < 30; i++) fx.physicsTick();
    const div = Math.max(Math.abs(fr[0] - fx.B.x), Math.abs(fr[1] - fx.B.y),
      Math.abs(fr[2] - fx.B.vx), Math.abs(fr[3] - fx.B.vy));
    check('fwdBall ' + name + ' = offline', div < 1e-9, 'div=' + div.toExponential(2));
  }
}

// ================= E2E =================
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
  return { A, B, code };
}
function drive(A, B, ms, fn) {
  return new Promise(resolve => {
    const t0 = Date.now(); let last = performance.now();
    const samples = []; let prevBall = null, maxJump = 0;
    const iv = setInterval(() => {
      const now = performance.now();
      const dt = Math.min(0.05, (now - last) / 1000); last = now;
      const t = (Date.now() - t0) / 1000;
      fn(t, A, B);
      A.onlineStep(dt); B.onlineStep(dt);
      if (prevBall) maxJump = Math.max(maxJump,
        Math.hypot(A.B.x - prevBall[0], A.B.y - prevBall[1]));
      prevBall = [A.B.x, A.B.y];
      samples.push({
        ballDiv: Math.hypot(A.B.x - B.B.x, A.B.y - B.B.y),
        bodySep: Math.hypot(A.P.x - A.C.x, A.P.y - A.C.y),
        ballIn: A.B.x > -90 && A.B.x < 1150 && A.B.y > 10 && A.B.y < 570,
        nan: [A.B.x, A.B.y, B.B.x, B.B.y, A.P.x, B.P.x].some(v => !Number.isFinite(v)) });
      if (Date.now() - t0 >= ms) { clearInterval(iv); samples.maxJump = maxJump; resolve(samples); }
    }, 1000 / 90);
  });
}
async function approach(A, B, offset, maxMs = 9000) {
  // espera a bola acalmar p/ aproximacao estavel em qualquer RTT
  const tw = Date.now();
  while (spd(A.B) > 70 && Date.now() - tw < 6000)
    await drive(A, B, 150, () => { A.setJoy(0, 0); B.setJoy(0, 0); });
  const t0 = Date.now();
  while (Date.now() - t0 < maxMs) {
    await drive(A, B, 100, () => {
      B.setJoy(0, 0);
      const tx = A.B.x + offset, ty = A.B.y;
      const dx = tx - A.P.x, dy = ty - A.P.y, d = Math.hypot(dx, dy) || 1;
      const mag = Math.min(1, d / 25);
      A.setJoy(d < 5 ? 0 : dx / d * mag, d < 5 ? 0 : dy / d * mag);
    });
    if (Math.abs(dist(A.P, A.B) - Math.abs(offset)) < 4 && spd(A.P) < 80) break;
  }
  A.setJoy(0, 0);
  await drive(A, B, 300, () => { A.setJoy(0, 0); B.setJoy(0, 0); });
  return dist(A.P, A.B);
}
const kicksOf = fx => fx.log.filter(e => e.t === 'kick').map(e => e.power);
const claimsOf = fx => fx.log.filter(e => e.t === 'kick_fire').map(e => e.power);

async function e2eLatency(rtt) {
  const { A, B } = await startMatch(rtt, 0, 0);
  const allSamples = [];
  try {
    allSamples.push(...await drive(A, B, 3400, () => { A.setJoy(0, 0); B.setJoy(0, 0); }));
    // forjado alem de 71
    A.log.length = 0; B.log.length = 0;
    A.onlineSend({ t: 'kick_fire', power: 640, eff: 640, id: A.online.kickPresses + 1,
      bx: A.P.x + 65, by: A.P.y, bvx: 620, bvy: 0, px: A.P.x, py: A.P.y, ax: 1, ay: 0 });
    allSamples.push(...await drive(A, B, 900, () => { A.setJoy(0, 0); B.setJoy(0, 0); }));
    check('E2E ' + rtt + 'ms claim forjado alem71 negado',
      A.log.some(e => e.t === 'kick_reject' && e.reason === 'no_contact') &&
      kicksOf(A).length === 0,
      'rejects=' + A.log.filter(e => e.t === 'kick_reject').map(e => e.reason).join(','));
    // fora de 71: nao dispara
    const dOut = await approach(A, B, -84);
    A.log.length = 0; B.log.length = 0;
    A.setJoy(1, 0); A.kickPress(); setTimeout(() => A.kickRelease(), 60);
    allSamples.push(...await drive(A, B, 800, () => { A.setJoy(0, 0); B.setJoy(0, 0); }));
    check('E2E ' + rtt + 'ms chute fora71 sem efeito',
      kicksOf(A).length === 0 && claimsOf(A).length === 0,
      'dLocal=' + r1(dOut));
    // dentro de 71 sem encostar: dispara nos dois
    const dIn = await approach(A, B, -65);
    A.log.length = 0; B.log.length = 0;
    A.setJoy(0.98, -0.2); A.kickPress(); setTimeout(() => A.kickRelease(), 80);
    allSamples.push(...await drive(A, B, 1200, () => { A.setJoy(0, 0); B.setJoy(0, 0); }));
    check('E2E ' + rtt + 'ms chute d~65 (sem encostar) dispara nos dois',
      kicksOf(A).includes(640) && kicksOf(B).includes(640) && dIn > 54 && dIn <= 72,
      'dLocal=' + r1(dIn) + ' kicksA=' + kicksOf(A).join(',') + ' kicksB=' + kicksOf(B).join(','));
    // DB
    await approach(A, B, -52);
    A.log.length = 0; B.log.length = 0;
    let phase = 0, tPass = 0, dKick = null;
    allSamples.push(...await drive(A, B, 6000, () => {
      B.setJoy(0, 0);
      if (phase === 0) {
        if (dist(A.P, A.B) > 60) {
          const dx = (A.B.x - 50) - A.P.x, dy = A.B.y - A.P.y, d = Math.hypot(dx, dy) || 1;
          A.setJoy(dx / d, dy / d);
        } else { phase = 1; tPass = Date.now();
          A.setJoy(0.2, -0.98); A.passPress(); setTimeout(() => A.passRelease(), 60); }
      } else if (phase === 1) {
        const dx = (A.B.x + A.B.vx * 0.18) - A.P.x, dy = (A.B.y + A.B.vy * 0.18) - A.P.y;
        const d = Math.hypot(dx, dy) || 1; A.setJoy(dx / d, dy / d);
        if (Date.now() - tPass >= 100 && dist(A.P, A.B) <= 62) {
          phase = 2; dKick = dist(A.P, A.B);
          A.setJoy(0.98, -0.2); A.kickPress(); setTimeout(() => A.kickRelease(), 350);
        }
      } else {
        const dx = (A.B.x + A.B.vx * 0.15) - A.P.x, dy = (A.B.y + A.B.vy * 0.15) - A.P.y;
        const d = Math.hypot(dx, dy) || 1; A.setJoy(dx / d, dy / d);
      }
    }));
    check('E2E ' + rtt + 'ms DB 350->640',
      kicksOf(A).includes(350) && kicksOf(A).includes(640),
      'dKick=' + (dKick && r1(dKick)) + ' kicks=' + kicksOf(A).join(',') +
      ' rejects=' + A.log.filter(e => e.t === 'kick_reject').map(e => e.reason).join(','));
    // fake d>58.22
    let dFake = 0;
    for (let i = 0; i < 12; i++) {
      await approach(A, B, -66);
      await drive(A, B, 700, () => { A.setJoy(0, 0); B.setJoy(0, 0); });
      dFake = dist(A.P, A.B);
      if (dFake > 61 && dFake <= 69) break;
    }
    A.log.length = 0; B.log.length = 0;
    let fakePressed = false;
    allSamples.push(...await drive(A, B, 3500, () => {
      B.setJoy(0, 0);
      if (fakePressed) { A.setJoy(-0.5, 0); return; }
      const dx = A.B.x - A.P.x, dy = A.B.y - A.P.y, d = Math.hypot(dx, dy) || 1;
      if (d > 69) A.setJoy(dx / d * 0.7, dy / d * 0.7);
      else if (d < 60) A.setJoy(-dx / d * 0.5, -dy / d * 0.5);
      else { fakePressed = true; dFake = d;
        A.setJoy(-0.98, 0.2); A.kickPress();
        setTimeout(() => A.kickRelease(), 80); }
    }));
    check('E2E ' + rtt + 'ms fake 243', kicksOf(A).includes(243),
      'dLocal=' + r1(dFake) + ' dTelaB=' + r1(dist(B.C, B.B)) + ' kicks=' + kicksOf(A).join(','));
    // tabela segundo toque
    await approach(A, B, -52);
    A.log.length = 0; B.log.length = 0;
    let ph2 = 0, t1 = 0, minY = 1e9, maxY = -1e9, wallDir = -1;
    allSamples.push(...await drive(A, B, 8000, () => {
      B.setJoy(0, 0); minY = Math.min(minY, A.B.y); maxY = Math.max(maxY, A.B.y);
      if (ph2 === 0) {
        if (dist(A.P, A.B) > 60) {
          const dx = (A.B.x - 50) - A.P.x, dy = A.B.y - A.P.y, d = Math.hypot(dx, dy) || 1;
          A.setJoy(dx / d, dy / d);
        } else { ph2 = 1; t1 = Date.now(); wallDir = A.B.y <= 290 ? -1 : 1;
          A.setJoy(0.2, 0.98 * wallDir); A.kickPress();
          setTimeout(() => A.kickRelease(), 60); }
      } else if (ph2 === 1) {
        const dx = (A.B.x + A.B.vx * 0.15) - A.P.x, dy = (A.B.y + A.B.vy * 0.15) - A.P.y;
        const d = Math.hypot(dx, dy) || 1; A.setJoy(dx / d, dy / d);
        if (A.B.vy * wallDir < -40 && dist(A.P, A.B) <= 70 &&
            Date.now() - t1 > 250) {
          ph2 = 2; A.setJoy(0.95, -0.3 * wallDir); A.kickPress();
          setTimeout(() => A.kickRelease(), 250);
        }
      } else A.setJoy(0.5, 0.2);
    }));
    check('E2E ' + rtt + 'ms tabela segundo toque',
      kicksOf(A).length >= 2 && (minY < 60 || maxY > 520),
      'kicks=' + kicksOf(A).join(',') + ' minY=' + r1(minY) + ' maxY=' + r1(maxY));
    const divs = allSamples.map(x => x.ballDiv);
    check('E2E ' + rtt + 'ms divergencia/saltos sem NaN/atravessar',
      !allSamples.some(x => x.nan) && allSamples.every(x => x.ballIn) &&
      Math.min(...allSamples.map(x => x.bodySep)) > 65,
      'ballDiv med=' + r1(q(divs, 0.5)) + ' p95=' + r1(q(divs, 0.95)) +
      ' max=' + r1(Math.max(...divs)) + ' minBodySep=' +
      r1(Math.min(...allSamples.map(x => x.bodySep))));
  } finally {
    A.online.ws && A.online.ws.close(); B.online.ws && B.online.ws.close();
    await sleep(250);
  }
}
async function e2eGoal(rtt) {
  const { A, B } = await startMatch(rtt, 0, 0);
  try {
    await drive(A, B, 3400, () => { A.setJoy(0, 0); B.setJoy(0, 1); });
    await approach(A, B, -60);
    A.log.length = 0; B.log.length = 0;
    let shot = false;
    await drive(A, B, 9000, () => {
      B.setJoy(0, 1);
      if (!shot) { shot = true; A.setJoy(1, 0); A.kickPress();
        setTimeout(() => A.kickRelease(), 80); }
      else A.setJoy(0.5, 0);
    });
    check('E2E ' + rtt + 'ms gol + kickoff_reset nos dois',
      A.log.some(e => e.t === 'goal') && B.log.some(e => e.t === 'goal') &&
      A.log.some(e => e.t === 'kickoff_reset'),
      'scoreA=' + A.score.join('x') + ' ballA=' + Math.round(A.B.x) + ',' + Math.round(A.B.y));
  } finally {
    A.online.ws && A.online.ws.close(); B.online.ws && B.online.ws.close();
    await sleep(250);
  }
}
async function e2eJitterLoss() {
  const { A, B } = await startMatch(120, 40, 0.02);
  try {
    await drive(A, B, 3600, () => { A.setJoy(0, 0); B.setJoy(0, 0); });
    let d = 0;
    for (let i = 0; i < 8; i++) {
      await approach(A, B, -65);
      await drive(A, B, 700, () => { A.setJoy(0, 0); B.setJoy(0, 0); });
      d = dist(A.P, A.B);
      if (d > 58 && d <= 70) break;
    }
    A.log.length = 0; B.log.length = 0;
    A.setJoy(0.98, -0.2); A.kickPress(); setTimeout(() => A.kickRelease(), 100);
    const samples = await drive(A, B, 2500, () => { A.setJoy(0, 0); B.setJoy(0, 0); });
    check('E2E jitter40/perda2% chute d~65 dispara',
      kicksOf(A).includes(640) && kicksOf(B).includes(640) &&
      !samples.some(x => x.nan),
      'dLocal=' + r1(d) + ' kicksA=' + kicksOf(A).join(',') +
      ' ballDivP95=' + r1(q(samples.map(x => x.ballDiv), 0.95)));
  } finally {
    A.online.ws && A.online.ws.close(); B.online.ws && B.online.ws.close();
    await sleep(250);
  }
}
async function e2eReconnect() {
  const { A, B, code } = await startMatch(60, 0, 0);
  let B2 = null;
  try {
    await drive(A, B, 3400, () => { A.setJoy(1, 0); B.setJoy(-1, 0); });
    B.online.ws.close();
    await sleep(500);
    B2 = makeClient('Bob', netCfg(60, 0, 0, 999));
    await new Promise(res => B2.onlineConnect(res));
    B2.onlineSend({ t: 'join_code', code, name: 'Bob' });
    await sleep(1200);
    const samples = await drive(A, B2, 1500, () => { A.setJoy(0, 1); B2.setJoy(0, -1); });
    check('E2E reconexao curta retoma partida',
      B2.online.active && !samples.some(x => x.nan),
      'active=' + B2.online.active + ' side=' + B2.online.side);
  } finally {
    A.online.ws && A.online.ws.close();
    if (B2 && B2.online.ws) B2.online.ws.close();
    await sleep(250);
  }
}

(async () => {
  const mode = process.argv[2] || 'all';
  if (mode === 'unit' || mode === 'all') { deterministic(); unit(); }
  if (mode === 'unit') {
    console.log(failed ? `\n${failed} FALHA(S), ${passed} OK` : `\nTODOS OK (${passed})`);
    process.exit(failed ? 1 : 0);
  }
  const srv = spawn('node', ['server.js'], { cwd: __dirname,
    env: { ...process.env, PORT: String(PORT),
      RANKED_DATA_FILE: '/tmp/x1-fisica-v248-e2e-ranked.json' },
    stdio: ['ignore', 'ignore', 'pipe'] });
  let srvErr = ''; srv.stderr.on('data', d => { srvErr += d; });
  process.on('exit', () => { try { srv.kill(); } catch (e) {} });
  await sleep(700);
  if (srv.exitCode !== null) throw new Error('servidor nao subiu: ' + srvErr);
  try {
    const only = process.argv[3] && process.argv[3] !== 'jitter'
      ? process.argv[3].split(',').map(Number) : null;
    if (process.argv[3] === 'jitter') { await e2eJitterLoss(); await e2eReconnect(); }
    else {
      for (const rtt of (only || [0, 60, 120, 200])) await e2eLatency(rtt);
      if (!only) { await e2eGoal(0); await e2eGoal(200);
        await e2eJitterLoss(); await e2eReconnect(); }
    }
  } finally { srv.kill(); }
  console.log(failed ? `\n${failed} FALHA(S), ${passed} OK` : `\nTODOS OK (${passed})`);
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error('ERRO', e); process.exit(1); });
