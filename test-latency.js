// Teste de fluidez online com latencia simulada (proxy TCP com
// atraso nos dois sentidos) usando o script REAL do jogo.
// Uso: HTML_PATH=/tmp/index-v161.html node test-latency.js  (baseline)
//      node test-latency.js                                  (atual)
// Mede: resposta do jogador local ao input, parada ao soltar,
// saltos por frame de adversario/bola e ping exibido.
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const net = require('net');
const { spawn } = require('child_process');

const PORT = 18091, PROXY_PORT = 18092, DELAY = 75; // 75+75 = ~150ms RTT
const htmlPath = process.env.HTML_PATH ||
  path.join(__dirname, '..', '..', 'futebol-x1-apk', 'assets', 'index.html');
const html = fs.readFileSync(htmlPath, 'utf8');
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];

function ctxStub() {
  const base = { canvas: null };
  return new Proxy(base, {
    get(t, k) { if (k in t) return t[k];
      return (...a) => ({ addColorStop() {}, width: 10 }); },
    set(t, k, v) { t[k] = v; return true; }
  });
}
function elStub(id) {
  return { id: id || '', style: {}, dataset: {}, children: [],
    textContent: '', innerHTML: '', value: '', width: 300, height: 150,
    offsetWidth: 120, offsetHeight: 120, offsetLeft: 0, offsetTop: 0,
    clientWidth: 800, clientHeight: 400,
    classList: { _s: new Set(), add(c) { this._s.add(c); },
      remove(c) { this._s.delete(c); },
      toggle(c, f) { if (f) this._s.add(c); else this._s.delete(c); },
      contains(c) { return this._s.has(c); } },
    addEventListener() {}, setPointerCapture() {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 400 }),
    querySelector: () => elStub(), querySelectorAll: () => [],
    closest: () => null, getContext: () => ctxStub() };
}
const els = new Map(), store = new Map();
const sandbox = { console, setTimeout, clearTimeout, setInterval,
  clearInterval, performance, URLSearchParams, WebSocket,
  innerWidth: 800, innerHeight: 400, devicePixelRatio: 1,
  location: { search: '' },
  localStorage: { getItem: k => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)) },
  document: { getElementById: id => {
      if (!els.has(id)) els.set(id, elStub(id)); return els.get(id); },
    querySelectorAll: () => [], createElement: () => elStub() },
  addEventListener() {}, requestAnimationFrame: () => 1,
  Image: class { constructor() { this.width = 0; this.height = 0; } } };
sandbox.window = sandbox; sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(script, sandbox, { filename: 'index.html<script>' });
const evl = c => vm.runInContext(c, sandbox);
const sleep = ms => new Promise(r => setTimeout(r, ms));

// proxy com atraso fixo nos dois sentidos
function delayProxy() {
  return net.createServer(client => {
    const up = net.connect(PORT, '127.0.0.1');
    const fwd = (src, dst) => src.on('data', d => {
      const copy = Buffer.from(d);
      setTimeout(() => { if (!dst.destroyed) dst.write(copy); }, DELAY);
    });
    fwd(client, up); fwd(up, client);
    const kill = () => { client.destroy(); up.destroy(); };
    client.on('error', kill); up.on('error', kill);
    client.on('close', kill); up.on('close', kill);
  });
}

