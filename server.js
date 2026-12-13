// Futebol X1 — servidor autoritativo, zero dependencias.
// Node >= 18. Uso local: PORT=8080 node server.js
// Guara Cloud (Sao Paulo): a plataforma injeta PORT; o servico
// escuta em 0.0.0.0:$PORT e responde GET /health.
// v1.67: SALAS PUBLICAS E PRIVADAS (sem pareamento aleatorio).
// v1.69: ack so do input APLICADO, snapshot coalescido (sem
// rajada), limites do jogador iguais ao cliente (mureta/postes)
// e separacao final dos corpos apos a bola.
// v1.70: separacao dos corpos iterativa e a prova de centros
// coincidentes (estado enviado nunca penetra, nem no canto).
// v1.73 VARREDURA chute/gol/divergencia: gol no MESMO limiar do
// offline (bola 100% alem da linha; antes era 24px mais fundo e
// a rede matava a bola antes — gol lento NUNCA era marcado e a
// bola ficava presa na rede), reset com estado imediato, evento
// kick imediato, chute por contador de apertos (soltar desarma
// igual offline; buffer antigo segurava o botao 500ms e o 2o
// chute era ignorado), claim do chute previsto com compensacao
// de lag, cooldown por botao (45ms, igual offline).
// Protocolo (JSON por WebSocket):
//   cliente -> {t:"hello", name}            identifica + recebe a lista
//   cliente -> {t:"create_room", visibility:"public"|"private", name}
//   cliente -> {t:"join_room", roomId, name}     sala publica da lista
//   cliente -> {t:"join_code", code, name}       sala privada pelo codigo
//   cliente -> {t:"leave_room"} | {t:"close_room"} | {t:"start_match"}
//   cliente -> {t:"input", seq, x:-1..1, y:-1..1, kick:bool, pass:bool}
//   cliente -> {t:"ping", ts}  servidor -> {t:"pong", ts}
//   servidor -> {t:"rooms", rooms:[{id,name,host,players,status}]}
//     status: "waiting"|"full"|"playing"|"offline" (publicas apenas)
//   servidor -> {t:"room", room:{id,code,visibility,name,status,
//     you:{side,host}, players:[{name,host,connected},...]}}
//   servidor -> {t:"room_error", code, message}
//   servidor -> {t:"matched", side:0|1, opponent:"nome", roomId}
//   servidor -> {t:"state", tick, ball:{x,y,vx,vy}, players:[{x,y,vx,vy,ack},...], score:[a,b]}
//     ack = seq do ultimo input recebido daquele jogador (v1.63:
//     o cliente reaplica os inputs > ack sobre a posicao oficial)
//   servidor -> {t:"goal", scorer:0|1, score:[a,b]}
//   servidor -> {t:"opponent_left"} | {t:"room_closed", message}
'use strict';
const http = require('http');
const crypto = require('crypto');

const PORT = Number(process.env.PORT || 8080);
const ROOM_TTL_MS = Number(process.env.ROOM_TTL_MS || 10 * 60 * 1000); // sala aguardando sem atividade expira
const RECONNECT_GRACE_MS = Number(process.env.RECONNECT_GRACE_MS || 30000); // queda no meio: segurar a vaga
const TICK_HZ = 60, SNAP_HZ = 60; // v1.65: broadcast 60Hz; v1.66: fisica da bola igual ao cliente/offline

// Mesmas dimensoes/constantes-base do cliente v1.60 (assets/index.html)
const W = 1060, H = 580, GOAL = 196, GOAL_DEPTH = 82;
const PLAYER_R = 36, BALL_R = 17; // mesmos raios visuais do cliente (P.r/B.r)
const PLAYER_MAX = 278, BALL_MAX = 830;
// v1.65: mesmo modelo de velocidade do cliente offline
const PLAYER_ACCEL = 11.0, PLAYER_BRAKE = 11.5, PLAYER_GRIP = 10.0,
      PLAYER_REVERSE = 14.0, AIM_SLOW = 0.85, INPUT_DEADZONE = 0.1;
