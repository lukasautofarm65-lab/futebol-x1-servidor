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
// v1.75 VARREDURA COMPLETA (auditoria cliente+servidor):
// relogio/fim/gol-de-ouro autoritativos no servidor, chute nao
// dispara 2x (claim+latch do mesmo aperto), claim validado
// (direcao/forca/id monotonico), AIM_SLOW pelo segurar real,
// fisica na mesma ordem do offline (jogadores+corpos+bola em
// 4 sub-passos, collidePair com atrito), gol testado no
// sub-passo com a boca do offline (anti-bola-parada do
// offline removido na v1.76: bola parada andava sozinha),
// input seq/kp/pp monotonicos, fantasma zerado na queda,
// rate-limit, backpressure (estado pulado p/ cliente lento),
// fragmentacao WS, retomada com placar/tempo/ack/contadores.
// v1.73 VARREDURA chute/gol/divergencia: gol no MESMO limiar do
// offline (bola 100% alem da linha; antes era 24px mais fundo e
// a rede matava a bola antes — gol lento NUNCA era marcado e a
// bola ficava presa na rede), reset com estado imediato, evento
// kick imediato, chute por contador de apertos (soltar desarma
// igual offline; buffer antigo segurava o botao 500ms e o 2o
// chute era ignorado), claim do chute previsto com compensacao
// de lag, cooldown por botao (45ms, igual offline).
// v1.98 AUDITORIA (correcoes controladas, sem mudar fisica/
// constantes): disputa simultanea — primeiro chute vence,
// claim/latch do outro lado em 70ms e recusado (interceptacao
// apos a janela normal), mira limpa ao centrar o analogico;
// separacoes iguais ao cliente (separatePair iterativo,
// clamp da bola na separacao, resolveContacts no fim do tick,
// ordem do clampPlayer, gol antes de rede/postes); input sem
// validade (400ms zera, sem derrubar socket), varredura nao
// destroi sala em graca de reconexao, fragmentacao WS com
// teto acumulado de 64KB + ping limitado + pos-close ignorado,
// seqBase=max(ack,lastSeq). Regressao: test-audit-v198.js.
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
const SWEEP_MS = Number(process.env.SWEEP_MS || 30000); // varredura de salas (env so p/ teste)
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
const KICK_DISPUTE_MS = 70; // v1.98 auditoria: janela da disputa simultanea.
  // 70ms cobre a diferenca de transito entre dois claims do MESMO
  // instante (RTT tipico de dezenas de ms + 1 tick de 16,7ms) sem
  // bloquear a interceptacao reativa: reagir, apertar e o claim
  // chegar leva bem mais que 70ms, e a bola chutada a 640px/s ja
  // andou ~45px — segundo toque apos a janela funciona normal.
