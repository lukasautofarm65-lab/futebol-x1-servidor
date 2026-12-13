// Futebol X1 — servidor autoritativo (Fase 1), zero dependencias.
// Node >= 18. Uso local: PORT=8080 node server.js
// Render: a plataforma injeta PORT; o servico escuta em 0.0.0.0:$PORT
// e responde GET /health (health check do render.yaml).
// Protocolo (JSON por WebSocket):
//   cliente -> {t:"queue", name:"Lucas"}        entra na fila
//   cliente -> {t:"input", seq, x:-1..1, y:-1..1, kick:bool, pass:bool}
//   cliente -> {t:"ping", ts}  servidor -> {t:"pong", ts}
//   servidor -> {t:"waiting"} | {t:"matched", side:0|1, opponent:"nome"}
//   servidor -> {t:"state", tick, ball:{x,y,vx,vy}, players:[{x,y,vx,vy,ack},...], score:[a,b]}
//     ack = seq do ultimo input recebido daquele jogador (v1.63:
//     o cliente reaplica os inputs > ack sobre a posicao oficial)
//   servidor -> {t:"goal", scorer:0|1, score:[a,b]} | {t:"opponent_left"}
'use strict';
const http = require('http');
const crypto = require('crypto');

const PORT = Number(process.env.PORT || 8080);
const BOT_FILL_MS = Number(process.env.BOT_FILL_MS || 20000); // fila vazia -> bot
const TICK_HZ = 60, SNAP_HZ = 60; // v1.65: broadcast 30->60Hz (bola/rival sem degrau de 33ms; estado ~150B, CPU medida folgada)

// Mesmas dimensoes/constantes-base do cliente v1.60 (assets/index.html)
const W = 1060, H = 580, GOAL = 196, GOAL_DEPTH = 82;
const PLAYER_R = 36, BALL_R = 17; // mesmos raios visuais do cliente (P.r/B.r)
const PLAYER_MAX = 278, BALL_MAX = 830;
// v1.65: mesmo modelo de velocidade do cliente offline
const PLAYER_ACCEL = 11.0, PLAYER_BRAKE = 11.5, PLAYER_GRIP = 10.0,
      PLAYER_REVERSE = 14.0, AIM_SLOW = 0.85, INPUT_DEADZONE = 0.1;
const KICK_REACH = PLAYER_R + BALL_R + 18; // 71, igual ao offline
const KICK_LATCH_MS = 300; // toque rapido nao se perde entre ticks
const BALL_ROLL = 30, BALL_DRAG_LIN = 0.68, BALL_DRAG_QUAD = 0.00034;
const WALL_REST = 0.68;

const clamp = (v, a, b) => v < a ? a : v > b ? b : v;

// ---------- WebSocket minimo (RFC 6455, frames de texto) ----------
function wsAccept(req, socket) {
  const key = req.headers['sec-websocket-key'];
  if (!key) { socket.destroy(); return null; }
  const accept = crypto.createHash('sha1')
    .update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\n' +
    'Connection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
  socket.setNoDelay(true);
  return socket;
}
function wsSend(socket, obj) {
  if (!socket || socket.destroyed) return;
  const payload = Buffer.from(JSON.stringify(obj));
  const len = payload.length;
  let head;
  if (len < 126) { head = Buffer.alloc(2); head[1] = len; }
  else if (len < 65536) { head = Buffer.alloc(4); head[1] = 126; head.writeUInt16BE(len, 2); }
  else { head = Buffer.alloc(10); head[1] = 127; head.writeBigUInt64BE(BigInt(len), 2); }
  head[0] = 0x81; // FIN + texto
  try { socket.write(Buffer.concat([head, payload])); } catch (e) { /* cliente caiu */ }
}
function wsAttach(socket, onMessage, onClose) {
  let buf = Buffer.alloc(0), closed = false;
  const close = () => { if (!closed) { closed = true; onClose(); } };
  socket.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    for (;;) {
      if (buf.length < 2) return;
      const opcode = buf[0] & 0x0f;
      const masked = (buf[1] & 0x80) !== 0;
      let len = buf[1] & 0x7f, off = 2;
      if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
      else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); off = 10; }
      if (len > 65536) { socket.destroy(); return; } // anti-abuso
      const maskLen = masked ? 4 : 0;
      if (buf.length < off + maskLen + len) return;
      let payload = buf.subarray(off + maskLen, off + maskLen + len);
      if (masked) {
        const mask = buf.subarray(off, off + 4);
        payload = Buffer.from(payload);
        for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
      }
      buf = buf.subarray(off + maskLen + len);
      if (opcode === 0x8) { socket.end(); close(); return; }        // close
      if (opcode === 0x9) {                                          // ping -> pong
        const pong = Buffer.from([0x8a, payload.length]);
        try { socket.write(Buffer.concat([pong, payload])); } catch (e) {}
        continue;
      }
      if (opcode === 0x1) {
        try { onMessage(JSON.parse(payload.toString('utf8'))); } catch (e) { /* ignora lixo */ }
      }
    }
  });
  socket.on('close', close);
  socket.on('error', close);
}