const KICK_REACH = PLAYER_R + BALL_R + 25; // 78: 71 do offline + tolerancia curta da posicao atrasada (claim cobre o chute previsto exato)
const KICK_LATCH_MS = 500; // armado enquanto segura (offline); soltar desarma
const BTN_COOLDOWN = 0.045; // mesmo cooldown por botao do offline
const BALL_ROLL = 30, BALL_DRAG_LIN = 0.68, BALL_DRAG_QUAD = 0.00034;
const WALL_REST = 0.68, POST_REST = 0.72, POST_R = 8, NET_REST = 0.10;
const PLAYER_MASS = 2.7, BALL_MASS = 1.0, GOAL_BACK_INSET = Math.round(GOAL * 0.07);
const SIDE_ESC = 75, BACK_ESC = 105; // grama de escape (cliente v1.49)
// v1.69: mesmos limites do cliente — antes o servidor prendia o
// centro em -60..W+60 e a predicao local ia ate a mureta real,
// gerando erro/correcao nas bordas (sensacao de lag)
function clampPlayer(p) {
  p.x = clamp(p.x, -BACK_ESC + PLAYER_R, W + BACK_ESC - PLAYER_R);
  p.y = clamp(p.y, -SIDE_ESC + PLAYER_R, H + SIDE_ESC - PLAYER_R);
  const gy0 = H / 2 - GOAL / 2, gy1 = H / 2 + GOAL / 2;
  for (const gx of [0, W]) for (const gy of [gy0, gy1]) {
    let dx = p.x - gx, dy = p.y - gy;
    const d = Math.hypot(dx, dy), min = PLAYER_R + POST_R;
    if (d < min) {
      if (d < 0.001) { dx = gx === 0 ? 1 : -1; dy = 0; } else { dx /= d; dy /= d; }
      p.x = gx + dx * min; p.y = gy + dy * min;
      const vn = p.vx * dx + p.vy * dy;
      if (vn < 0) { p.vx -= vn * dx; p.vy -= vn * dy; }
    }
  }
}
const restByImpact = (imp, soft, hard, full) => {
  const t = clamp(imp / full, 0, 1); return soft + (hard - soft) * t * t * (3 - 2 * t); };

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
function wsSend(socket, obj) { wsSendRaw(socket, Buffer.from(JSON.stringify(obj))); }
function wsSendRaw(socket, payload) {
  if (!socket || socket.destroyed) return;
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
           input: { x: 0, y: 0, kick: false, pass: false }, kickCd: 0, passCd: 0, ack: 0, pendingAck: 0,
           kickLatch: 0, passLatch: 0, prevKick: false, prevPass: false,
           kickAim: null, passAim: null,
           kickFired: false, passFired: false,
           // v1.73: contador de apertos do cliente + claim aplicado
           kickPresses: 0, passPresses: 0, kickClaimId: -1, passClaimId: -1,
           kickPressAt: 0, passPressAt: 0, kickCancelAt: 0, passCancelAt: 0 };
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
  constructor(a, b) { // dois jogadores reais da sala (sem bot)
    this.clients = [a, b];
    this.players = [newPlayer(0), newPlayer(1)];
    this.ball = { x: W / 2, y: H / 2, vx: 0, vy: 0 };
    this.score = [0, 0];
    this.tick = 0; this.squeezeT = 0;
    this.dead = false;
    // v1.66: acumulador por tempo real — setInterval atrasado nao
    // deixa o servidor em camera lenta vs os clientes
    this._last = Date.now(); this._acc = 0; this._lastSnap = 0;
    this.timer = setInterval(() => {
      const now = Date.now();
      this._acc += Math.min(now - this._last, 250); this._last = now;
      let stepped = false;
      while (this._acc >= 1000 / TICK_HZ) {
        this._acc -= 1000 / TICK_HZ; this.step(1 / TICK_HZ);
        stepped = true;
        if (this.dead) break;
      }
      // v1.69: UM snapshot por vez, no maximo ~60/s. Timer
      // atrasado (CPU fraca da Guara) nao cospe 3 estados em
      // rajada p/ o celular parsear/corrigir de uma vez —
      // rajada vira tremor/lag percebido. Estado pulado nao
      // faz falta: cliente preve local e reconcilia no ultimo.
      if (stepped && !this.dead && now - this._lastSnap >= 11) { // v1.73: 15 pulava tick (gap 22ms)
        this._lastSnap = now; this.broadcastState();
      }
    }, 8);
  }
  resetPositions() {
    const acks = this.players.map(p => p.ack || 0); // ack nao volta p/ 0
    const keep = this.players.map(p => ({ kp: p.kickPresses, pp: p.passPresses,
      kc: p.kickClaimId, pc: p.passClaimId, input: p.input }));
    this.players = [newPlayer(0), newPlayer(1)];
    this.players.forEach((p, i) => { p.ack = acks[i];
      p.kickPresses = keep[i].kp; p.passPresses = keep[i].pp;
      p.kickClaimId = keep[i].kc; p.passClaimId = keep[i].pc;
      p.input = keep[i].input; });
    this.ball = { x: W / 2, y: H / 2, vx: 0, vy: 0 };
  }
  step(dt) {
    if (this.dead) return;
    this.tick++;
    for (let i = 0; i < 2; i++) {
      const p = this.players[i], inp = p.input;
      // v1.69: ack = input APLICADO neste tick. Antes o ack era
      // marcado na RECEPCAO: snapshot podia confirmar input que
      // ainda nao tinha mexido o jogador, o replay do cliente
      // excluia ele e o alvo ficava ~1 tick atras (puxao/lag).
      if (p.pendingAck > p.ack) p.ack = p.pendingAck;
      stepPlayerVelocity(p, inp, dt);
      p.x += p.vx * dt; p.y += p.vy * dt;
      clampPlayer(p); // mureta/postes iguais ao cliente
      p.kickCd = Math.max(0, p.kickCd - dt);
      p.passCd = Math.max(0, p.passCd - dt);
      // v1.73: disparo 1x por APERTO (contador kp/pp do cliente,
      // registrado na recepcao do input). Segurar = armado ate a
      // bola entrar no alcance; soltar desarma (offline igual).
      // Antes o cliente segurava kick=true por 500ms apos soltar
      // e o fired nunca resetava: 2o chute rapido era ignorado
      // aqui mas previsto no cliente (bola fantasma/divergencia),
      // e toque fora do alcance chutava sozinho 400ms depois.
      const nowMs = Date.now();
      const heldKick = inp.kh !== undefined ? !!inp.kh : !!inp.kick;
      const heldPass = inp.ph !== undefined ? !!inp.ph : !!inp.pass;
      // cliente antigo (sem contador): borda de subida do botao
      if (inp.kp === undefined && inp.kick && !p.prevKick) {
        p.kickLatch = nowMs + KICK_LATCH_MS; p.kickFired = false;
        p.kickPressAt = nowMs; p.kickCancelAt = 0;
        p.kickAim = { x: inp.x, y: inp.y }; }
      if (inp.pp === undefined && inp.pass && !p.prevPass) {
        p.passLatch = nowMs + KICK_LATCH_MS; p.passFired = false;
        p.passPressAt = nowMs; p.passCancelAt = 0;
        p.passAim = { x: inp.x, y: inp.y }; }
      // segurando e mirando: mira acompanha o analogico
      if (heldKick && Math.hypot(inp.x, inp.y) > 0.1)
        p.kickAim = { x: inp.x, y: inp.y };
      if (heldPass && Math.hypot(inp.x, inp.y) > 0.1)
        p.passAim = { x: inp.x, y: inp.y };
      if (!inp.kick) p.kickFired = false;
      if (!inp.pass) p.passFired = false;
      p.prevKick = !!inp.kick; p.prevPass = !!inp.pass;
      const wantKick = !p.kickFired && (heldKick ||
        (nowMs < p.kickLatch && !(p.kickCancelAt && nowMs >= p.kickCancelAt)));
      const wantPass = !p.passFired && (heldPass ||
        (nowMs < p.passLatch && !(p.passCancelAt && nowMs >= p.passCancelAt)));
      const b = this.ball;
      const dx = b.x - p.x, dy = b.y - p.y;
      const d = Math.hypot(dx, dy);
      if ((wantKick && p.kickCd <= 0 || wantPass && p.passCd <= 0) && d <= KICK_REACH) {
        // se os dois querem, CHUTE tem prioridade (como antes)
        const ux = d > 0.001 ? dx / d : (i === 0 ? 1 : -1);
        const uy = d > 0.001 ? dy / d : 0;
        const isPass = !(wantKick && p.kickCd <= 0);
        const power = isPass ? 350 : 640; // CHUTE/PASSE v1.60
        const aimInp = (isPass ? p.passAim : p.kickAim) || inp;
        const im = Math.hypot(aimInp.x, aimInp.y);
        // v1.74 NITIDEZ: formula IDENTICA ao tryKick do offline —
        // mira crua (sem normalizar), FAKE, keep/mom do fake e
        // reacao no corpo. Antes o chute do latch saia com
        // direcao/forca diferentes do offline e do claim.
        const fake = !isPass && im > 0.25 && d > (PLAYER_R + BALL_R + 18) * 0.82 &&
          (ux * aimInp.x + uy * aimInp.y) / im < -0.35;
        let mx = fake ? ux * 0.35 + aimInp.x * 0.65 : ux * 0.65 + aimInp.x * 0.35;
        let my = fake ? uy * 0.35 + aimInp.y * 0.65 : uy * 0.65 + aimInp.y * 0.35;
        const mm = Math.hypot(mx, my);
        if (mm < 0.001) { mx = ux; my = uy; } else { mx /= mm; my /= mm; }
        const eff = fake ? power * 0.38 : power;
        const keep = fake ? 0.10 : (isPass ? 0.04 : 0.22);
        const mom = fake ? 0.05 : (isPass ? 0.13 : 0.17);
        b.vx = mx * eff + b.vx * keep + p.vx * mom;
        b.vy = my * eff + b.vy * keep + p.vy * mom;
        p.vx -= mx * eff * 0.045; p.vy -= my * eff * 0.045;
        const bsp = Math.hypot(b.vx, b.vy);
        if (bsp > BALL_MAX) { b.vx *= BALL_MAX / bsp; b.vy *= BALL_MAX / bsp; }
        if (isPass) { p.passCd = BTN_COOLDOWN; p.passFired = true; p.passLatch = 0; }
        else { p.kickCd = BTN_COOLDOWN; p.kickFired = true; p.kickLatch = 0; }
        this.broadcastKick(i, Math.round(eff)); // v1.73: aviso imediato aos dois
      }
    }
    // corpo a corpo: separacao + troca parcial de impulso
    this.resolveBodies(true);
    // bola v1.66: mesma fisica do cliente/offline (atrito,
    // parede/poste/rede, contato com momentum, 4 sub-passos) —
    // a simulacao local do cliente nao diverge do servidor
    const b = this.ball;
    const gy0 = H / 2 - GOAL / 2, gy1 = H / 2 + GOAL / 2;
    const inBox = (b.x < 0 || b.x > W) && b.y > gy0 && b.y < gy1 &&
      b.x > -GOAL_DEPTH && b.x < W + GOAL_DEPTH;
    if (inBox) { b.vx *= 0.90; b.vy *= 0.90; }
    else {
      const sp = Math.hypot(b.vx, b.vy);
      if (sp > 0) {
        const dec = (BALL_ROLL + BALL_DRAG_LIN * sp + BALL_DRAG_QUAD * sp * sp) * dt;
        const ns = Math.max(0, sp - dec);
        b.vx *= ns / sp; b.vy *= ns / sp;
      }
    }
    if (Math.hypot(b.vx, b.vy) < 7) { b.vx = 0; b.vy = 0; }
    // anti-prensa (igual cliente): bola prensada entre os dois
    // corpos escapa p/ o lado em vez de travar a disputa
    const minD = PLAYER_R + BALL_R + 3;
    if (Math.hypot(b.x - this.players[0].x, b.y - this.players[0].y) < minD &&
        Math.hypot(b.x - this.players[1].x, b.y - this.players[1].y) < minD &&
        Math.hypot(b.vx, b.vy) < 140) {
      this.squeezeT += dt;
      if (this.squeezeT > 0.3) { this.squeezeT = 0;
        b.vy = (b.y < H / 2 ? -1 : 1) * 280; b.vx *= 0.3; }
    } else this.squeezeT = 0;
    const h = dt / 4;
    for (let sub = 0; sub < 4; sub++) {
      const prevX = b.x;
      b.x += b.vx * h; b.y += b.vy * h;
      this.ballWalls(prevX, gy0, gy1);
      for (const p of this.players) this.collideBall(p);
      this.clampBallInside(gy0, gy1);
      for (let k = 0; k < 4; k++) {
        for (const p of this.players) this.separateBallShared(p);
        this.clampBallInside(gy0, gy1);
      }
    }
    // gol: MESMO limiar do offline — 100% da bola alem da linha
    // entre os postes. Antes era GOAL_DEPTH/2 (24px mais fundo):
    // a rede amortece a bola (0,90/tick) e chute/gol a menos de
    // ~300px/s parava dentro da rede SEM marcar, para sempre —
    // a bola nao voltava pro meio (relato do Lucas). Medido:
    // v=90/160/260 parava em x=1057/1075/1091, placar 0x0.
    const inMouth = b.y > gy0 + POST_R && b.y < gy1 - POST_R;
    if (inMouth && (b.x + BALL_R < 0 || b.x - BALL_R > W)) {
      const scorer = b.x < 0 ? 1 : 0;
      this.score[scorer]++;
      this.broadcast({ t: 'goal', scorer, score: this.score });
      this.resetPositions();
      this.broadcastState(); // v1.73: meio de campo na hora, sem esperar o snapshot
      this._lastSnap = Date.now();
    }
    // separacao final: a bola pode empurrar um corpo p/ dentro
    // do outro nos sub-passos; o estado enviado nunca penetra
    this.resolveBodies(false);
  }
  resolveBodies(impulse) {
    // v1.70: iterativo e a prova de centros coincidentes. Antes
    // d=0 era ignorado e um unico empurrao metade/metade
    // deixava residuo com um corpo prensado na mureta/canto
    // (clamp desfazia metade; medido 70,9px no canto).
    const a = this.players[0], c = this.players[1];
    const min = PLAYER_R * 2;
    let dx = c.x - a.x, dy = c.y - a.y;
    let d = Math.hypot(dx, dy);
    if (d >= min) return;
    let ux, uy;
    if (d < 0.001) { ux = 1; uy = 0; } else { ux = dx / d; uy = dy / d; }
    for (let i = 0; i < 12; i++) {
      dx = c.x - a.x; dy = c.y - a.y; d = Math.hypot(dx, dy);
      if (d >= min - 0.001) break;
      if (d >= 0.001) { ux = dx / d; uy = dy / d; }
      const push = (min - d) / 2;
      a.x -= ux * push; a.y -= uy * push;
      c.x += ux * push; c.y += uy * push;
      clampPlayer(a); clampPlayer(c);
    }
    if (impulse) {
      const rel = (c.vx - a.vx) * ux + (c.vy - a.vy) * uy;
      if (rel < 0) {
        const j = -rel * 0.7; // elasticidade moderada do contato
        a.vx -= ux * j; a.vy -= uy * j;
        c.vx += ux * j; c.vy += uy * j;
      }
    }
  }
  broadcastKick(side, power) {
    const b = this.ball;
    // v1.74: tick fracionario = fase real do relogio do servidor
    // no instante do evento (a bola do claim ja vem avancada ate
    // "agora"); o cliente extrapola o horizonte a partir dai sem
    // erro de ate 1 tick.
    const phase = Math.min(1.5, (this._acc + (Date.now() - this._last)) / (1000 / TICK_HZ));
    this.broadcast({ t: 'kick', side, power, st: Date.now(),
      tick: +(this.tick + phase).toFixed(3),
      ball: { x: +b.x.toFixed(1), y: +b.y.toFixed(1),
              vx: +b.vx.toFixed(1), vy: +b.vy.toFixed(1) } });
  }
  // v1.73 COMPENSACAO DE LAG: o cliente previu o chute na tela
  // dele (alcance/formula do offline) e manda a foto do momento.
  // Se plausivel contra o estado oficial (bola/jogador perto do
  // servidor, distancia do chute <= alcance+folga, velocidade
  // dentro do teto, cooldown ok, 1x por aperto), a bola oficial
  // adota a velocidade prevista — a mesma que o chutador ja ve —
  // e os dois recebem o evento na hora. Sem isso o servidor
  // recalculava com posicoes atrasadas pelo transito e cada
  // tela via a bola num lugar (divergencia medida ~28px no voo,
  // ate 200px+ quando o chute era ignorado aqui).
  applyKickClaim(side, msg) {
    const p = this.players[side], b = this.ball;
    const isPass = msg.power === 350;
    if (!isPass && msg.power !== 640) return;
    const id = msg.id | 0;
    if (isPass ? id === p.passClaimId : id === p.kickClaimId) return;
    if (isPass ? p.passCd > 0 : p.kickCd > 0) return;
    const bx = Number(msg.bx), by = Number(msg.by);
    const bvx = Number(msg.bvx), bvy = Number(msg.bvy);
    const px = Number(msg.px), py = Number(msg.py);
    if (![bx, by, bvx, bvy, px, py].every(Number.isFinite)) return;
    if (Math.hypot(bvx, bvy) > BALL_MAX + 1) return;
    if (Math.hypot(bx - px, by - py) > PLAYER_R + BALL_R + 22) return; // alcance offline + folga
    if (Math.hypot(bx - b.x, by - b.y) > 170) return;  // foto perto da bola oficial
    if (Math.hypot(px - p.x, py - p.y) > 170) return;  // e do jogador oficial
    // v1.74 NITIDEZ: adota POSICAO + velocidade da foto, avancadas
    // pelo transito de ida estimado (tr, clamp 0-70ms) com o
    // arrasto da fisica. Antes so a velocidade era adotada, na
    // posicao velha da bola oficial: a trajetoria do servidor
    // nascia atrasada pelo transito (~17-25px no voo de chute),
    // a correcao puxava quem chutou p/ tras e empurrava o
    // defensor p/ frente o voo inteiro — chute/bola menos
    // nitidos que o offline e divergencia mediana de 13px
    // entre as telas (medido, RTT 54ms).
    const tr = clamp(Number(msg.tr) || 0, 0, 70) / 1000;
    let nx = bx, ny = by, nvx = bvx, nvy = bvy;
    const sub = 4, h = tr / sub;
    for (let i = 0; i < sub && h > 0; i++) {
      const sp = Math.hypot(nvx, nvy);
      if (sp > 0) {
        const dec = (BALL_ROLL + BALL_DRAG_LIN * sp + BALL_DRAG_QUAD * sp * sp) * h;
        const ns = Math.max(0, sp - dec); nvx *= ns / sp; nvy *= ns / sp;
      }
      nx += nvx * h; ny += nvy * h;
    }
    nx = clamp(nx, -GOAL_DEPTH + BALL_R, W + GOAL_DEPTH - BALL_R);
    ny = clamp(ny, BALL_R, H - BALL_R);
    if (Math.hypot(nx - b.x, ny - b.y) > 230) return; // avancada ainda plausivel
    b.x = nx; b.y = ny; b.vx = nvx; b.vy = nvy;
    // reacao no corpo igual ao offline (o cliente ja reagiu na
    // tela dele; o estado oficial acompanha)
    const eff = clamp(Number(msg.eff) || msg.power, 0, 640);
    const bs = Math.hypot(bvx, bvy) || 1;
    p.vx -= (bvx / bs) * eff * 0.045; p.vy -= (bvy / bs) * eff * 0.045;
    if (isPass) { p.passCd = BTN_COOLDOWN; p.passFired = true; p.passLatch = 0; p.passClaimId = id; }
    else { p.kickCd = BTN_COOLDOWN; p.kickFired = true; p.kickLatch = 0; p.kickClaimId = id; }
    this.broadcastKick(side, Math.round(eff));
  }
  broadcastState() {
    const b = this.ball;
    this.broadcast({ t: 'state', tick: this.tick, st: Math.round(Date.now() - this._acc), // v1.74: instante do estado (fronteira do tick)
      ball: { x: +b.x.toFixed(1), y: +b.y.toFixed(1), vx: +b.vx.toFixed(1), vy: +b.vy.toFixed(1) },
      players: this.players.map(p => ({ x: +p.x.toFixed(1), y: +p.y.toFixed(1),
                                         vx: +p.vx.toFixed(1), vy: +p.vy.toFixed(1),
                                         ack: p.ack || 0 })),
      score: this.score });
  }
  clampBallInside(gy0, gy1) {
    const b = this.ball;
    for (const side of [0, 1]) {
      if (side ? b.x <= W : b.x >= 0) continue;
      const dir = side ? 1 : -1, mx = side ? W : 0, bx = mx + dir * GOAL_DEPTH;
      const segs = [[mx, gy0, bx, gy0 + GOAL_BACK_INSET],
                    [mx, gy1, bx, gy1 - GOAL_BACK_INSET],
                    [bx, gy0 + GOAL_BACK_INSET, bx, gy1 - GOAL_BACK_INSET]];
      for (const sg of segs) this.resolveNetSegment(sg, false);
    }
    b.y = clamp(b.y, BALL_R, H - BALL_R);
    const inMouth = b.y > gy0 + POST_R && b.y < gy1 - POST_R;
    if (inMouth) b.x = clamp(b.x, -GOAL_DEPTH + BALL_R, W + GOAL_DEPTH - BALL_R);
    else b.x = clamp(b.x, BALL_R, W - BALL_R);
  }
  resolveNetSegment(sg, impact) {
    const b = this.ball;
    const dx = sg[2] - sg[0], dy = sg[3] - sg[1], L2 = dx * dx + dy * dy || 1;
    let t = ((b.x - sg[0]) * dx + (b.y - sg[1]) * dy) / L2; t = clamp(t, 0, 1);
    const cx = sg[0] + dx * t, cy = sg[1] + dy * t;
    let nx = b.x - cx, ny = b.y - cy; const d = Math.hypot(nx, ny);
    if (d >= BALL_R) return;
    if (d < 0.001) { const L = Math.sqrt(L2); nx = -dy / L; ny = dx / L;
      if ((b.x - W / 2) * nx < 0) { nx = -nx; ny = -ny; } }
    else { nx /= d; ny /= d; }
    b.x = cx + nx * BALL_R; b.y = cy + ny * BALL_R;
    if (!impact) return;
    const vn = b.vx * nx + b.vy * ny;
    if (vn < 0) {
      b.vx -= (1 + NET_REST) * vn * nx; b.vy -= (1 + NET_REST) * vn * ny;
      if (-vn > 30) { const tx = -ny, ty = nx, vt = b.vx * tx + b.vy * ty;
        b.vx -= tx * vt * 0.65; b.vy -= ty * vt * 0.65; }
    }
  }
  ballWalls(prevX, gy0, gy1) {
    const b = this.ball;
    const inOpening = b.y > gy0 + POST_R && b.y < gy1 - POST_R;
    if (b.y < BALL_R) { b.y = BALL_R;
      if (b.vy < 0) { const imp = -b.vy;
        b.vy = imp * restByImpact(imp, 0.42, WALL_REST, 600); b.vx *= 0.965; } }
    else if (b.y > H - BALL_R) { b.y = H - BALL_R;
      if (b.vy > 0) { const imp = b.vy;
        b.vy = -imp * restByImpact(imp, 0.42, WALL_REST, 600); b.vx *= 0.965; } }
    if (!inOpening) {
      if (b.x < BALL_R && prevX >= 0) { b.x = BALL_R;
        if (b.vx < 0) { const imp = -b.vx;
          b.vx = imp * restByImpact(imp, 0.42, WALL_REST, 600); b.vy *= 0.965; } }
      else if (b.x > W - BALL_R && prevX <= W) { b.x = W - BALL_R;
        if (b.vx > 0) { const imp = b.vx;
          b.vx = -imp * restByImpact(imp, 0.42, WALL_REST, 600); b.vy *= 0.965; } }
    }
    for (const side of [0, 1]) {
      if (side ? b.x <= W : b.x >= 0) continue;
      const dir = side ? 1 : -1, mx = side ? W : 0, bx = mx + dir * GOAL_DEPTH;
      const segs = [[mx, gy0, bx, gy0 + GOAL_BACK_INSET],
                    [mx, gy1, bx, gy1 - GOAL_BACK_INSET],
                    [bx, gy0 + GOAL_BACK_INSET, bx, gy1 - GOAL_BACK_INSET]];
      for (const sg of segs) this.resolveNetSegment(sg, true);
    }
    for (const [px, py] of [[0, gy0], [0, gy1], [W, gy0], [W, gy1]]) {
      let dx = b.x - px, dy = b.y - py;
      const d = Math.hypot(dx, dy), min = BALL_R + POST_R;
      if (d < min) {
        if (d < 0.001) { dx = px === 0 ? 1 : -1; dy = 0; } else { dx /= d; dy /= d; }
        b.x = px + dx * min; b.y = py + dy * min;
        const vn = b.vx * dx + b.vy * dy;
        if (vn < 0) { const imp = -vn;
          const e = restByImpact(imp, 0.58, POST_REST, 560);
          b.vx -= (1 + e) * vn * dx; b.vy -= (1 + e) * vn * dy;
          const tx = -dy, ty = dx, vt = b.vx * tx + b.vy * ty;
          b.vx -= tx * vt * 0.06; b.vy -= ty * vt * 0.06; }
      }
    }
  }
  separateBallShared(p) {
    const b = this.ball;
    let dx = b.x - p.x, dy = b.y - p.y;
    const d = Math.hypot(dx, dy), min = PLAYER_R + BALL_R;
    if (d >= min) return;
    if (d < 0.001) { dx = p.x < W / 2 ? 1 : -1; dy = 0; }
    else { dx /= d; dy /= d; }
    const overlap = min - Math.max(d, 0.001);
    const invB = 1 / BALL_MASS, invP = 1 / PLAYER_MASS, tot = invB + invP;
    b.x += dx * overlap * (invB / tot); b.y += dy * overlap * (invB / tot);
    p.x -= dx * overlap * (invP / tot); p.y -= dy * overlap * (invP / tot);
    clampPlayer(p);
  }
  collideBall(p) { // contato classico com massa/momentum (offline)
    const b = this.ball;
    let dx = b.x - p.x, dy = b.y - p.y;
    const d = Math.hypot(dx, dy), min = PLAYER_R + BALL_R;
    if (d >= min) return;
    if (d < 0.001) { dx = p.x < W / 2 ? 1 : -1; dy = 0; }
    else { dx /= d; dy /= d; }
    this.separateBallShared(p);
    const rvx = b.vx - p.vx, rvy = b.vy - p.vy;
    const velRel = rvx * dx + rvy * dy;
    if (velRel < 0) {
      const imp = -velRel;
      const e = restByImpact(imp, 0.09, 0.38, 560);
      const inv = 1 / BALL_MASS + 1 / PLAYER_MASS;
      const j = -(1 + e) * velRel / inv;
      b.vx += j / BALL_MASS * dx; b.vy += j / BALL_MASS * dy;
      p.vx -= j / PLAYER_MASS * dx; p.vy -= j / PLAYER_MASS * dy;
      const tx = -dy, ty = dx, rvt = rvx * tx + rvy * ty;
      let jt = clamp(-rvt * (0.20 / inv), -Math.abs(j) * 0.42, Math.abs(j) * 0.42);
      b.vx += jt / BALL_MASS * tx; b.vy += jt / BALL_MASS * ty;
      p.vx -= jt / PLAYER_MASS * tx; p.vy -= jt / PLAYER_MASS * ty;
    }
    const sp = Math.hypot(b.vx, b.vy);
    if (sp > BALL_MAX) { b.vx *= BALL_MAX / sp; b.vy *= BALL_MAX / sp; }
  }
  broadcast(obj) {
    const payload = Buffer.from(JSON.stringify(obj));
    for (const c of this.clients) if (c) wsSendRaw(c.socket, payload);
  }
  destroy() { this.dead = true; clearInterval(this.timer); }
}