const BTN_COOLDOWN = 0.045; // mesmo cooldown por botao do offline
const BALL_ROLL = 30, BALL_DRAG_LIN = 0.68, BALL_DRAG_QUAD = 0.00034;
const WALL_REST = 0.88, POST_REST = 0.72, POST_R = 8, NET_REST = 0.10;
const PLAYER_MASS = 2.7, BALL_MASS = 1.0, GOAL_BACK_INSET = Math.round(GOAL * 0.07);
const SIDE_ESC = 75, BACK_ESC = 105; // grama de escape (cliente v1.49)
// v1.69: mesmos limites do cliente — antes o servidor prendia o
// centro em -60..W+60 e a predicao local ia ate a mureta real,
// gerando erro/correcao nas bordas (sensacao de lag)
function clampPlayer(p) {
  // v1.75: igual ao cliente — mureta zera a velocidade
  // perpendicular (antes o estado oficial mantinha vx~278
  // prensado na parede e o contato com a bola usava esse
  // momentum fantasma, divergindo da predicao local)
  // v1.98: MESMA ordem do clampPlayerBounds do cliente —
  // clamp X, postes, clamp Y (antes X,Y,postes: no canto do
  // poste o resultado final divergia da predicao local). A
  // barreira de saida de bola do cliente e offline-only e
  // NAO entra aqui.
  const xMin = -BACK_ESC + PLAYER_R, xMax = W + BACK_ESC - PLAYER_R;
  if (p.x < xMin) { p.x = xMin; if (p.vx < 0) p.vx = 0; }
  if (p.x > xMax) { p.x = xMax; if (p.vx > 0) p.vx = 0; }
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
  const yMin = -SIDE_ESC + PLAYER_R, yMax = H + SIDE_ESC - PLAYER_R;
  if (p.y < yMin) { p.y = yMin; if (p.vy < 0) p.vy = 0; }
  if (p.y > yMax) { p.y = yMax; if (p.vy > 0) p.vy = 0; }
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
function wsSendRaw(socket, payload, droppable) {
  if (!socket || socket.destroyed) return;
  // v1.75 backpressure: cliente lento/morto nao acumula estado
  // velho na fila TCP (head-of-line atrasava gol/chute e a
  // memoria crescia sem limite a 60Hz). Estado e pulado; fila
  // absurda derruba a conexao (a graca de reconexao segura).
  const queued = socket.writableLength || 0;
  if (droppable && queued > 65536) return;
  if (queued > 1048576) { try { socket.destroy(); } catch (e) {} return; }
  const len = payload.length;
  let head;
  if (len < 126) { head = Buffer.alloc(2); head[1] = len; }
  else if (len < 65536) { head = Buffer.alloc(4); head[1] = 126; head.writeUInt16BE(len, 2); }
  else { head = Buffer.alloc(10); head[1] = 127; head.writeBigUInt64BE(BigInt(len), 2); }
  head[0] = 0x81; // FIN + texto
  try { socket.write(Buffer.concat([head, payload])); } catch (e) { /* cliente caiu */ }
}
function wsAttach(socket, onMessage, onClose) {
  let buf = Buffer.alloc(0), closed = false, frags = null, fragBytes = 0;
  let pingTokens = 10, pingAt = Date.now(); // v1.98: ping WS ~10/s por conexao
  const close = () => { if (!closed) { closed = true; frags = null; onClose(); } };
  socket.on('data', (chunk) => {
    if (closed) return; // v1.98: dados apos frame de close sao ignorados
    buf = Buffer.concat([buf, chunk]);
    for (;;) {
      if (buf.length < 2) return;
      const opcode = buf[0] & 0x0f;
      const fragFin = (buf[0] & 0x80) !== 0;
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
      if (!masked) { socket.destroy(); return; } // RFC6455: cliente mascara
      if (opcode === 0x8) { socket.end(); close(); return; }        // close
      if (opcode === 0x9) {                                          // ping -> pong
        // v1.98: ping sem limite era amplificacao/CPU gratis
        // (pong por ping, fora do rate-limit de mensagens).
        // Balde de ~10/s; excesso e ignorado, nao derruba.
        const nowP = Date.now();
        pingTokens = Math.min(10, pingTokens + (nowP - pingAt) * 0.01);
        pingAt = nowP;
        if (pingTokens < 1) continue;
        pingTokens -= 1;
        const pl = Math.min(payload.length, 125);
        const pong = Buffer.from([0x8a, pl]);
        try { socket.write(Buffer.concat([pong, payload.subarray(0, pl)])); } catch (e) {}
        continue;
      }
      if (opcode === 0x1 || opcode === 0x0) {
        // v1.75: mensagem fragmentada (FIN=0 + continuacoes) e
        // remontada; antes a continuacao era descartada e a
        // mensagem se perdia em silencio.
        // v1.98: teto no ACUMULADO (64KB, igual frame unico) —
        // antes fragmentos sem FIN acumulavam sem limite na
        // memoria ate o FIN. Cliente real nao fragmenta: o
        // caminho normal fica intocado.
        if (opcode === 0x1) {
          frags = fragFin ? null : [payload];
          fragBytes = fragFin ? 0 : payload.length;
        } else if (frags) {
          fragBytes += payload.length;
          if (fragBytes > 65536 || frags.length >= 1024) { socket.destroy(); return; }
          frags.push(payload);
        }
        if (!fragFin) continue;
        const full = frags ? Buffer.concat(frags) : payload;
        frags = null; fragBytes = 0;
        if (full.length > 65536) { socket.destroy(); return; }
        try { onMessage(JSON.parse(full.toString('utf8'))); } catch (e) { /* ignora lixo */ }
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
           kickPressAt: 0, passPressAt: 0, kickCancelAt: 0, passCancelAt: 0,
           kickResolved: 0, passResolved: 0, lastSeq: 0, lastInputAt: 0 };
}
// v1.65: velocidade igual ao offline (accel/freio/grip/reversao/mira)
function stepPlayerVelocity(p, inp, dt) {
  const m = Math.hypot(inp.x, inp.y);
  let tx = 0, ty = 0;
  if (m > INPUT_DEADZONE) {
    const mag = Math.min(1, m);
    const aiming = inp.kh !== undefined || inp.ph !== undefined
      ? (inp.kh || inp.ph) : (inp.kick || inp.pass); // v1.75: segurar real, nao o buffer pos-soltar
    const speed = PLAYER_MAX * (aiming ? AIM_SLOW : 1);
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
    this.timeLeft = Number(process.env.MATCH_SECONDS || 180); this.goldenGoal = false; this.ended = false;
    this.onEnd = null;
    this.tick = 0; this.squeezeT = 0;
    this.lastKickAt = 0; this.lastKickSide = -1; // v1.98: ultimo disparo (disputa)
    this.dead = false;
    // v1.66: acumulador por tempo real — setInterval atrasado nao
    // deixa o servidor em camera lenta vs os clientes
    this._last = Date.now(); this._acc = 0; this._lastSnap = 0;
    this.timer = setInterval(() => {
      const now = Date.now();
      this._acc += Math.min(now - this._last, 250); this._last = now;
      let stepped = false;
      while (this._acc >= 1000 / TICK_HZ) {
        this._acc -= 1000 / TICK_HZ;
        try { this.step(1 / TICK_HZ); } catch (e) { console.error('step', e); }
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
      kc: p.kickClaimId, pc: p.passClaimId, input: p.input,
      kr: p.kickResolved, pr: p.passResolved, ls: p.lastSeq, li: p.lastInputAt }));
    this.players = [newPlayer(0), newPlayer(1)];
    this.players.forEach((p, i) => { p.ack = acks[i];
      p.kickPresses = keep[i].kp; p.passPresses = keep[i].pp;
      p.kickClaimId = keep[i].kc; p.passClaimId = keep[i].pc;
      p.kickResolved = keep[i].kr; p.passResolved = keep[i].pr;
      p.lastSeq = keep[i].ls; p.lastInputAt = keep[i].li;
      p.input = keep[i].input; });
    this.ball = { x: W / 2, y: H / 2, vx: 0, vy: 0 };
    this.lastKickAt = 0; this.lastKickSide = -1; // saida de bola: nova disputa
  }
  // v1.98 DISPUTA SIMULTANEA: dois claims validos do mesmo
  // instante disparavam os dois e o ultimo a chegar vencia (a
  // bola trocava de direcao sem ninguem ter reagido). Agora o
  // primeiro disparo registra lado/hora e o OUTRO lado dentro
  // de KICK_DISPUTE_MS e recusado; mesmo lado segue no cooldown
  // normal dele (45ms) e toque apos a janela e interceptacao.
  disputeBlocked(side, nowMs) {
    return this.lastKickSide >= 0 && this.lastKickSide !== side &&
      nowMs - this.lastKickAt < KICK_DISPUTE_MS;
  }
  noteKick(side, nowMs) { this.lastKickSide = side; this.lastKickAt = nowMs; }
  endMatch(reason) {
    if (this.ended) return;
    this.ended = true;
    this.broadcast({ t: 'match_end', score: this.score, reason,
                     goldenGoal: this.goldenGoal, tick: this.tick, st: Date.now() });
    this.broadcastState();
    const cb = this.onEnd; this.onEnd = null;
    this.destroy();
    if (cb) cb();
  }
  step(dt) {
    if (this.dead || this.ended) return;
    this.tick++;
    // v1.75 RELOGIO AUTORITATIVO: antes cada celular contava o
    // tempo local (inicio defasado pelo transito, congelava em
    // background), o gol de ouro nunca encerrava e a sala
    // ficava presa em "playing" p/ sempre. Agora o servidor
    // manda no relogio, no gol de ouro e no fim.
    if (!this.goldenGoal) {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) {
        this.timeLeft = 0;
        if (this.score[0] === this.score[1]) {
          this.goldenGoal = true;
          this.broadcast({ t: 'golden_goal', score: this.score, tick: this.tick, st: Date.now() });
        } else { this.endMatch('time'); return; }
      }
    }
    let firedThisTick = false; // v1.98: no maximo 1 disparo por tick
    const stepNow = Date.now();
    for (let i = 0; i < 2; i++) {
      const p = this.players[i];
      // v1.98 INPUT SEM VALIDADE: o cliente manda heartbeat de
      // 33ms; sem input ha >400ms (~12 heartbeats perdidos) o
      // ultimo input nao pode seguir valendo — o jogador
      // corria/chutava sozinho com a rede travada (socket
      // aberto, sem queda p/ zerar). Zera input/kh/ph e desarma
      // o latch como um soltar; NAO derruba o socket (a graca
      // de reconexao continua valendo se cair de vez).
      if (p.lastInputAt && stepNow - p.lastInputAt > 400 &&
          (p.input.x || p.input.y || p.input.kick || p.input.pass ||
           p.input.kh || p.input.ph)) {
        p.input = { x: 0, y: 0, kick: false, pass: false, kh: false, ph: false,
                    kp: p.input.kp, pp: p.input.pp };
        if (p.kickLatch && !p.kickCancelAt) p.kickCancelAt = stepNow;
        if (p.passLatch && !p.passCancelAt) p.passCancelAt = stepNow;
        p.kickAim = null; p.passAim = null;
      }
      const inp = p.input;
      // v1.69: ack = input APLICADO neste tick. Antes o ack era
      // marcado na RECEPCAO: snapshot podia confirmar input que
      // ainda nao tinha mexido o jogador, o replay do cliente
      // excluia ele e o alvo ficava ~1 tick atras (puxao/lag).
      if (p.pendingAck > p.ack) p.ack = p.pendingAck;
      stepPlayerVelocity(p, inp, dt);
      // v1.75: posicao anda dentro dos sub-passos, intercalada
      // com bola/corpos igual ao physicsTick offline (antes o
      // jogador andava o tick inteiro e a bola depois: angulo
      // de contato divergia da predicao em disputa)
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
        p.kickPresses++;
        p.kickLatch = nowMs + KICK_LATCH_MS; p.kickFired = false;
        p.kickPressAt = nowMs; p.kickCancelAt = 0;
        p.kickAim = { x: inp.x, y: inp.y }; }
      if (inp.pp === undefined && inp.pass && !p.prevPass) {
        p.passPresses++;
        p.passLatch = nowMs + KICK_LATCH_MS; p.passFired = false;
        p.passPressAt = nowMs; p.passCancelAt = 0;
        p.passAim = { x: inp.x, y: inp.y }; }
      // segurando e mirando: mira acompanha o analogico.
      // v1.98: analogico voltou ao centro segurando = mira
      // armazenada limpa, senao o latch chutava com a direcao
      // antiga (kax/kay do aperto) que o jogador ja abandonou.
      const stickMag = Math.hypot(inp.x, inp.y);
      if (heldKick) p.kickAim = stickMag > 0.1 ? { x: inp.x, y: inp.y } : null;
      if (heldPass) p.passAim = stickMag > 0.1 ? { x: inp.x, y: inp.y } : null;
      if (!inp.kick) p.kickFired = false;
      if (!inp.pass) p.passFired = false;
      p.prevKick = !!inp.kick; p.prevPass = !!inp.pass;
      // v1.75: aperto ja resolvido (claim aceito ou latch que
      // disparou) NUNCA dispara de novo. Antes o claim chegava
      // antes do input com kp, o input rearmava o latch e o
      // passe/fake disparava 2x ~45ms depois (forca extra que
      // o chutador nao previu = divergencia).
      const wantKick = !p.kickFired && p.kickPresses > p.kickResolved && (heldKick ||
        (nowMs < p.kickLatch && !(p.kickCancelAt && nowMs >= p.kickCancelAt)));
      const wantPass = !p.passFired && p.passPresses > p.passResolved && (heldPass ||
        (nowMs < p.passLatch && !(p.passCancelAt && nowMs >= p.passCancelAt)));
      const b = this.ball;
      const dx = b.x - p.x, dy = b.y - p.y;
      const d = Math.hypot(dx, dy);
      // v1.98: empate de tick nao sobrescreve — se o lado 0 ja
      // disparou neste tick (ou o outro lado disparou dentro da
      // janela de disputa), este aperto e recusado e resolvido
      // (nao fica armado p/ disparar sozinho ao fim da janela;
      // interceptacao legitima e um novo toque). O passo de
      // velocidade/cooldown do jogador NAO e pulado: so o chute.
      if ((wantKick || wantPass) && d <= KICK_REACH &&
          (firedThisTick || this.disputeBlocked(i, nowMs))) {
        if (wantKick && p.kickCd <= 0) {
          p.kickLatch = 0; p.kickResolved = p.kickPresses; }
        if (wantPass && p.passCd <= 0) {
          p.passLatch = 0; p.passResolved = p.passPresses; }
      } else if ((wantKick && p.kickCd <= 0 || wantPass && p.passCd <= 0) && d <= KICK_REACH) {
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
        if (isPass) { p.passCd = BTN_COOLDOWN; p.passFired = true; p.passLatch = 0;
          p.passResolved = p.passPresses; p.passClaimId = p.passPresses; }
        else { p.kickCd = BTN_COOLDOWN; p.kickFired = true; p.kickLatch = 0;
          p.kickResolved = p.kickPresses; p.kickClaimId = p.kickPresses; }
        firedThisTick = true; this.noteKick(i, nowMs); // v1.98 disputa
        this.broadcastKick(i, Math.round(eff)); // v1.73: aviso imediato aos dois
      }
    }
    // corpo a corpo roda nos sub-passos (collidePair offline)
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
    // v1.76: SEM anti-bola-parada no online. O impulso do
    // offline (2,5s parada -> 170 p/ o centro, portado na
    // v1.75) fazia a bola parada andar SOZINHA: rolava ~140px,
    // passava do centro, parava e 2,5s depois voltava — o
    // "lag" que o Lucas filmou. No online os dois jogadores
    // alcancam a bola em qualquer lugar (grama de escape +
    // alcance do chute), entao bola parada fica parada; a
    // prensa entre os dois corpos continua resolvida pelo
    // anti-prensa acima.
    const h = dt / 4;
    let goalScorer = -1;
    for (let sub = 0; sub < 4; sub++) {
      for (const p of this.players) {
        p.x += p.vx * h; p.y += p.vy * h; clampPlayer(p);
      }
      const prevX = b.x;
      b.x += b.vx * h; b.y += b.vy * h;
      // v1.75: gol testado no SUB-PASSO com a boca cheia do
      // offline (antes 1x/tick e boca estreitada pelo poste:
      // bola cruzando a <=8px do poste era gol offline e
      // tabela no servidor). v1.98: o teste mora dentro de
      // ballWalls, na ordem do offline (paredes de fundo ->
      // gol -> rede/postes); antes rede/poste podiam mover a
      // bola p/ fora do limiar antes do teste.
      const scorer = this.ballWalls(prevX, gy0, gy1);
      if (scorer >= 0) { goalScorer = scorer; break; }
      this.collidePair();
      for (const p of this.players) this.collideBall(p);
      this.clampBallInside(gy0, gy1);
      for (let k = 0; k < 4; k++) {
        this.separatePair();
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
    if (goalScorer >= 0) {
      const scorer = goalScorer;
      this.score[scorer]++;
      this.broadcast({ t: 'goal', scorer, score: this.score,
                       goldenGoal: this.goldenGoal, tick: this.tick, st: Date.now() });
      if (this.goldenGoal) { this.endMatch('golden_goal'); return; }
      this.resetPositions();
      this.squeezeT = 0;
      this.broadcastState(); // v1.73: meio de campo na hora, sem esperar o snapshot
      this._lastSnap = Date.now();
    }
    // v1.98 separacao final = resolveContacts do cliente:
    // corpos, bola, clamp da bola, repetido 4x, e a ultima
    // palavra e dos corpos. Antes era so resolveBodies(false),
    // que podia empurrar um jogador p/ dentro da bola e o
    // estado enviado penetrava jogador x bola.
    for (let k = 0; k < 4; k++) {
      this.separatePair();
      for (const p of this.players) this.separateBallShared(p);
      this.clampBallInside(gy0, gy1);
    }
    this.separatePair();
  }
  separatePair() { // igual ao separatePair do cliente/offline
    // v1.98: iterativo (ate 12x) com clamp a cada iteracao,
    // como o cliente — um empurrao unico deixava residuo com
    // um corpo prensado na mureta/canto (o clamp desfazia
    // metade). Centros coincidentes: direcao pelo lado de
    // `a` (lado 0 aqui, team 0 no cliente: dx=+1, cada um p/
    // seu lado) e d NAO vira 1 — empurrao correto de 36px
    // p/ cada um (antes 35,5px e residuo de 1px).
    const a = this.players[0], c = this.players[1];
    const min = PLAYER_R * 2;
    for (let i = 0; i < 12; i++) {
      let dx = c.x - a.x, dy = c.y - a.y;
      const d = Math.hypot(dx, dy);
      if (d >= min - 0.001) return;
      if (d < 0.001) { dx = 1; dy = 0; } else { dx /= d; dy /= d; }
      const push = (min - d) / 2;
      a.x -= dx * push; a.y -= dy * push;
      c.x += dx * push; c.y += dy * push;
      clampPlayer(a); clampPlayer(c);
    }
  }
  collidePair() { // igual ao collidePair do cliente/offline:
    // restituicao por impacto + atrito tangencial (antes o
    // servidor usava impulso fixo 0,7 sem atrito: deslize
    // ombro-a-ombro divergia da predicao)
    const a = this.players[0], c = this.players[1];
    let dx = c.x - a.x, dy = c.y - a.y;
    const d = Math.hypot(dx, dy), min = PLAYER_R * 2;
    if (d >= min) return;
    if (d < 0.001) { dx = 1; dy = 0; } else { dx /= d; dy /= d; }
    this.separatePair();
    const rvx = c.vx - a.vx, rvy = c.vy - a.vy;
    const rvn = rvx * dx + rvy * dy;
    if (rvn < 0) {
      const e = restByImpact(-rvn, 0.30, 0.48, 400);
      const jn = -(1 + e) * rvn / 2;
      a.vx -= jn * dx; a.vy -= jn * dy;
      c.vx += jn * dx; c.vy += jn * dy;
      const tx = -dy, ty = dx, rvt = rvx * tx + rvy * ty;
      const jt = clamp(-rvt * 0.16, -Math.abs(jn) * 0.55, Math.abs(jn) * 0.55);
      a.vx -= jt * tx; a.vy -= jt * ty;
      c.vx += jt * tx; c.vy += jt * ty;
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
    // v1.75: id monotonico e ainda nao resolvido (antes bastava
    // alternar ids p/ chutar a cada 45ms sem apertar)
    const resolved = isPass ? p.passResolved : p.kickResolved;
    if (id <= resolved || id > resolved + 5) return;
    if (isPass ? p.passCd > 0 : p.kickCd > 0) return;
    // v1.98: claim do outro lado dentro da janela de disputa e
    // recusado E resolvido — sem resolver, o latch do input com
    // o mesmo kp dispararia depois (duplo chute atrasado).
    if (this.disputeBlocked(side, Date.now())) {
      if (isPass) { p.passLatch = 0; p.passResolved = id;
        p.passPresses = Math.max(p.passPresses, id); }
      else { p.kickLatch = 0; p.kickResolved = id;
        p.kickPresses = Math.max(p.kickPresses, id); }
      return;
    }
    const bx = Number(msg.bx), by = Number(msg.by);
    const bvx = Number(msg.bvx), bvy = Number(msg.bvy);
    const px = Number(msg.px), py = Number(msg.py);
    if (![bx, by, bvx, bvy, px, py].every(Number.isFinite)) return;
    // v1.75: forca/direcao coerentes com a formula do offline.
    // Antes passe de 350 podia lancar a bola a 830 em qualquer
    // direcao, teleportar ~170px e ate colocar dentro da rede.
    const effIn = Number(msg.eff);
    const fakeEff = Math.round(msg.power * 0.38);
    if (effIn !== msg.power && effIn !== fakeEff) return;
    const spd = Math.hypot(bvx, bvy);
    const spdCap = isPass ? 440 : (effIn === fakeEff ? 370 : BALL_MAX);
    if (spd > spdCap || spd < effIn * 0.45) return;
    if (Math.hypot(bx - px, by - py) > PLAYER_R + BALL_R + 22) return; // alcance offline + folga
    if (Math.hypot(bx - b.x, by - b.y) > 130) return;  // foto perto da bola oficial
    if (Math.hypot(px - p.x, py - p.y) > 130) return;  // e do jogador oficial
    { // direcao esperada pela formula (contato + mira)
      let ax = clamp(Number(msg.ax) || 0, -1, 1), ay = clamp(Number(msg.ay) || 0, -1, 1);
      const am = Math.hypot(ax, ay);
      if (am > 1) { ax /= am; ay /= am; }
      const ddx = bx - px, ddy = by - py, dd = Math.hypot(ddx, ddy) || 1;
      const ux = ddx / dd, uy = ddy / dd;
      const fake = effIn === fakeEff && !isPass;
      let mx = fake ? ux * 0.35 + ax * 0.65 : ux * 0.65 + ax * 0.35;
      let my = fake ? uy * 0.35 + ay * 0.65 : uy * 0.65 + ay * 0.35;
      const mm = Math.hypot(mx, my) || 1; mx /= mm; my /= mm;
      if (spd > 60 && (bvx * mx + bvy * my) / spd < 0.80) return;
    }
    // v1.74 NITIDEZ: adota POSICAO + velocidade da foto, avancadas
    // pelo transito de ida estimado (tr, clamp 0-70ms) com o
    // arrasto da fisica. Antes so a velocidade era adotada, na
    // posicao velha da bola oficial: a trajetoria do servidor
    // nascia atrasada pelo transito (~17-25px no voo de chute),
    // a correcao puxava quem chutou p/ tras e empurrava o
    // defensor p/ frente o voo inteiro — chute/bola menos
    // nitidos que o offline e divergencia mediana de 13px
    // entre as telas (medido, RTT 54ms).
    const tr = clamp(Number(msg.tr) || 0, 0, 60) / 1000;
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
    if (Math.hypot(nx - b.x, ny - b.y) > 190) return; // avancada ainda plausivel
    b.x = nx; b.y = ny; b.vx = nvx; b.vy = nvy;
    // reacao no corpo igual ao offline (o cliente ja reagiu na
    // tela dele; o estado oficial acompanha)
    const eff = clamp(Number(msg.eff) || msg.power, 0, 640);
    const bs = Math.hypot(bvx, bvy) || 1;
    p.vx -= (bvx / bs) * eff * 0.045; p.vy -= (bvy / bs) * eff * 0.045;
    if (isPass) { p.passCd = BTN_COOLDOWN; p.passFired = true; p.passLatch = 0;
      p.passClaimId = id; p.passResolved = id;
      p.passPresses = Math.max(p.passPresses, id); }
    else { p.kickCd = BTN_COOLDOWN; p.kickFired = true; p.kickLatch = 0;
      p.kickClaimId = id; p.kickResolved = id;
      p.kickPresses = Math.max(p.kickPresses, id); }
    this.noteKick(side, Date.now()); // v1.98 disputa simultanea
    this.broadcastKick(side, Math.round(eff));
  }
  broadcastState() {
    const b = this.ball;
    this.broadcast({ t: 'state', tick: this.tick, st: Math.round(Date.now() - this._acc), // v1.74: instante do estado (fronteira do tick)
      timeLeft: +this.timeLeft.toFixed(2), goldenGoal: this.goldenGoal,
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
        b.vy = imp * restByImpact(imp, 0.45, WALL_REST, 300); b.vx *= 0.98; } }
    else if (b.y > H - BALL_R) { b.y = H - BALL_R;
      if (b.vy > 0) { const imp = b.vy;
        b.vy = -imp * restByImpact(imp, 0.45, WALL_REST, 300); b.vx *= 0.98; } }
    if (!inOpening) {
      if (b.x < BALL_R && prevX >= 0) { b.x = BALL_R;
        if (b.vx < 0) { const imp = -b.vx;
          b.vx = imp * restByImpact(imp, 0.45, WALL_REST, 300); b.vy *= 0.98; } }
      else if (b.x > W - BALL_R && prevX <= W) { b.x = W - BALL_R;
        if (b.vx > 0) { const imp = b.vx;
          b.vx = -imp * restByImpact(imp, 0.45, WALL_REST, 300); b.vy *= 0.98; } }
    }
    // v1.98: gol na MESMA ordem logica do offline — depois das
    // paredes de fundo, antes de rede/postes (mesmo limiar e
    // mesmos eventos; retorna o marcador ou -1)
    if (b.y > gy0 && b.y < gy1 && (b.x + BALL_R < 0 || b.x - BALL_R > W))
      return b.x < 0 ? 1 : 0;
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
    return -1; // sem gol neste sub-passo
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
    // v1.98: igual ao cliente — a bola separada nao pode ficar
    // fora da linha/rede (antes so os chamadores clampavam, e
    // nem todos: collideBall chamava sem clamp depois)
    this.clampBallInside(H / 2 - GOAL / 2, H / 2 + GOAL / 2);
  }
  wallPinDrag(p) {
    // v1.99 PRENSA NA PAREDE: igual ao cliente — bola encostada
    // na linha e jogador prensando: atrito tangencial arrasta a
    // bola junto ao longo da parede, ate a velocidade tangencial
    // do jogador, nunca alem; reacao leve no corpo.
    const b = this.ball;
    const gy0 = H / 2 - GOAL / 2, gy1 = H / 2 + GOAL / 2;
    let nx = 0, ny = 0;
    if (b.y <= BALL_R + 1.5) ny = -1;
    else if (b.y >= H - BALL_R - 1.5) ny = 1;
    else if (!(b.y > gy0 + POST_R && b.y < gy1 - POST_R)) {
      if (b.x <= BALL_R + 1.5) nx = -1;
      else if (b.x >= W - BALL_R - 1.5) nx = 1;
    }
    if (!nx && !ny) return;
    if (p.vx * nx + p.vy * ny < 30 && (p.x - b.x) * nx + (p.y - b.y) * ny > -20) return;
    const tx = -ny, ty = nx;
    const vtB = b.vx * tx + b.vy * ty, vtP = p.vx * tx + p.vy * ty;
    if (vtB * vtP < 0 || Math.abs(vtB) >= Math.abs(vtP)) return;
    if (!nx && ((b.x <= BALL_R + 1.5 && vtP < 0) || (b.x >= W - BALL_R - 1.5 && vtP > 0))) return;
    if (!ny && ((b.y <= BALL_R + 1.5 && vtP * ty < 0) || (b.y >= H - BALL_R - 1.5 && vtP * ty > 0))) return;
    const dv = (vtP - vtB) * 0.18;
    b.vx += dv * tx; b.vy += dv * ty;
    p.vx -= dv * tx * (BALL_MASS / PLAYER_MASS) * 0.3;
    p.vy -= dv * ty * (BALL_MASS / PLAYER_MASS) * 0.3;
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
    this.wallPinDrag(p);
    const sp = Math.hypot(b.vx, b.vy);
    if (sp > BALL_MAX) { b.vx *= BALL_MAX / sp; b.vy *= BALL_MAX / sp; }
  }
  broadcast(obj) {
    const payload = Buffer.from(JSON.stringify(obj));
    const droppable = obj.t === 'state'; // v1.75: estado velho nao enfileira
    for (const c of this.clients) if (c && !c.gone) wsSendRaw(c.socket, payload, droppable);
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
function roomsPayload() {
  const list = [...rooms.values()]
    .filter(r => r.visibility === 'public' && !r.closed)
    .sort((a, b) => a.createdAt - b.createdAt)
    .map(publicRoomView);
  return Buffer.from(JSON.stringify({ t: 'rooms', rooms: list }));
}
function broadcastRooms() {
  const payload = roomsPayload(); // serializa 1x p/ todos
  for (const c of clients) if (!c.gone) wsSendRaw(c.socket, payload, true);
}
function sendRooms(client) { // v1.75: hello responde so a quem pediu
  if (!client.gone) wsSendRaw(client.socket, roomsPayload(), true);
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
  if (rooms.size >= 200) return roomError(client, 'full', 'Servidor cheio agora. Tenta de novo em instantes.');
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
        const mp = room.match.players[i];
        // v1.75: retomada leva placar/tempo/ack/contadores —
        // antes o cliente zerava tudo e a reconciliacao morria
        // (ack alto descartava o historico) e o relogio voltava
        // a 180s contra o do adversario
        wsSend(client.socket, { t: 'matched', side: i,
          opponent: room.players[1 - i] ? room.players[1 - i].name : 'Rival',
          roomId: room.id, resumed: true,
          score: room.match.score, timeLeft: +room.match.timeLeft.toFixed(2),
          goldenGoal: room.match.goldenGoal, tick: room.match.tick,
          // v1.98: seqBase = max(ack, lastSeq) — o cliente
          // restaura seq a partir daqui e inputs com seq <=
          // lastSeq sao descartados; com seqBase=ack<lastSeq os
          // primeiros inputs da retomada eram jogados fora.
          seqBase: Math.max(mp.ack || 0, mp.lastSeq || 0),
          kickPresses: mp.kickPresses,
          passPresses: mp.passPresses });
        room.match.broadcastState();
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
  m.onEnd = () => { // v1.75: fim autoritativo libera a sala p/ revanche
    if (room.match === m) room.match = null;
    for (const p of room.players) if (p && p.match === m) p.match = null;
    touch(room); sendRoom(room); broadcastRooms();
  };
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
    // v1.98: sala com graca de reconexao pendente NAO e
    // destruida pela varredura — antes, os dois caindo juntos
    // (ex.: Wi-Fi dos dois) perdiam a sala/partida na proxima
    // varredura, mesmo dentro dos 30s de graca. So destroi
    // sem vivos E sem graca ativa; quando a graca expira, o
    // leaveRoom do timer encerra a sala.
    const graceActive = room.players.some(p => p && p.gone && p.graceTimer);
    if (!alive && !graceActive) { destroyRoom(room); continue; }
    if (!room.match && !graceActive && now - room.lastActivity > ROOM_TTL_MS)
      destroyRoom(room, 'A sala expirou por inatividade.');
  }
}, SWEEP_MS).unref();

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
  if (clients.size >= 500) { try { socket.destroy(); } catch (e) {} return; }
  const client = { socket, name: 'Jogador', room: null, match: null,
                   side: 0, gone: false, graceTimer: null,
                   tokens: 240, tokensAt: Date.now(), joinTries: [] };
  clients.add(client);
  wsAttach(socket, (msg) => {
    if (!msg || typeof msg.t !== 'string') return;
    // v1.75 rate-limit por conexao (input legitimo ~60/s + ping)
    const nowR = Date.now();
    client.tokens = Math.min(240, client.tokens + (nowR - client.tokensAt) * 0.12);
    client.tokensAt = nowR;
    if (client.tokens < 1) return;
    client.tokens -= 1;
    if (msg.name) client.name = String(msg.name).slice(0, 24) || 'Jogador';
    switch (msg.t) {
      case 'hello':
        sendRooms(client); // v1.75: so p/ quem pediu (era amplificacao p/ todos)
        break;
      case 'create_room':
        createRoom(client, msg.visibility);
        break;
      case 'join_room':
        joinRoom(client, rooms.get(String(msg.roomId || '')), false);
        break;
      case 'join_code': {
        const nowJ = Date.now();
        client.joinTries = client.joinTries.filter(t => nowJ - t < 60000);
        if (client.joinTries.length >= 12)
          return roomError(client, 'rate', 'Muitas tentativas de código. Espera um pouco.');
        client.joinTries.push(nowJ);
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
        else if (!room.players[1] || room.players[0].gone || room.players[1].gone)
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
          // v1.75: seq estritamente crescente (seq gigante/velho
          // travava o ack e matava o replay do proprio cliente)
          if (Number.isFinite(msg.seq)) {
            const sq = msg.seq | 0;
            if (sq <= p.lastSeq || sq > p.lastSeq + 600) break;
            p.lastSeq = sq;
          }
          let ix = clamp(Number(msg.x) || 0, -1, 1), iy = clamp(Number(msg.y) || 0, -1, 1);
          const im = Math.hypot(ix, iy);
          if (im > 1) { ix /= im; iy /= im; } // diagonal igual ao offline (<=1)
          p.input = { x: ix, y: iy,
                      kick: !!msg.kick, pass: !!msg.pass,
                      kh: msg.kh === undefined ? undefined : !!msg.kh,
                      ph: msg.ph === undefined ? undefined : !!msg.ph,
                      kp: Number.isFinite(msg.kp) ? msg.kp | 0 : undefined,
                      pp: Number.isFinite(msg.pp) ? msg.pp | 0 : undefined };
          if (Number.isFinite(msg.seq)) p.pendingAck = Math.max(p.pendingAck || 0, msg.seq | 0);
          p.lastInputAt = Date.now(); // v1.98: validade do input (400ms)
          // v1.73: aperto novo (contador) arma 1 disparo com a
          // mira do aperto; soltar desarma apos janela curta de
          // 100ms do aperto (toque rapido em alcance ainda sai,
          // toque fora do alcance nao chuta sozinho depois).
          const nowMs = Date.now();
          if (p.input.kp !== undefined && p.input.kp > p.kickPresses &&
              p.input.kp <= p.kickPresses + 5 && p.input.kp > p.kickResolved) {
            p.kickPresses = p.input.kp;
            p.kickLatch = nowMs + KICK_LATCH_MS; p.kickFired = false;
            p.kickPressAt = nowMs; p.kickCancelAt = 0;
            p.kickAim = { x: clamp(Number(msg.kax) || 0, -1, 1),
                          y: clamp(Number(msg.kay) || 0, -1, 1) };
          }
          if (p.input.pp !== undefined && p.input.pp > p.passPresses &&
              p.input.pp <= p.passPresses + 5 && p.input.pp > p.passResolved) {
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
    // v1.75: sem fantasma — input zerado na queda (antes o
    // desconectado corria/chutava com o ultimo input por 30s)
    if (client.match) {
      const p = client.match.players[client.side];
      if (p) p.input = { x: 0, y: 0, kick: false, pass: false, kh: false, ph: false,
                         kp: p.kickPresses, pp: p.passPresses };
    }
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