(async () => {
  const srv = spawn(process.execPath, ['server.js'],
    { env: { ...process.env, PORT: String(PORT), BOT_FILL_MS: '60000', RANKED_DATA_FILE: '/tmp/x1-ranked-test.json' },
      cwd: __dirname, stdio: ['ignore', 'pipe', 'pipe'] });
  const proxy = delayProxy();
  await new Promise(r => proxy.listen(PROXY_PORT, '127.0.0.1', r));
  try {
    await sleep(500);
    store.set('fx1server', 'ws://127.0.0.1:' + PROXY_PORT);
    sandbox.startOnlineQueue();
    await sleep(400);
    const rival = new WebSocket('ws://127.0.0.1:' + PORT);
    let rivalState = null;
    rival.onopen = () => rival.send(JSON.stringify({ t: 'queue', name: 'Rival' }));
    rival.onmessage = ev => { const m = JSON.parse(ev.data);
      if (m.t === 'state') rivalState = m; };
    const t0 = Date.now();
    while (!evl('online.active')) {
      if (Date.now() - t0 > 8000) throw new Error('nao pareou');
      await sleep(50);
    }
    console.log('pareado, lado', evl('online.side'), '| RTT simulado ~' + DELAY * 2 + 'ms');

    // rival anda em circulo p/ medir suavidade do adversario
    let rivalTimer = setInterval(() => {
      const a = Date.now() / 700;
      if (rival.readyState === 1) rival.send(JSON.stringify(
        { t: 'input', x: Math.cos(a), y: Math.sin(a), kick: false, pass: false }));
    }, 33);

    const frames = [];
    let respMs = null, stopMs = null, kickMs = null;
    const xStart = evl('P.x');
    const runStart = Date.now();
    let phase = 0, phaseAt = 0, xAtInput = 0, ballVxAtKick = 0;
    // loop de frames ~60fps por ~7s
    while (Date.now() - runStart < 7000) {
      const now = Date.now() - runStart;
      if (phase === 0 && now > 600) { // comeca a correr p/ direita (bola)
        phase = 1; phaseAt = now; xAtInput = evl('P.x');
        evl('joyVec.x=1;joyVec.y=0');
      } else if (phase === 1) {
        if (respMs === null && evl('P.x') - xAtInput > 5) respMs = now - phaseAt;
        if (now - phaseAt > 900) { // chuta conduzindo a bola
          phase = 2; phaseAt = now; ballVxAtKick = evl('B.vx');
          evl('P.kickHeld=true'); sandbox.onlineSendInput(true);
        }
      } else if (phase === 2) {
        if (kickMs === null && Math.abs(evl('B.vx')) > 300) kickMs = now - phaseAt;
        if (now - phaseAt > 700) { // solta tudo em velocidade
          phase = 3; phaseAt = now;
          evl('P.kickHeld=false;joyVec.x=0;joyVec.y=0');
          sandbox.onlineSendInput(true);
        }
      } else if (phase === 3) {
        if (stopMs === null && Math.abs(evl('P.vx')) < 30) stopMs = now - phaseAt;
      }
      sandbox.onlineStep(1 / 60);
      frames.push({ t: now, px: evl('P.x'), cx: evl('C.x'), cy: evl('C.y'),
        bx: evl('B.x'), by: evl('B.y') });
      await sleep(16);
    }
    clearInterval(rivalTimer);
    let maxJumpC = 0, maxJumpB = 0, maxJumpP = 0;
    for (let i = 1; i < frames.length; i++) {
      const f = frames[i], g = frames[i - 1];
      if (f.t < 800) continue;
      const jc = Math.hypot(f.cx - g.cx, f.cy - g.cy);
      const jb = Math.hypot(f.bx - g.bx, f.by - g.by);
      const jp = Math.abs(f.px - g.px);
      if (jc < 40) maxJumpC = Math.max(maxJumpC, jc);
      if (jb < 40) maxJumpB = Math.max(maxJumpB, jb);
      if (jp < 40) maxJumpP = Math.max(maxJumpP, jp);
    }
    const ping = evl('typeof online.ping!=="undefined"?online.ping:null');
    console.log('resposta input->jogador anda 5px:', respMs, 'ms');
    console.log('soltar analogico->jogador freia:', stopMs, 'ms');
    console.log('chute->bola sai forte:', kickMs, 'ms (vx bola antes', Math.round(ballVxAtKick) + ')');
    console.log('maior salto/frame: jogador', maxJumpP.toFixed(1),
      'px | adversario', maxJumpC.toFixed(1), 'px | bola', maxJumpB.toFixed(1), 'px');
    console.log('ping medido pelo cliente:', ping === null ? 'sem medicao' : Math.round(ping) + 'ms');
    console.log('pos final jogador', evl('P.x').toFixed(0),
      '| servidor (via rival)', rivalState ? rivalState.players[evl('online.side')].x : '?',
      '| bola cliente', evl('B.x').toFixed(0),
      '| bola servidor', rivalState ? rivalState.ball.x : '?');
    rival.close(); sandbox.onlineStop();
    srv.kill(); proxy.close();
    process.exit(0);
  } catch (e) {
    srv.kill(); proxy.close();
    console.error('ERRO', e.message);
    process.exit(1);
  }
})();