// ---------- Salas publicas e privadas (v1.67) ----------
// Sem pareamento aleatorio e sem bot: o jogador cria a sala
// (publica = aparece na lista p/ todos; privada = so pelo
// codigo) e o anfitriao inicia quando os dois estao dentro.
const rooms = new Map();       // id -> room
const clients = new Set();     // todos os conectados (recebem a lista)
let roomSeq = 0;
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // sem 0/O/1/I/L
function genCode() {
  for (;;) {
    let code = '';
    for (let i = 0; i < 6; i++) code += CODE_CHARS[crypto.randomInt(CODE_CHARS.length)];
    let taken = false;
    for (const r of rooms.values()) if (r.code === code) { taken = true; break; }
    if (!taken) return code;
  }
}
function roomStatus(room) {
  if (room.closed) return 'offline';
  if (room.match) return 'playing';
  const n = room.players.filter(Boolean).length;
  return n >= 2 ? 'full' : 'waiting';
}
function publicRoomView(room) {
  return { id: room.id, name: room.name, host: room.players[0] ? room.players[0].name : '',
           players: room.players.filter(Boolean).length, status: roomStatus(room) };
}
function broadcastRooms() {
  const list = [...rooms.values()]
    .filter(r => r.visibility === 'public' && !r.closed)
    .sort((a, b) => a.createdAt - b.createdAt)
    .map(publicRoomView);
  for (const c of clients) if (!c.gone) wsSend(c.socket, { t: 'rooms', rooms: list });
}
function roomView(room, client) {
  const side = room.players.indexOf(client);
  return { id: room.id, code: room.code, visibility: room.visibility,
           name: room.name, status: roomStatus(room),
           you: { side, host: side === 0 },
           players: room.players.map((p, i) => p
             ? { name: p.name, host: i === 0, connected: !p.gone }
             : null) };
}
function sendRoom(room) {
  for (const p of room.players) if (p && !p.gone)
    wsSend(p.socket, { t: 'room', room: roomView(room, p) });
}
function roomError(client, code, message) {
  wsSend(client.socket, { t: 'room_error', code, message });
}
function touch(room) { room.lastActivity = Date.now(); }
function createRoom(client, visibility) {
  if (client.room) return roomError(client, 'already_in_room', 'Você já está numa sala. Saia dela primeiro.');
  const room = {
    id: 'r' + (++roomSeq) + Date.now().toString(36),
    code: genCode(),
    visibility: visibility === 'private' ? 'private' : 'public',
    name: 'Sala de ' + client.name,
    players: [client, null],
    match: null, closed: false,
    createdAt: Date.now(), lastActivity: Date.now(),
  };
  rooms.set(room.id, room);
  client.room = room; client.side = 0;
  console.log('sala criada:', room.visibility, room.code, 'por', client.name, '| salas:', rooms.size);
  sendRoom(room); broadcastRooms();
}
function joinRoom(client, room, viaCode) {
  if (client.room) return roomError(client, 'already_in_room', 'Você já está numa sala. Saia dela primeiro.');
  if (!room || room.closed)
    return roomError(client, 'not_found', viaCode
      ? 'Código inválido: nenhuma sala com esse código.' : 'Essa sala não existe mais.');
  // reconexao: vaga segurada de quem caiu (mesmo nome) volta
  // p/ a sala — inclusive no meio da partida
  for (let i = 0; i < 2; i++) {
    const p = room.players[i];
    if (p && p.gone && p.name === client.name) {
      clearTimeout(p.graceTimer);
      room.players[i] = client;
      client.room = room; client.side = i;
      if (room.match) {
        client.match = room.match;
        room.match.clients[i] = client;
        wsSend(client.socket, { t: 'matched', side: i,
          opponent: room.players[1 - i] ? room.players[1 - i].name : 'Rival',
          roomId: room.id, resumed: true });
      }
      touch(room);
      console.log(client.name, 'reconectou na sala', room.code);
      sendRoom(room); broadcastRooms();
      return;
    }
  }
  if (room.match)
    return roomError(client, 'playing', 'Essa sala já está em partida.');
  if (room.players[0] && room.players[1])
    return roomError(client, 'full', 'Essa sala já está cheia (2/2).');
  // vaga: lado 1 normalmente; se o anfitriao saiu e a sala ficou
  // com o convidado, quem entra vira o novo anfitriao (lado 0)
  const side = room.players[0] ? 1 : 0;
  room.players[side] = client;
  client.room = room; client.side = side;
  touch(room);
  console.log(client.name, 'entrou na sala', room.code, '| jogadores:',
              room.players.filter(Boolean).length + '/2');
  sendRoom(room); broadcastRooms();
}
function startRoomMatch(room) {
  const [a, b] = room.players;
  const m = new Match(a, b);
  room.match = m;
  a.match = m; a.side = 0; b.match = m; b.side = 1;
  wsSend(a.socket, { t: 'matched', side: 0, opponent: b.name, roomId: room.id });
  wsSend(b.socket, { t: 'matched', side: 1, opponent: a.name, roomId: room.id });
  touch(room);
  console.log('partida iniciada na sala', room.code + ':', a.name, 'vs', b.name);
  sendRoom(room); broadcastRooms();
}
function destroyRoom(room, message) {
  if (room.closed) return;
  room.closed = true;
  if (room.match) { room.match.destroy(); room.match = null; }
  for (const p of room.players) {
    if (!p) continue;
    if (!p.gone && message) wsSend(p.socket, { t: 'room_closed', message });
    if (p.room === room) { p.room = null; p.match = null; }
  }
  room.players = [null, null];
  rooms.delete(room.id);
  console.log('sala encerrada:', room.code, '| salas:', rooms.size);
  broadcastRooms();
}
// Sai da sala (voluntario ou queda definitiva). Durante a
// partida, quem fica e avisado e a sala volta p/ aguardando.
function leaveRoom(client, reason) {
  const room = client.room;
  if (!room) return;
  client.room = null; client.match = null;
  const side = room.players.indexOf(client);
  if (side >= 0) room.players[side] = null;
  if (room.match) {
    const other = room.players[1 - side];
    room.match.destroy(); room.match = null;
    if (other && !other.gone) {
      other.match = null;
      wsSend(other.socket, { t: 'opponent_left', message: reason || 'O adversário saiu da partida.' });
    }
  }
  touch(room);
  const remaining = room.players.filter(Boolean);
  if (!remaining.length) { destroyRoom(room); return; }
  // anfitriao saiu: o convidado assume a sala (lado 0)
  if (!room.players[0] && room.players[1]) {
    room.players[0] = room.players[1]; room.players[1] = null;
    room.players[0].side = 0;
    room.name = 'Sala de ' + room.players[0].name;
  }
  sendRoom(room); broadcastRooms();
}
// Limpeza automatica: sala aguardando/cheia sem atividade
// expira; sala em partida so morre se os dois sumirem (a queda
// de um jogador ja encerra a partida em leaveRoom).
setInterval(() => {
  const now = Date.now();
  for (const room of [...rooms.values()]) {
    if (room.closed) continue;
    const alive = room.players.filter(p => p && !p.gone).length;
    if (!alive) { destroyRoom(room); continue; }
    if (!room.match && now - room.lastActivity > ROOM_TTL_MS)
      destroyRoom(room, 'A sala expirou por inatividade.');
  }
}, 30000).unref();