// ---------- Partida ----------
function newPlayer(side) {
  return { x: side === 0 ? W * 0.40 : W * 0.60, y: H / 2, vx: 0, vy: 0,
           input: { x: 0, y: 0, kick: false, pass: false }, kickCd: 0, ack: 0,
           kickLatch: 0, passLatch: 0, prevKick: false, prevPass: false };
}
// v1.65: velocidade igual ao offline (accel/freio/grip/reversao/mira)
function stepPlayerVelocity(p, inp, dt) {
  const m = Math.hypot(inp.x, inp.y);
  let tx = 0, ty = 0;
  if (m > INPUT_DEADZONE) {
    const mag = Math.min(1, m);
    const speed = PLAYER_MAX * ((inp.kick || inp.pass) ? AIM_SLOW : 1);
    tx = inp.x / m * mag * speed; ty = inp.y / m * mag * speed;
  }
  const dvx = tx - p.vx, dvy = ty - p.vy, sp = Math.hypot(p.vx, p.vy);
  if (sp < 1) {
    const k = 1 - Math.exp(-PLAYER_ACCEL * dt);
    p.vx += dvx * k; p.vy += dvy * k;
  } else {
    const ux = p.vx / sp, uy = p.vy / sp;
    const par = dvx * ux + dvy * uy, perx = dvx - par * ux, pery = dvy - par * uy;
    const targetAlong = tx * ux + ty * uy;
    const ratePar = m <= INPUT_DEADZONE ? PLAYER_BRAKE
      : (targetAlong < 0 ? PLAYER_REVERSE : (par >= 0 ? PLAYER_ACCEL : 7.5));
    const kPar = 1 - Math.exp(-ratePar * dt), kPer = 1 - Math.exp(-PLAYER_GRIP * dt);
    p.vx += par * ux * kPar + perx * kPer;
    p.vy += par * uy * kPar + pery * kPer;
  }
  if (m <= INPUT_DEADZONE && Math.hypot(p.vx, p.vy) < 4) { p.vx = 0; p.vy = 0; }
  const cap = PLAYER_MAX * 1.28, ns = Math.hypot(p.vx, p.vy);
  if (ns > cap) { p.vx *= cap / ns; p.vy *= cap / ns; }
}
class Match {
  constructor(a, b) { // b pode ser null = bot
    this.clients = [a, b];
    this.players = [newPlayer(0), newPlayer(1)];
    this.ball = { x: W / 2, y: H / 2, vx: 0, vy: 0 };
    this.score = [0, 0];
    this.tick = 0;
    this.dead = false;
    this.timer = setInterval(() => this.step(1 / TICK_HZ), 1000 / TICK_HZ);
  }
  resetPositions() {
    const acks = this.players.map(p => p.ack || 0); // ack nao volta p/ 0
    this.players = [newPlayer(0), newPlayer(1)];
    this.players.forEach((p, i) => { p.ack = acks[i]; });
    this.ball = { x: W / 2, y: H / 2, vx: 0, vy: 0 };
  }
  botInput() { // bot simples: persegue a bola, chuta perto dela
    const p = this.players[1], b = this.ball;
    const dx = b.x - p.x, dy = b.y - p.y, d = Math.hypot(dx, dy) || 1;
    p.input = { x: dx / d, y: dy / d, kick: d < PLAYER_R + BALL_R + 6, pass: false };
  }
  step(dt) {
    if (this.dead) return;
    this.tick++;
    if (!this.clients[1]) this.botInput();
    for (let i = 0; i < 2; i++) {
      const p = this.players[i], inp = p.input;
      stepPlayerVelocity(p, inp, dt);
      p.x = clamp(p.x + p.vx * dt, -60, W + 60);   // jogador pode sair na grama
      p.y = clamp(p.y + p.vy * dt, -60, H + 60);
      p.kickCd = Math.max(0, p.kickCd - dt);
      // v1.65: latch de chute/passe na borda de subida (300ms):
      // toque rapido entre ticks nao se perde; segurar nao repete
      const nowMs = Date.now();
      if (inp.kick && !p.prevKick) p.kickLatch = nowMs + KICK_LATCH_MS;
      if (inp.pass && !p.prevPass) p.passLatch = nowMs + KICK_LATCH_MS;
      p.prevKick = !!inp.kick; p.prevPass = !!inp.pass;
      const wantKick = nowMs < p.kickLatch, wantPass = nowMs < p.passLatch;
      const b = this.ball;
      const dx = b.x - p.x, dy = b.y - p.y;
      const d = Math.hypot(dx, dy), min = PLAYER_R + BALL_R;
      // v1.65: chute/passe no alcance do offline (71), nao so encostado
      if ((wantKick || wantPass) && p.kickCd <= 0 && d <= KICK_REACH) {
        const ux = d > 0.001 ? dx / d : (i === 0 ? 1 : -1);
        const uy = d > 0.001 ? dy / d : 0;
        const power = wantKick ? 640 : 350; // CHUTE/PASSE do cliente v1.60
        const im = Math.hypot(inp.x, inp.y);
        const ax = im > 0.1 ? ux * 0.65 + (inp.x / im) * 0.35 : ux;
        const ay = im > 0.1 ? uy * 0.65 + (inp.y / im) * 0.35 : uy;
        const am = Math.hypot(ax, ay) || 1;
        b.vx = (ax / am) * power + p.vx * 0.35;
        b.vy = (ay / am) * power + p.vy * 0.35;
        p.kickCd = 0.35; p.kickLatch = 0; p.passLatch = 0;
      } else if (d > 0 && d < min) {
        const ux = dx / d, uy = dy / d;
        b.x = p.x + ux * min; b.y = p.y + uy * min;
        const vn = (b.vx - p.vx) * ux + (b.vy - p.vy) * uy;
        if (vn < -420) { // bloqueio de chute forte: rebate no corpo
          b.vx -= 1.35 * vn * ux; b.vy -= 1.35 * vn * uy;
        } else if (Math.hypot(b.vx, b.vy) < 420) { // conducao curta
          b.vx = p.vx * 1.15 + ux * 60;
          b.vy = p.vy * 1.15 + uy * 60;
        }
      }
    }
    // corpo a corpo: separacao + troca parcial de impulso
    {
      const a = this.players[0], c = this.players[1];
      const dx = c.x - a.x, dy = c.y - a.y;
      const d = Math.hypot(dx, dy), min = PLAYER_R * 2;
      if (d > 0 && d < min) {
        const ux = dx / d, uy = dy / d, push = (min - d) / 2;
        a.x -= ux * push; a.y -= uy * push;
        c.x += ux * push; c.y += uy * push;
        const rel = (c.vx - a.vx) * ux + (c.vy - a.vy) * uy;
        if (rel < 0) {
          const j = -rel * 0.7; // elasticidade moderada do contato
          a.vx -= ux * j; a.vy -= uy * j;
          c.vx += ux * j; c.vy += uy * j;
        }
      }
    }
    // bola
    const b = this.ball;
    const sp = Math.hypot(b.vx, b.vy);
    if (sp > 0) {
      const drag = BALL_ROLL + BALL_DRAG_LIN * sp + BALL_DRAG_QUAD * sp * sp;
      const ns = Math.max(0, Math.min(BALL_MAX, sp - drag * dt));
      b.vx *= ns / sp; b.vy *= ns / sp;
    }
    b.x += b.vx * dt; b.y += b.vy * dt;
    const gy0 = H / 2 - GOAL / 2, gy1 = H / 2 + GOAL / 2;
    if (b.y < BALL_R) { b.y = BALL_R; b.vy = Math.abs(b.vy) * WALL_REST; }
    if (b.y > H - BALL_R) { b.y = H - BALL_R; b.vy = -Math.abs(b.vy) * WALL_REST; }
    if (b.x < BALL_R && !(b.y > gy0 && b.y < gy1)) { b.x = BALL_R; b.vx = Math.abs(b.vx) * WALL_REST; }
    if (b.x > W - BALL_R && !(b.y > gy0 && b.y < gy1)) { b.x = W - BALL_R; b.vx = -Math.abs(b.vx) * WALL_REST; }
    // postes (R=8 no cliente): rebote circular
    for (const [px, py] of [[0, gy0], [0, gy1], [W, gy0], [W, gy1]]) {
      const dx = b.x - px, dy = b.y - py;
      const d = Math.hypot(dx, dy), min = BALL_R + 8;
      if (d > 0 && d < min) {
        const ux = dx / d, uy = dy / d;
        b.x = px + ux * min; b.y = py + uy * min;
        const vn = b.vx * ux + b.vy * uy;
        if (vn < 0) { b.vx -= (1 + 0.72) * vn * ux; b.vy -= (1 + 0.72) * vn * uy; }
      }
    }
    // gol: cruzou a linha dentro da boca
    if (b.x < -GOAL_DEPTH / 2 || b.x > W + GOAL_DEPTH / 2) {
      const scorer = b.x < 0 ? 1 : 0;
      this.score[scorer]++;
      this.broadcast({ t: 'goal', scorer, score: this.score });
      this.resetPositions();
    }
    if (this.tick % (TICK_HZ / SNAP_HZ) === 0) {
      this.broadcast({ t: 'state', tick: this.tick,
        ball: { x: +b.x.toFixed(1), y: +b.y.toFixed(1), vx: +b.vx.toFixed(1), vy: +b.vy.toFixed(1) },
        players: this.players.map(p => ({ x: +p.x.toFixed(1), y: +p.y.toFixed(1),
                                           vx: +p.vx.toFixed(1), vy: +p.vy.toFixed(1),
                                           ack: p.ack || 0 })),
        score: this.score });
    }
  }
  broadcast(obj) { for (const c of this.clients) if (c) wsSend(c.socket, obj); }
  destroy() { this.dead = true; clearInterval(this.timer); }
}

// ---------- Fila / conexoes ----------
let waiting = null; // {client, since, timer}
const matches = new Set();
function startMatch(a, b) {
  const m = new Match(a, b);
  matches.add(m);
  a.match = m; a.side = 0;
  wsSend(a.socket, { t: 'matched', side: 0, opponent: b ? b.name : 'Bot (treino)' });
  if (b) { b.match = m; b.side = 1;
           wsSend(b.socket, { t: 'matched', side: 1, opponent: a.name }); }
  console.log('partida iniciada:', a.name, 'vs', b ? b.name : 'BOT', '| ativas:', matches.size);
}
function joinQueue(client) {
  if (waiting && waiting.client !== client && !waiting.client.gone) {
    const other = waiting.client;
    clearTimeout(waiting.timer); waiting = null;
    startMatch(other, client);
    return;
  }
  wsSend(client.socket, { t: 'waiting' });
  const timer = setTimeout(() => {
    if (waiting && waiting.client === client && !client.gone) {
      waiting = null; startMatch(client, null); // bot preenche a fila
    }
  }, BOT_FILL_MS);
  waiting = { client, timer };
}
function leave(client) {
  client.gone = true;
  if (waiting && waiting.client === client) { clearTimeout(waiting.timer); waiting = null; }
  if (client.match) {
    const m = client.match;
    for (const c of m.clients) if (c && c !== client) wsSend(c.socket, { t: 'opponent_left' });
    m.destroy(); matches.delete(m);
    client.match = null;
  }
}