const server = http.createServer((req, res) => {
  if (req.url === '/health' || req.url === '/') {
    let playing = 0;
    for (const r of rooms.values()) if (r.match) playing++;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, service: 'futebol-x1-servidor',
      rooms: rooms.size, matches: playing, clients: clients.size }));
  } else { res.writeHead(404); res.end(); }
});
server.on('upgrade', (req, socket) => {
  if (!wsAccept(req, socket)) return;
  const client = { socket, name: 'Jogador', room: null, match: null,
                   side: 0, gone: false, graceTimer: null };
  clients.add(client);
  wsAttach(socket, (msg) => {
    if (!msg || typeof msg.t !== 'string') return;
    if (msg.name) client.name = String(msg.name).slice(0, 24) || 'Jogador';
    switch (msg.t) {
      case 'hello':
        broadcastRooms(); // lista inicial p/ quem acabou de entrar
        break;
      case 'create_room':
        createRoom(client, msg.visibility);
        break;
      case 'join_room':
        joinRoom(client, rooms.get(String(msg.roomId || '')), false);
        break;
      case 'join_code': {
        const code = String(msg.code || '').trim().toUpperCase();
        let found = null;
        for (const r of rooms.values()) if (r.code === code) { found = r; break; }
        joinRoom(client, found, true);
        break;
      }
      case 'leave_room':
        leaveRoom(client);
        break;
      case 'close_room': {
        const room = client.room;
        if (!room) break;
        if (room.players[0] !== client)
          roomError(client, 'not_host', 'Só o anfitrião pode encerrar a sala.');
        else destroyRoom(room, 'O anfitrião encerrou a sala.');
        break;
      }
      case 'start_match': {
        const room = client.room;
        if (!room) break;
        if (room.players[0] !== client)
          roomError(client, 'not_host', 'Só o anfitrião pode iniciar a partida.');
        else if (room.match)
          roomError(client, 'playing', 'A partida já começou.');
        else if (!room.players[1])
          roomError(client, 'waiting_player', 'Aguardando o segundo jogador entrar na sala.');
        else startRoomMatch(room);
        break;
      }
      case 'ping':
        wsSend(client.socket, { t: 'pong', ts: msg.ts, st: Date.now() }); // v1.74: st p/ offset de relogio do cliente
        break;
      case 'input':
        if (client.match) {
          const p = client.match.players[client.side];
          p.input = { x: clamp(Number(msg.x) || 0, -1, 1), y: clamp(Number(msg.y) || 0, -1, 1),
                      kick: !!msg.kick, pass: !!msg.pass,
                      kh: msg.kh === undefined ? undefined : !!msg.kh,
                      ph: msg.ph === undefined ? undefined : !!msg.ph,
                      kp: Number.isFinite(msg.kp) ? msg.kp | 0 : undefined,
                      pp: Number.isFinite(msg.pp) ? msg.pp | 0 : undefined };
          if (Number.isFinite(msg.seq)) p.pendingAck = Math.max(p.pendingAck || 0, msg.seq | 0);
          // v1.73: aperto novo (contador) arma 1 disparo com a
          // mira do aperto; soltar desarma apos janela curta de
          // 100ms do aperto (toque rapido em alcance ainda sai,
          // toque fora do alcance nao chuta sozinho depois).
          const nowMs = Date.now();
          if (p.input.kp !== undefined && p.input.kp !== p.kickPresses) {
            p.kickPresses = p.input.kp;
            p.kickLatch = nowMs + KICK_LATCH_MS; p.kickFired = false;
            p.kickPressAt = nowMs; p.kickCancelAt = 0;
            p.kickAim = { x: clamp(Number(msg.kax) || 0, -1, 1),
                          y: clamp(Number(msg.kay) || 0, -1, 1) };
          }
          if (p.input.pp !== undefined && p.input.pp !== p.passPresses) {
            p.passPresses = p.input.pp;
            p.passLatch = nowMs + KICK_LATCH_MS; p.passFired = false;
            p.passPressAt = nowMs; p.passCancelAt = 0;
            p.passAim = { x: clamp(Number(msg.pax) || 0, -1, 1),
                          y: clamp(Number(msg.pay) || 0, -1, 1) };
          }
          if (p.input.kh === false && p.kickLatch && !p.kickCancelAt)
            p.kickCancelAt = Math.max(nowMs, p.kickPressAt + 100);
          if (p.input.ph === false && p.passLatch && !p.passCancelAt)
            p.passCancelAt = Math.max(nowMs, p.passPressAt + 100);
        }
        break;
      case 'kick_fire': // v1.73: claim do chute previsto no cliente
        if (client.match) client.match.applyKickClaim(client.side, msg);
        break;
      // 'queue' (pareamento antigo) nao existe mais: cliente velho
      // recebe erro claro em vez de ficar esperando para sempre
      case 'queue':
        roomError(client, 'outdated', 'Atualize o jogo: o online agora é por salas públicas e privadas.');
        break;
    }
  }, () => {
    // queda de conexao: segurar a vaga por um tempo (reconexao
    // do mesmo aparelho volta p/ a sala/partida pelo codigo);
    // passado o prazo, sai de vez e o outro e avisado.
    client.gone = true;
    clients.delete(client);
    const room = client.room;
    if (!room) { broadcastRooms(); return; }
    sendRoom(room); broadcastRooms();
    client.graceTimer = setTimeout(() => leaveRoom(client, 'O adversário desconectou.'), RECONNECT_GRACE_MS);
    if (client.graceTimer.unref) client.graceTimer.unref();
  });
});
server.listen(PORT, '0.0.0.0', () => console.log('Futebol X1 servidor (salas) na porta', PORT));
// Deploy/sono da plataforma manda SIGTERM: encerra sem pendurar
process.on('SIGTERM', () => {
  for (const room of rooms.values()) if (room.match) room.match.destroy();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
});