const server = http.createServer((req, res) => {
  if (req.url === '/health' || req.url === '/') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, service: 'futebol-x1-servidor',
      matches: matches.size, waiting: waiting ? 1 : 0 }));
  } else { res.writeHead(404); res.end(); }
});
server.on('upgrade', (req, socket) => {
  if (!wsAccept(req, socket)) return;
  const client = { socket, name: 'Jogador', match: null, side: 0, gone: false };
  wsAttach(socket, (msg) => {
    if (!msg || typeof msg.t !== 'string') return;
    if (msg.t === 'queue' && !client.match) {
      client.name = String(msg.name || 'Jogador').slice(0, 24);
      joinQueue(client);
    } else if (msg.t === 'ping') {
      wsSend(client.socket, { t: 'pong', ts: msg.ts }); // ping real no HUD
    } else if (msg.t === 'input' && client.match) {
      const p = client.match.players[client.side];
      p.input = { x: clamp(Number(msg.x) || 0, -1, 1), y: clamp(Number(msg.y) || 0, -1, 1),
                  kick: !!msg.kick, pass: !!msg.pass };
      if (Number.isFinite(msg.seq)) p.ack = Math.max(p.ack || 0, msg.seq | 0);
    }
  }, () => leave(client));
});
server.listen(PORT, '0.0.0.0', () => console.log('Futebol X1 servidor na porta', PORT,
  '| bot preenche fila apos', BOT_FILL_MS / 1000 + 's'));
// Render manda SIGTERM no deploy/sono: encerra sem deixar partida pendurada
process.on('SIGTERM', () => {
  for (const m of matches) m.destroy();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
});
