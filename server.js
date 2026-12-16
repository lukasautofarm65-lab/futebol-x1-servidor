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
//   cliente -> {t:"hello", name}            identifica
//   v3.24: sem salas publicas/privadas nem codigo na UI. Sala e
//   so interna (ranqueada/convite de amigo, invisivel).
//   cliente -> {t:"join_code", code, name}  aceite interno do convite
//   cliente -> {t:"leave_room"} | {t:"start_match"}
//   cliente -> {t:"input", seq, x:-1..1, y:-1..1, kick:bool, pass:bool}
//   cliente -> {t:"ping", ts}  servidor -> {t:"pong", ts}
//   servidor -> {t:"room", room:{id,visibility,name,status,
//     you:{side,host}, players:[{name,host,connected},...]}}
//     (interno, sem codigo; cliente nao mostra tela de sala)
//   servidor -> {t:"room_error", code, message}
//   servidor -> {t:"matched", side:0|1, opponent:"nome", roomId}
//   servidor -> {t:"state", tick, ball:{x,y,vx,vy}, players:[{x,y,vx,vy,ack},...], score:[a,b]}
//     ack = seq do ultimo input recebido daquele jogador (v1.63:
//     o cliente reaplica os inputs > ack sobre a posicao oficial)
//   servidor -> {t:"goal", scorer:0|1, score:[a,b]}
//   servidor -> {t:"opponent_left"} | {t:"room_closed", message}
// v2.02 RANQUEADO + GOOGLE (camada competitiva isolada, sem tocar
// fisica/salas/reconexao): contas com token/recovery (hash), fila
// por proximidade, 5 patentes, +15/-15/0, abandono, historico/
// ranking/conquistas/auditoria, barreira de saida de bola online
// (igual ao offline) e login Google (sub validado via JWKS;
// navegador do sistema + codigo de uso unico, sem segredo no
// cliente). Protocolo rank_* detalhado no bloco v2.02 abaixo.
// v2.04 SERVIDOR (sem tocar fisica/salas/reconexao/regras
// ranqueadas): carteira (coins/diamonds), skins cosmeticas,
// missoes diarias, recompensa diaria com streak, amigos/
// bloqueio (bloqueio impede pareamento), exclusao de conta,
// versao minima p/ fila ranqueada (MIN_CLIENT_VERSION=204),
// fila com estimativa honesta + timeout de 5 min, moderacao
// de nomes pt-BR (chat nao tem handler neste servidor: e so
// cliente; aqui filtramos nomes e registramos) e GET /termos.
// Amizade NAO e mutua: adicionar poe so na lista de quem
// adicionou. Dia das missoes/diaria = America/Sao_Paulo
// (Intl; fallback UTC-3 fixo, equivalente sem horario de verao).
// v2.11 LOJA (so servidor): 6 skins de conquista (nao
// compraveis, concessao automatica permanente) + 1 limitada
// de temporada (temporada_solsticio, 120 diamantes ate
// 2027-01-31T23:59:59-03:00), oferta do dia deterministica
// (-30%), cashback de 1a compra do dia em coins, presente de
// skin de diamantes p/ amigo (rank_gift_skin, idempotente
// por reqId) e conjuntos/titulos cosmeticos em profile.shop.
// MIN_CLIENT_VERSION=211 p/ fila (auth antigo segue ok).
// v2.35 ZERO ONLINE: st do snapshot = fronteira real do tick
// (_tickAt), diag de snaps/duplicados/tempo de step por partida.
// v2.29 CHAT (aditivo; cliente antigo ignora os t novos):
// chat global do lobby (chat_global/chat_global_sync ->
// chat_global/chat_global_history/chat_global_presence, so
// quem esta fora de sala) e chat da sala/partida (chat_match/
// chat_match_sync -> chat_match/chat_match_history, so os 2
// participantes da sala). Historico recente em memoria (50),
// anti-spam por conexao, max 200 chars, palavroes mascarados
// (maskProfanity v2.04), nickname sempre do servidor.
// v2.48 FISICA ONLINE = OFFLINE (ordem do Lucas): alcance
// PASSE/CHUTE ACTION_R=71 igual ao offline (colisao corpo-bola
// continua 53), CHUTE armado so enquanto segurado, PASSE so no
// toque/claim, sem buffer pos-soltar, sem swept, sem disputa
// 70ms e sem limite de 1 disparo/tick. Servidor autoritativo
// recalcula o impulso; pending/history sao so compensacao de
// transporte p/ claim que ja disparou dentro de 71 na predicao.
// v2.27 PERFORMANCE (sem mudar fisica/autoridade/ranked/sync/
// protocolo): broadcastRooms coalescido (max 1/300ms, hello
// direto, disconnect sem sala nao broadcast), frame WS montado
// 1x por broadcast, snapshot corretivo do kick_reject max
// ~10/s por partida (kick_reject imediato), save cosmetico em
// fila assincrona serializada coalescida em 1s (critico segue
// sincrono: pending/apply do resultado, credenciais, exclusao;
// flush no SIGTERM e na desconexao; .bak rotaciona max 1x/min),
// heartbeat (ping WS do servidor ~20s, terminate apos 75s sem
// sinal -> graca de reconexao existente), constantes hoisted,
// paginas HTTP pre-montadas, /health cacheado 1s e cache de
// sortedPlayers invalidado em pontos/nome/stats.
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
const COLLISION_R = PLAYER_R + BALL_R; // 53: colisao corpo-bola (NAO e elegibilidade)
const ACTION_R = PLAYER_R + BALL_R + 18; // v2.48: 71, alcance PASSE/CHUTE igual offline
const CLAIM_PHOTO_TOL = 0.002; // so arredondamento de transporte da foto
const ACTION_HISTORY_MS = 250; // retencao do historico oficial de acao
const ACTION_HISTORY_MAX = 96; // teto de amostras (anel pre-alocado)
const CLAIM_PENDING_MS = 300; // janela server-side do claim em transito
// (300ms: DB em RTT 200ms precisa da geometria oficial entrar em 71;
// continua so compensacao de transporte, nunca afrouxa alem de 71)
const WIND_ON = 460, WIND_OFF = 425; // histerese igual offline
const BTN_COOLDOWN = 0.045;
const KO_COUNTDOWN_MS = 3000; // v2.30: barreira de saida = contagem 3,2,1,VAI (nunca infinita) // mesmo cooldown por botao do offline
const BALL_ROLL = 30, BALL_DRAG_LIN = 0.68, BALL_DRAG_QUAD = 0.00034;
const WALL_REST = 0.88, POST_REST = 0.72, POST_R = 8, NET_REST = 0.10;
const PLAYER_MASS = 2.7, BALL_MASS = 1.0, GOAL_BACK_INSET = Math.round(GOAL * 0.07);
const SIDE_ESC = 75, BACK_ESC = 105; // grama de escape (cliente v1.49)
// v2.27: constantes hoisted (mesmos valores/ordem de antes;
// clampPlayer/ballWalls/clampBallInside rodam 60Hz x sub-passos
// e nao alocam mais arrays nem recalculam limites por chamada)
const GY0 = H / 2 - GOAL / 2, GY1 = H / 2 + GOAL / 2;
const CLAMP_X_MIN = -BACK_ESC + PLAYER_R, CLAMP_X_MAX = W + BACK_ESC - PLAYER_R;
const CLAMP_Y_MIN = -SIDE_ESC + PLAYER_R, CLAMP_Y_MAX = H + SIDE_ESC - PLAYER_R;
const POST_MIN_D = PLAYER_R + POST_R;
const POST_POINTS = [[0, GY0], [0, GY1], [W, GY0], [W, GY1]]; // ordem gx->gy de antes
const NET_SEGS = [0, 1].map(side => {
  const dir = side ? 1 : -1, mx = side ? W : 0, bx = mx + dir * GOAL_DEPTH;
  return [[mx, GY0, bx, GY0 + GOAL_BACK_INSET],
          [mx, GY1, bx, GY1 - GOAL_BACK_INSET],
          [bx, GY0 + GOAL_BACK_INSET, bx, GY1 - GOAL_BACK_INSET]];
});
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
// v2.27: frame montado UMA vez e reutilizado p/ todos os
// destinatarios do broadcast (antes Buffer.concat por cliente).
function wsFrame(payload) {
  const len = payload.length;
  let head;
  if (len < 126) { head = Buffer.alloc(2); head[1] = len; }
  else if (len < 65536) { head = Buffer.alloc(4); head[1] = 126; head.writeUInt16BE(len, 2); }
  else { head = Buffer.alloc(10); head[1] = 127; head.writeBigUInt64BE(BigInt(len), 2); }
  head[0] = 0x81; // FIN + texto
  return Buffer.concat([head, payload]);
}
const WS_PING_FRAME = Buffer.from([0x89, 0]); // v2.27 heartbeat
function wsSendFrame(socket, frame, droppable) {
  if (!socket || socket.destroyed) return;
  // v1.75 backpressure: cliente lento/morto nao acumula estado
  // velho na fila TCP (head-of-line atrasava gol/chute e a
  // memoria crescia sem limite a 60Hz). Estado e pulado; fila
  // absurda derruba a conexao (a graca de reconexao segura).
  const queued = socket.writableLength || 0;
  if (droppable && queued > 1024) return; // v2.49: ~2 snapshots; estado fresco chega em 16ms, velho nao bloqueia kick/gol
  if (queued > 1048576) { try { socket.destroy(); } catch (e) {} return; }
  try { socket.write(frame); } catch (e) { /* cliente caiu */ }
}
function wsSendRaw(socket, payload, droppable) {
  wsSendFrame(socket, wsFrame(payload), droppable);
}
function wsAttach(socket, onMessage, onClose, onActivity) {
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
      if (onActivity) onActivity(); // v2.27: qualquer frame = sinal de vida
      if (opcode === 0x8) { socket.end(); close(); return; }        // close
      if (opcode === 0xa) continue; // v2.27: pong do heartbeat (WebView responde nativo)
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
        const pong = Buffer.alloc(2 + pl); // v2.27: sem concat
        pong[0] = 0x8a; pong[1] = pl;
        payload.copy(pong, 2, 0, pl);
        try { socket.write(pong); } catch (e) {}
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
  // v2.27: FIN do cliente em lobby ocioso (sem escrita do
  // servidor p/ forcar RST) so emitia 'end' e a conexao ficava
  // half-open: desconexao/graca/flush so aconteciam no heartbeat.
  socket.on('end', () => { try { socket.end(); } catch (e) {} close(); });
}

// ---------- Partida ----------
function newPlayer(side) {
  return { x: side === 0 ? W * 0.40 : W * 0.60, y: H / 2, vx: 0, vy: 0,
           face: side === 0 ? 0 : Math.PI, // igual offline (reset por lado)
           input: { x: 0, y: 0, kick: false, pass: false, kh: false, ph: false, kp: 0, pp: 0 },
           kickCd: 0, passCd: 0, ack: 0, pendingAck: 0,
           kickArmed: false, prevKick: false, prevPass: false,
           // contador de apertos do cliente + claim aplicado
           kickPresses: 0, passPresses: 0, kickClaimId: -1, passClaimId: -1,
           kickResolved: 0, passResolved: 0, lastSeq: 0, lastInputAt: 0,
           pendingKickClaim: null, pendingPassClaim: null };
}
// v1.65: velocidade igual ao offline (accel/freio/grip/reversao/mira)
function stepPlayerVelocity(p, inp, dt) {
  const m = Math.hypot(inp.x, inp.y);
  let tx = 0, ty = 0;
  if (m > INPUT_DEADZONE) {
    p.face = Math.atan2(inp.y, inp.x); // igual offline: face so muda com input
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
    this.ball = { x: W / 2, y: H / 2, vx: 0, vy: 0, wind: false };
    this.score = [0, 0];
    this.timeLeft = Number(process.env.MATCH_SECONDS || 180); this.goldenGoal = false; this.ended = false;
    this.onEnd = null;
    this.tick = 0; this.squeezeT = 0;
    this._lastRejectSnap = 0; // v2.27: snapshot corretivo do kick_reject coalescido
    this.dead = false;
    // v2.30 SAIDA DE BOLA online: sorteio inicial, barreira de
    // EXATAMENTE 3s (contagem 3,2,1,VAI nos clientes).
    // v3.17 congelado317 (Lucas): os DOIS congelados durante a
    // contagem (sem mexer/chutar), libera so no VAI (timeout).
    this.koSide = crypto.randomInt(2);
    this.koActive = true;
    this.koUntil = Date.now() + KO_COUNTDOWN_MS;
    this.goalEvents = []; // p/ registro da partida ranqueada
    this.trailSide414 = -1; // v4.14: lado do ultimo chute/passe (autor do rastro)
    // v2.24 SEQUENCIA DE GOL profissional: estado unico
    // CELEBRATING por exatamente 2s — bola parada dentro da
    // rede, relogio pausado, sem chute/deteccao; depois
    // RESETTING (resetPositions) e READY (saida de bola).
    this.goalSeq = null;
    // v2.48 historico oficial de acao: anel pre-alocado (sem
    // alocacao por tick), retencao ACTION_HISTORY_MS, teto MAX.
    this.actionHistory = { buf: Array.from({ length: ACTION_HISTORY_MAX },
      () => ({ side: -1, at: 0, dx: 0, dy: 0, d: 0 })), head: 0, count: 0 };
    this._goalScorer = -1; this._goalBallX = 0; this._goalBallY = 0;
    this.endReason = null;
    // v1.66: acumulador por tempo real — setInterval atrasado nao
    // deixa o servidor em camera lenta vs os clientes
    this._last = Date.now(); this._acc = 0; this._lastSnap = 0;
    this._tickAt = this._last; this._lastSnapTick = -1; this._snapSeq = 0; this.diag = { snaps: 0, dupSnaps: 0, maxStepMs: 0 }; // v2.35/v2.49 seq de snapshot
    this.timer = setInterval(() => {
      const now = Date.now();
      this._acc += Math.min(now - this._last, 250); this._last = now;
      let stepped = false;
      const stepT0 = Date.now();
      while (this._acc >= 1000 / TICK_HZ) {
        this._acc -= 1000 / TICK_HZ;
        try { this.step(1 / TICK_HZ); } catch (e) { console.error('step', e); }
        stepped = true;
        if (this.dead) break;
      }
      if (stepped) {
        // v2.35: instante REAL da fronteira do ultimo tick.
        // Antes broadcastState usava Date.now()-_acc mesmo fora
        // do timer (claim/gol/reset): _acc velho deslocava o st
        // em ate ~16ms e o cliente extrapolava a bola p/ o
        // ponto errado (correcao = microteleporte).
        this._tickAt = now - this._acc;
        const stepMs = Date.now() - stepT0;
        if (stepMs > this.diag.maxStepMs) this.diag.maxStepMs = stepMs;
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
  resetPositions(nextKoSide) {
    // v2.48 reset igual offline: held/armed/input de botao zerados;
    // contadores/ack/seq do protocolo preservados.
    const keep = this.players.map(p => ({ ack: p.ack || 0,
      pendingAck: p.pendingAck || 0, kp: p.kickPresses, pp: p.passPresses,
      kc: p.kickClaimId, pc: p.passClaimId,
      kr: p.kickResolved, pr: p.passResolved, ls: p.lastSeq, li: p.lastInputAt }));
    this.players = [newPlayer(0), newPlayer(1)];
    this.players.forEach((p, i) => { p.ack = keep[i].ack;
      p.pendingAck = keep[i].pendingAck;
      p.kickPresses = keep[i].kp; p.passPresses = keep[i].pp;
      p.kickClaimId = keep[i].kc; p.passClaimId = keep[i].pc;
      p.kickResolved = keep[i].kr; p.passResolved = keep[i].pr;
      p.lastSeq = keep[i].ls; p.lastInputAt = keep[i].li;
      p.input.kp = keep[i].kp; p.input.pp = keep[i].pp; });
    this.ball = { x: W / 2, y: H / 2, vx: 0, vy: 0, wind: false };
    this.trailSide414 = -1; // v4.14 reset limpa o autor do rastro
    this.actionHistory.head = 0; this.actionHistory.count = 0;
    this._goalScorer = -1;
    // v2.30: quem sofreu o gol sai; barreira/contagem de 3s
    if (nextKoSide === 0 || nextKoSide === 1) this.koSide = nextKoSide;
    this.koActive = true;
    this.koUntil = Date.now() + KO_COUNTDOWN_MS;
  }
  // v2.30 BARREIRA DE SAIDA (espelha o clampPlayerBounds offline):
  // adversario nao entra no meio-campo da saida nem no circulo
  // central r=84 ate o 1o toque/chute de quem sai ou 3s. Nao muda
  // nenhuma constante de fisica; so limita posicao do adversario.
  clampKickoff(p, side) {
    if (!this.koActive || side === this.koSide) return;
    if (Date.now() >= this.koUntil) { this.releaseKickoff('timeout'); return; }
    if (this.koSide === 0) {
      if (p.x < W / 2 + PLAYER_R) { p.x = W / 2 + PLAYER_R; if (p.vx < 0) p.vx = 0; }
    } else {
      if (p.x > W / 2 - PLAYER_R) { p.x = W / 2 - PLAYER_R; if (p.vx > 0) p.vx = 0; }
    }
    const dx = p.x - W / 2, dy = p.y - H / 2;
    const d = Math.hypot(dx, dy);
    if (d < 84) {
      let nx, ny;
      if (d < 0.001) { nx = this.koSide === 0 ? 1 : -1; ny = 0; }
      else { nx = dx / d; ny = dy / d; }
      p.x = W / 2 + nx * 84; p.y = H / 2 + ny * 84;
      const vn = p.vx * nx + p.vy * ny;
      if (vn < 0) { p.vx -= vn * nx; p.vy -= vn * ny; }
    }
  }
  // v2.30: restante da contagem (ms) e liberacao garantida.
  // releaseKickoff e o UNICO caminho de queda da barreira:
  // avisa os dois (VAI sincronizado) 1x so.
  koLeftMs(nowMs) {
    return this.koActive ? Math.max(0, this.koUntil - (nowMs || Date.now())) : 0;
  }
  releaseKickoff(why) {
    if (!this.koActive) return false;
    this.koActive = false;
    this.broadcast({ t: 'kickoff_release', koSide: this.koSide, why,
                     tick: this.tick, st: Date.now() });
    return true;
  }
  // v2.48 clampPlayerBounds espelho do cliente/offline: clamp X,
  // postes, barreira de saida, clamp Y (mesma ordem).
  clampPlayerBounds(p, side) {
    if (p.x < CLAMP_X_MIN) { p.x = CLAMP_X_MIN; if (p.vx < 0) p.vx = 0; }
    if (p.x > CLAMP_X_MAX) { p.x = CLAMP_X_MAX; if (p.vx > 0) p.vx = 0; }
    // v3.20 golLateral320 (Lucas): postes E rede solidos p/ o
    // jogador (laterais + fundo, NET_SEGS iguais aos da bola);
    // nao atravessa o gol pelo lado/costas, boca livre. Espelho
    // exato do resolvePlayerPosts do cliente (r=36, desliza sem
    // quicar, 2 passadas p/ canto poste+rede).
    // estado dentro/fora por gol: so muda cruzando o plano da
    // boca entre os postes (espelho do cliente v3.20)
    if (!p.inGoal320) {
      p.inGoal320 = [false, false]; p._gx320 = p.x; p._gy320 = p.y;
      for (let gi = 0; gi < 2; gi++) {
        const mx = gi ? W : 0, bx = mx + (gi ? 1 : -1) * GOAL_DEPTH;
        if ((gi ? p.x >= mx && p.x <= bx : p.x <= mx && p.x >= bx) &&
            p.y > GY0 && p.y < GY1) p.inGoal320[gi] = true;
      }
    }
    for (let gi = 0; gi < 2; gi++) {
      if (p.y > GY0 && p.y < GY1) {
        if (gi ? (p._gx320 < W && p.x >= W) : (p._gx320 > 0 && p.x <= 0))
          p.inGoal320[gi] = true;
        else if (gi ? (p._gx320 >= W && p.x < W) : (p._gx320 <= 0 && p.x > 0))
          p.inGoal320[gi] = false;
      }
    }
    for (let pass320 = 0; pass320 < 2; pass320++) {
      for (const post of POST_POINTS) {
        const gx = post[0], gy = post[1];
        let dx = p.x - gx, dy = p.y - gy;
        const d = Math.hypot(dx, dy), min = POST_MIN_D;
        if (d < min) {
          if (d < 0.001) { dx = gx === 0 ? 1 : -1; dy = 0; } else { dx /= d; dy /= d; }
          p.x = gx + dx * min; p.y = gy + dy * min;
          const vn = p.vx * dx + p.vy * dy;
          if (vn < 0) { p.vx -= vn * dx; p.vy -= vn * dy; }
        }
      }
      for (let gi = 0; gi < 2; gi++) {
        for (const sg of NET_SEGS[gi]) {
          const ex = sg[2] - sg[0], ey = sg[3] - sg[1];
          const L2 = ex * ex + ey * ey || 1;
          let t = ((p.x - sg[0]) * ex + (p.y - sg[1]) * ey) / L2;
          t = clamp(t, 0, 1);
          const cx = sg[0] + ex * t, cy = sg[1] + ey * t;
          let nx = p.x - cx, ny = p.y - cy;
          const d = Math.hypot(nx, ny);
          if (d >= PLAYER_R) continue;
          // normal sempre p/ o lado do estado (dentro/fora)
          const L = Math.sqrt(L2); nx = -ey / L; ny = ex / L;
          const ix = (gi ? W : 0) + (gi ? 1 : -1) * GOAL_DEPTH / 2 - (sg[0] + sg[2]) / 2;
          const iy = H / 2 - (sg[1] + sg[3]) / 2;
          if ((nx * ix + ny * iy < 0) === !!p.inGoal320[gi]) { nx = -nx; ny = -ny; }
          p.x = cx + nx * PLAYER_R; p.y = cy + ny * PLAYER_R;
          const vn = p.vx * nx + p.vy * ny;
          if (vn < 0) { p.vx -= vn * nx; p.vy -= vn * ny; }
        }
      }
    }
    // v3.20 golLateral320: re-clamp X pos-segmentos (corredor
    // atras do gol tem 23u rede->mureta; sem isto o empurrao
    // da rede teleportaria o jogador p/ dentro no tick seguinte)
    if (p.x < CLAMP_X_MIN) p.x = CLAMP_X_MIN;
    if (p.x > CLAMP_X_MAX) p.x = CLAMP_X_MAX;
    p._gx320 = p.x; p._gy320 = p.y;
    this.clampKickoff(p, side);
    if (p.y < CLAMP_Y_MIN) { p.y = CLAMP_Y_MIN; if (p.vy < 0) p.vy = 0; }
    if (p.y > CLAMP_Y_MAX) { p.y = CLAMP_Y_MAX; if (p.vy > 0) p.vy = 0; }
  }
  endMatch(reason) {
    if (this.ended) return;
    this.ended = true;
    this.endReason = reason; // v2.02: resultado ranqueado usa o motivo
    this.broadcast({ t: 'match_end', score: this.score, reason,
                     goldenGoal: this.goldenGoal, tick: this.tick, st: Date.now() });
    this.broadcastState(true);
    const cb = this.onEnd; this.onEnd = null;
    this.destroy();
    if (cb) cb();
  }
  // v2.48 geometria oficial de acao: distancia atual entre
  // centros <= ACTION_R (71), sem swept e sem tolerancia de
  // gameplay. Foto do cliente nunca vira verdade.
  actionGeometry(p) {
    const b = this.ball;
    const dx = b.x - p.x, dy = b.y - p.y, d = Math.hypot(dx, dy);
    return d <= ACTION_R ? { dx, dy, d } : null;
  }
  recordActionHistory(side, geom, nowMs) {
    if (!geom) return;
    const h = this.actionHistory;
    const slot = h.buf[h.head];
    slot.side = side; slot.at = nowMs;
    slot.dx = geom.dx; slot.dy = geom.dy; slot.d = geom.d;
    h.head = (h.head + 1) % ACTION_HISTORY_MAX;
    if (h.count < ACTION_HISTORY_MAX) h.count++;
  }
  findActionHistory(side, nowMs) {
    const h = this.actionHistory;
    for (let i = 1; i <= h.count; i++) {
      const slot = h.buf[(h.head - i + ACTION_HISTORY_MAX) % ACTION_HISTORY_MAX];
      if (nowMs - slot.at > ACTION_HISTORY_MS) break;
      if (slot.side === side && slot.d <= ACTION_R)
        return { dx: slot.dx, dy: slot.dy, d: slot.d };
    }
    return null;
  }
  sendKickReject(side, id, power, reason) {
    const c = this.clients[side], b = this.ball;
    if (c && !c.gone) wsSend(c.socket, { t: 'kick_reject', st: Math.round(this._tickAt || Date.now()), // v2.49 posicao e do ultimo tick
      tick: this.tick, id: id | 0, power, reason: reason || 'invalid',
      trailSide: this.trailSide414, // v4.14 autor oficial (desfaz predicao)
      ball: { x: +b.x.toFixed(1), y: +b.y.toFixed(1),
              vx: +b.vx.toFixed(1), vy: +b.vy.toFixed(1) } });
    const nowR = Date.now();
    // v2.49: dentro do step, state corretivo roubaria o tick do
    // state pos-integracao (dedup); reject ja leva a bola.
    if (!this._inPhysics && nowR - this._lastRejectSnap >= 100) {
      this._lastRejectSnap = nowR;
      this.broadcastState();
    }
  }
  // Impulso unico do online (armado e claim): servidor recalcula
  // direcao/forca a partir das posicoes/velocidades oficiais,
  // formula identica ao tryKick offline (fake > 71*0,82 = 58,22).
  applyActionKick(side, isPass, aimInp, geom, pressId, nowMs, effCap) {
    const p = this.players[side], b = this.ball;
    if (!geom || geom.d > ACTION_R) return false;
    const power = isPass ? 350 : 640;
    const ux = geom.d > 0.001 ? geom.dx / geom.d : Math.cos(p.face);
    const uy = geom.d > 0.001 ? geom.dy / geom.d : Math.sin(p.face);
    const aim = aimInp || p.input;
    const im = Math.hypot(aim.x, aim.y);
    // fake oficial (>58,22) OU fake ja disparado na predicao
    // (effCap 243 validado na foto): servidor nunca entrega eff
    // maior que o oficial nem maior que o do aperto; honrar o
    // fake mais fraco preserva a intencao sem vantagem.
    const fake = !isPass && im > 0.25 &&
      (ux * aim.x + uy * aim.y) / im < -0.35 &&
      (geom.d > ACTION_R * 0.82 || (effCap && effCap < power * 0.5));
    let mx = fake ? ux * 0.35 + aim.x * 0.65 : ux * 0.65 + aim.x * 0.35;
    let my = fake ? uy * 0.35 + aim.y * 0.65 : uy * 0.65 + aim.y * 0.35;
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
    if (Math.hypot(b.vx, b.vy) > WIND_ON) b.wind = true;
    if (isPass) { p.passCd = BTN_COOLDOWN;
      p.passResolved = pressId; p.passClaimId = pressId;
      p.passPresses = Math.max(p.passPresses, pressId);
      if (p.pendingPassClaim && p.pendingPassClaim.id === pressId)
        p.pendingPassClaim = null; }
    else { p.kickCd = BTN_COOLDOWN; p.kickArmed = false;
      p.kickResolved = pressId; p.kickClaimId = pressId;
      p.kickPresses = Math.max(p.kickPresses, pressId);
      if (p.pendingKickClaim && p.pendingKickClaim.id === pressId)
        p.pendingKickClaim = null; }
    this.trailSide414 = side; // v4.14 autor oficial do rastro
    this.broadcastKick(side, Math.round(eff), pressId);
    return eff;
  }
  // Pending = compensacao de transporte: claim de aperto que JA
  // disparou dentro de 71 na predicao, aguardando a geometria
  // oficial confirmar (atual ou historico recente, sempre <=71)
  // dentro de CLAIM_PENDING_MS do relogio do servidor. Nunca
  // afrouxa alem de 71; expirado sem confirmar, kick_reject.
  tryPendingClaims(side, nowMs) {
    const p = this.players[side];
    let fired = 0;
    for (const isPass of [true, false]) {
      const key = isPass ? 'pendingPassClaim' : 'pendingKickClaim';
      const pending = p[key];
      if (!pending) continue;
      if (pending.id <= (isPass ? p.passResolved : p.kickResolved)) {
        p[key] = null; continue; }
      if (nowMs > pending.expiresAt) {
        p[key] = null;
        this.sendKickReject(side, pending.id, isPass ? 350 : 640, 'no_contact');
        continue;
      }
      const geom = this.actionGeometry(p) ||
        this.findActionHistory(side, nowMs);
      if (!geom) continue;
      if ((isPass ? p.passCd : p.kickCd) > 0) continue;
      p[key] = null;
      if (this.applyActionKick(side, isPass, pending.aim, geom,
          pending.id, nowMs, pending.eff)) fired++;
    }
    return fired;
  }
  // CHUTE armado igual offline: so enquanto kh segurado, 1
  // tentativa por tick no ponto offline (apos cooldowns, antes
  // das velocidades/drag/sub-passos). Soltar desarma na hora.
  tryArmedKick(side, nowMs) {
    const p = this.players[side], inp = p.input;
    const heldKick = inp.kh !== undefined ? !!inp.kh : !!inp.kick;
    if (!heldKick) { p.kickArmed = false; return false; }
    if (!p.kickArmed || p.kickPresses <= p.kickResolved ||
        p.kickCd > 0) return false;
    const geom = this.actionGeometry(p);
    if (!geom) return false;
    return !!this.applyActionKick(side, false, inp, geom,
      p.kickPresses, nowMs);
  }
  // v2.48 passo fisico espelho do physicsTick offline:
  // cooldowns -> armado/pending -> velocidades (ou decay 0,82 na
  // comemoracao) -> drag da bola -> 4 sub-passos intercalando
  // jogadores/bola/paredes/corpo a corpo/contato/clamp/4x
  // separacoes. Gol nao interrompe os sub-passos: registra,
  // zera a velocidade da bola no instante da deteccao (igual
  // goal() offline) e pina no fim do tick.
  physicsTick(dt, celebrating, nowMs) {
    this._inPhysics = true;
    for (const p of this.players) {
      if (p.kickCd > 0) p.kickCd -= dt;
      if (p.passCd > 0) p.passCd -= dt;
    }
    // v3.17 congelado317: contagem 3-2-1 = os dois parados no
    // servidor (autoridade); input/chute ignorados e apertos
    // resolvidos p/ nao disparar herdado no VAI. Fisica apos o
    // VAI identica (releaseKickoff no timeout do step).
    if (!celebrating && this.koActive && nowMs < this.koUntil) {
      for (const p of this.players) {
        p.vx = 0; p.vy = 0; p.kickArmed = false;
        p.pendingKickClaim = null; p.pendingPassClaim = null;
        p.kickResolved = p.kickPresses;
        p.passResolved = p.passPresses;
      }
      this.ball.vx = 0; this.ball.vy = 0; this.ball.wind = false;
      this._inPhysics = false;
      return;
    }
    if (!celebrating) {
      for (let side = 0; side < 2; side++)
        this.recordActionHistory(side,
          this.actionGeometry(this.players[side]), nowMs);
      // ordem deterministica: lado 0 depois lado 1; por lado,
      // pending (transporte) depois CHUTE armado. Sem limite de
      // 1 disparo/tick e sem janela de disputa: idempotencia por
      // id/cooldown continua valendo.
      for (let side = 0; side < 2; side++) {
        this.tryPendingClaims(side, nowMs);
        this.tryArmedKick(side, nowMs);
      }
    }
    if (!celebrating) {
      for (const p of this.players) stepPlayerVelocity(p, p.input, dt);
    } else {
      for (const p of this.players) {
        p.vx *= 0.82; p.vy *= 0.82;
        if (Math.hypot(p.vx, p.vy) < 4) { p.vx = 0; p.vy = 0; }
      }
    }
    const b = this.ball;
    const inBox = (b.x < 0 || b.x > W) && b.y > GY0 && b.y < GY1 &&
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
    const bsp = Math.hypot(b.vx, b.vy);
    if (bsp > BALL_MAX) { b.vx *= BALL_MAX / bsp; b.vy *= BALL_MAX / bsp; }
    const wsp = Math.hypot(b.vx, b.vy);
    if (wsp > WIND_ON) b.wind = true;
    else if (wsp < WIND_OFF) b.wind = false;
    const h = dt / 4;
    for (let sub = 0; sub < 4; sub++) {
      for (let pi = 0; pi < 2; pi++) {
        const p = this.players[pi];
        p.x += p.vx * h; p.y += p.vy * h;
        this.clampPlayerBounds(p, pi);
      }
      const prevX = b.x;
      b.x += b.vx * h; b.y += b.vy * h;
      this.ballWalls(prevX, GY0, GY1);
      this.collidePair();
      for (let pi = 0; pi < 2; pi++) this.collideBall(this.players[pi], pi);
      this.clampBallInside(GY0, GY1);
      for (let k = 0; k < 4; k++) {
        this.separatePair();
        for (let pi = 0; pi < 2; pi++)
          this.separateBallShared(this.players[pi], pi);
        this.clampBallInside(GY0, GY1);
      }
    }
    if (celebrating && this.goalSeq) {
      b.x = this.goalSeq.ballX; b.y = this.goalSeq.ballY;
      b.vx = 0; b.vy = 0;
    } else if (this._goalScorer >= 0) {
      b.x = this._goalBallX; b.y = this._goalBallY;
      b.vx = 0; b.vy = 0;
    }
    if (!celebrating) {
      for (let side = 0; side < 2; side++)
        this.recordActionHistory(side,
          this.actionGeometry(this.players[side]), nowMs);
    }
    this._inPhysics = false;
  }
  step(dt) {
    if (this.dead || this.ended) return;
    this.tick++;
    const stepNow = Date.now();
    // v2.24/v2.48 comemoracao: mesmo passo fisico do offline com
    // goalFx (decay 0,82, sub-passos/colisoes/separacoes, bola
    // pinada), relogio pausado, 2s e reset/kickoff.
    if (this.goalSeq) {
      const gs = this.goalSeq;
      gs.t -= dt;
      this.physicsTick(dt, true, stepNow);
      for (const p of this.players) {
        if (p.pendingAck > p.ack) p.ack = p.pendingAck;
        // aperto durante a comemoracao nao herda p/ o kickoff
        p.kickResolved = p.kickPresses; p.passResolved = p.passPresses;
        p.kickArmed = false;
        p.pendingKickClaim = null; p.pendingPassClaim = null;
      }
      if (gs.t <= 0) {
        this.goalSeq = null; // RESETTING -> READY
        if (gs.golden) { this.endMatch('golden_goal'); return; }
        this.resetPositions(gs.koSide);
        this.squeezeT = 0;
        this.broadcast({ t: 'kickoff_reset', koSide: gs.koSide,
                         scorer: gs.scorer, koMs: KO_COUNTDOWN_MS,
                         tick: this.tick, st: Date.now() });
        this.broadcastState();
        this._lastSnap = Date.now();
      }
      return;
    }
    // v2.30: timeout GARANTIDO da barreira no step: aos 3s libera.
    if (this.koActive && stepNow >= this.koUntil)
      this.releaseKickoff('timeout');
    // Relogio autoritativo; pausa durante a contagem de saida.
    if (!this.goldenGoal && !this.koActive) {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) {
        this.timeLeft = 0;
        if (this.score[0] === this.score[1]) {
          this.goldenGoal = true;
          this.broadcast({ t: 'golden_goal', score: this.score, tick: this.tick, st: Date.now() });
        } else { this.endMatch('time'); return; }
      }
    }
    for (let i = 0; i < 2; i++) {
      const p = this.players[i];
      // Input sem validade (>400ms): zera e desarma como um soltar.
      if (p.lastInputAt && stepNow - p.lastInputAt > 400 &&
          (p.input.x || p.input.y || p.input.kick || p.input.pass ||
           p.input.kh || p.input.ph)) {
        p.input = { x: 0, y: 0, kick: false, pass: false, kh: false, ph: false,
                    kp: p.kickPresses, pp: p.passPresses };
        p.kickArmed = false;
      }
      if (p.pendingAck > p.ack) p.ack = p.pendingAck;
      const inp = p.input;
      // cliente antigo (sem contador): borda de subida do CHUTE
      // arma enquanto segurado; PASSE sem contador nao tem latch
      // (so claim, igual ao cliente atual).
      if (inp.kp === undefined && inp.kick && !p.prevKick) {
        p.kickPresses++; p.kickArmed = true;
      }
      if (inp.kp === undefined && !inp.kick) p.kickArmed = false;
      if (inp.pp === undefined && inp.pass && !p.prevPass) p.passPresses++;
      p.prevKick = !!inp.kick; p.prevPass = !!inp.pass;
    }
    this.physicsTick(dt, false, stepNow);
    if (this._goalScorer >= 0) {
      const scorer = this._goalScorer;
      this._goalScorer = -1;
      this.score[scorer]++;
      this.goalEvents.push({ scorer, score: this.score.slice(),
                             tick: this.tick, at: Date.now() });
      const nextKoSide = 1 - scorer; // quem sofreu o gol sai
      let scorerCelebration = 'celeb_confetes';
      let scorerPortal = null; // v3.32 portal332: so quem fez o gol
      try {
        const acc = this.clients[scorer] && this.clients[scorer].accountId;
        const prof = acc && typeof rankedDb !== 'undefined' ? rankedDb.players[acc] : null;
        const eq = prof && prof.equippedCosmetics && prof.equippedCosmetics.celebration;
        if (eq && COSMETIC_CATALOG[eq] && COSMETIC_CATALOG[eq].type === 'celebration')
          scorerCelebration = eq;
        const pq = prof && prof.equippedCosmetics && prof.equippedCosmetics.portal;
        if (pq && COSMETIC_CATALOG[pq] && COSMETIC_CATALOG[pq].type === 'portal')
          scorerPortal = pq;
      } catch (_) {}
      this.ball.vx = 0; this.ball.vy = 0;
      this.goalSeq = { state: 'CELEBRATING', scorer, koSide: nextKoSide,
        celebration: scorerCelebration, portal: scorerPortal,
        golden: this.goldenGoal,
        t: 2.0, ballX: this.ball.x, ballY: this.ball.y };
      for (const p of this.players) {
        p.kickArmed = false;
        p.pendingKickClaim = null; p.pendingPassClaim = null;
      }
      this.broadcast({ t: 'goal', scorer, score: this.score, koSide: nextKoSide,
                       celebration: scorerCelebration, portal: scorerPortal,
                       celebDur: 2.0,
                       ball: { x: +this.ball.x.toFixed(1), y: +this.ball.y.toFixed(1), vx: 0, vy: 0 },
                       goldenGoal: this.goldenGoal, tick: this.tick, st: Date.now() });
      this.broadcastState(true); // gol: goalSeq imediato p/ reconexao
      this._lastSnap = Date.now();
    }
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
      this.clampPlayerBounds(a, 0); this.clampPlayerBounds(c, 1);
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
  broadcastKick(side, power, id) {
    const b = this.ball;
    // v1.74: tick fracionario = fase real do relogio do servidor
    // no instante do evento (a bola do claim ja vem avancada ate
    // "agora"); o cliente extrapola o horizonte a partir dai sem
    // erro de ate 1 tick.
    const phase = Math.min(1.5, (this._acc + (Date.now() - this._last)) / (1000 / TICK_HZ));
    this.broadcast({ t: 'kick', side, power, id: id | 0, trailSide: side, st: Math.round(this._tickAt || Date.now()), // v2.49 idem: extrapolar da fronteira do tick
      tick: +(this.tick + phase).toFixed(3),
      ball: { x: +b.x.toFixed(1), y: +b.y.toFixed(1),
              vx: +b.vx.toFixed(1), vy: +b.vy.toFixed(1) } });
  }
  // v2.48 claim = aviso de aperto que JA disparou dentro de 71
  // na predicao do cliente. Servidor valida id/cooldown/foto
  // (d <= 71,002 so arredondamento) e exige geometria oficial
  // atual d<=71 ou amostra oficial recente d<=71; sem confirmar,
  // pending curto do relogio do servidor e depois kick_reject.
  // age/tr do cliente sao ignorados. Impulso recalculado aqui;
  // posicao/velocidade da foto nunca sao adotadas.
  applyKickClaim(side, msg) {
    const p = this.players[side], b = this.ball;
    const reject = reason =>
      this.sendKickReject(side, msg.id | 0, msg.power, reason);
    if (this.goalSeq) { // sem chute na comemoracao (resolve o id)
      if (msg.power === 350) p.passResolved = Math.max(p.passResolved, msg.id | 0);
      else p.kickResolved = Math.max(p.kickResolved, msg.id | 0);
      return reject('goal'); }
    if (this.koActive && Date.now() < this.koUntil) {
      // v3.17 congelado317: sem chute/passe na contagem
      if (msg.power === 350) p.passResolved = Math.max(p.passResolved, msg.id | 0);
      else p.kickResolved = Math.max(p.kickResolved, msg.id | 0);
      return reject('kickoff'); }
    const isPass = msg.power === 350;
    if (!isPass && msg.power !== 640) return reject('power');
    const id = msg.id | 0;
    const resolved = isPass ? p.passResolved : p.kickResolved;
    // Claim duplicado de aperto ja executado (armado disparou
    // antes do claim chegar) nao e recusa nem duplica o chute.
    if (id > 0 && id === (isPass ? p.passClaimId : p.kickClaimId)) return;
    const pendingExisting = isPass ? p.pendingPassClaim : p.pendingKickClaim;
    if (pendingExisting && pendingExisting.id === id) return; // idempotente
    const registered = isPass ? p.passPresses : p.kickPresses;
    if (id <= resolved || (id > resolved + 5 && id > registered))
      return reject('id');
    if (isPass ? p.passCd > 0 : p.kickCd > 0) return reject('cooldown');
    const bx = Number(msg.bx), by = Number(msg.by);
    const bvx = Number(msg.bvx), bvy = Number(msg.bvy);
    const px = Number(msg.px), py = Number(msg.py);
    if (![bx, by, bvx, bvy, px, py].every(Number.isFinite)) return reject('nan');
    const effIn = Number(msg.eff);
    const fakeEff = Math.round(msg.power * 0.38);
    if (effIn !== msg.power && effIn !== fakeEff) return reject('eff');
    const spd = Math.hypot(bvx, bvy);
    const spdCap = isPass ? 440 : (effIn === fakeEff ? 370 : BALL_MAX);
    if (spd > spdCap || spd < effIn * 0.45) return reject('speed');
    const photoDx = bx - px, photoDy = by - py;
    const photoD = Math.hypot(photoDx, photoDy);
    if (photoD > ACTION_R + CLAIM_PHOTO_TOL) return reject('no_contact');
    if (Math.hypot(bx - b.x, by - b.y) > 130) return reject('ball_far');
    if (Math.hypot(px - p.x, py - p.y) > 130) return reject('player_far');
    let ax = clamp(Number(msg.ax) || 0, -1, 1), ay = clamp(Number(msg.ay) || 0, -1, 1);
    const am = Math.hypot(ax, ay);
    if (am > 1) { ax /= am; ay /= am; }
    // Coerencia da foto com a formula offline (fake sobre 71):
    // prova que a predicao disparou; quem decide a elegibilidade
    // e a geometria oficial abaixo.
    const ux = photoD > 0.001 ? photoDx / photoD : Math.cos(p.face);
    const uy = photoD > 0.001 ? photoDy / photoD : Math.sin(p.face);
    const fake = !isPass && am > 0.25 && photoD > ACTION_R * 0.82 &&
      (ux * ax + uy * ay) / am < -0.35;
    const expectedEff = Math.round(fake ? msg.power * 0.38 : msg.power);
    if (effIn !== expectedEff) return reject('eff');
    {
      let mx = fake ? ux * 0.35 + ax * 0.65 : ux * 0.65 + ax * 0.35;
      let my = fake ? uy * 0.35 + ay * 0.65 : uy * 0.65 + ay * 0.35;
      const mm = Math.hypot(mx, my) || 1; mx /= mm; my /= mm;
      if (spd > 60 && (bvx * mx + bvy * my) / spd < 0.80)
        return reject('direction');
    }
    const nowMs = Date.now();
    const geom = this.actionGeometry(p) ||
      this.findActionHistory(side, nowMs);
    if (!geom) {
      // Sem confirmacao oficial agora: nenhum efeito. Pending
      // curto (relogio do servidor) p/ a geometria oficial
      // confirmar o disparo ja ocorrido na predicao; expirado
      // sem confirmar, kick_reject no_contact sem efeito.
      const pending = { id, aim: { x: ax, y: ay }, eff: effIn,
        receivedAt: nowMs, expiresAt: nowMs + CLAIM_PENDING_MS };
      if (isPass) p.pendingPassClaim = pending;
      else p.pendingKickClaim = pending;
      return;
    }
    if (isPass) p.pendingPassClaim = null; else p.pendingKickClaim = null;
    const eff = this.applyActionKick(side, isPass, { x: ax, y: ay },
      geom, id, nowMs, effIn);
    if (!eff) return reject('no_contact');
    this.broadcastState();
  }
  broadcastState(force) {
    // v2.27: sem nenhum cliente vivo (socket real) nao monta
    // payload a 60Hz p/ ninguem (ex.: os dois em graca). Fakes
    // de teste sem socket seguem recebendo via broadcast().
    let anySocket = false, anyLive = false;
    for (const c of this.clients) {
      if (c && c.socket) { anySocket = true;
        if (!c.gone && !c.socket.destroyed) anyLive = true; }
    }
    if (anySocket && !anyLive) return;
    const b = this.ball;
    const koNow = Date.now(); // v2.02: estado da saida de bola
    const koOn = this.koActive && koNow < this.koUntil;
    if (this.koActive && !koOn) this.releaseKickoff('timeout');
    // v2.49: mesmo tick nao vira segundo snapshot (claim/gol/
    // reset ja mandaram evento proprio; duplicado so fazia o
    // cliente reaplicar replay/correcao e gastar parse/DOM).
    if (!force && this.tick === this._lastSnapTick) { this.diag.dupSnaps++; return; }
    this.diag.snaps++; this._lastSnapTick = this.tick;
    this.broadcast({ t: 'state', tick: this.tick, ss: ++this._snapSeq, st: Math.round(this._tickAt || Date.now()), // v2.35 fronteira real; v2.49 ss sequencia
      timeLeft: +this.timeLeft.toFixed(2), goldenGoal: this.goldenGoal,
      ko: { side: this.koSide, active: koOn,
            leftMs: koOn ? Math.max(0, this.koUntil - koNow) : 0 },
      ball: { x: +b.x.toFixed(1), y: +b.y.toFixed(1), vx: +b.vx.toFixed(1), vy: +b.vy.toFixed(1) },
      trailSide: this.trailSide414, // v4.14 autor do rastro (reconexao)
      players: this.players.map(p => ({ x: +p.x.toFixed(1), y: +p.y.toFixed(1),
                                         vx: +p.vx.toFixed(1), vy: +p.vy.toFixed(1),
                                         // v2.16: input aplicado p/ o cliente prever o rival
                                         // com o modelo de velocidade (curva/freio), nao reta
                                         ix: +(p.input.x||0).toFixed(3), iy: +(p.input.y||0).toFixed(3),
                                         kh: !!p.input.kh, ph: !!p.input.ph,
                                         kp: p.kickPresses, pp: p.passPresses,
                                         ack: p.ack || 0 })),
      goalSeq: this.goalSeq ? { scorer: this.goalSeq.scorer,
        t: +Math.max(0, this.goalSeq.t).toFixed(2),
        celebration: this.goalSeq.celebration,
        portal: this.goalSeq.portal || null, golden: this.goalSeq.golden,
        koSide: this.goalSeq.koSide,
        ball: { x: +this.goalSeq.ballX.toFixed(1), y: +this.goalSeq.ballY.toFixed(1) } } : null,
      score: this.score });
  }
  clampBallInside(gy0, gy1) {
    const b = this.ball;
    for (let side = 0; side < 2; side++) {
      if (side ? b.x <= W : b.x >= 0) continue;
      // v2.27: segmentos pre-montados (gy0/gy1 sao sempre GY0/GY1
      // nos chamadores; fora disso, monta como antes)
      const segs = (gy0 === GY0 && gy1 === GY1) ? NET_SEGS[side]
        : (() => { const dir = side ? 1 : -1, mx = side ? W : 0,
                     bx = mx + dir * GOAL_DEPTH;
            return [[mx, gy0, bx, gy0 + GOAL_BACK_INSET],
                    [mx, gy1, bx, gy1 - GOAL_BACK_INSET],
                    [bx, gy0 + GOAL_BACK_INSET, bx, gy1 - GOAL_BACK_INSET]]; })();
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
    // Gol na MESMA ordem do offline — depois das paredes de
    // fundo, antes de rede/postes. v2.48: registra 1x, zera a
    // velocidade no instante da deteccao (goal() offline) e
    // CONTINUA rede/postes e os sub-passos restantes; a bola e
    // pinada na posicao da deteccao no fim do tick.
    if (!this.goalSeq && this._goalScorer < 0 &&
        b.y > gy0 && b.y < gy1 && (b.x + BALL_R < 0 || b.x - BALL_R > W)) {
      this._goalScorer = b.x < 0 ? 1 : 0;
      this._goalBallX = b.x; this._goalBallY = b.y;
      b.vx = 0; b.vy = 0;
    }
    for (let side = 0; side < 2; side++) {
      if (side ? b.x <= W : b.x >= 0) continue;
      const segs = (gy0 === GY0 && gy1 === GY1) ? NET_SEGS[side] // v2.27 hoisted
        : (() => { const dir = side ? 1 : -1, mx = side ? W : 0,
                     bx = mx + dir * GOAL_DEPTH;
            return [[mx, gy0, bx, gy0 + GOAL_BACK_INSET],
                    [mx, gy1, bx, gy1 - GOAL_BACK_INSET],
                    [bx, gy0 + GOAL_BACK_INSET, bx, gy1 - GOAL_BACK_INSET]]; })();
      for (const sg of segs) this.resolveNetSegment(sg, true);
    }
    for (const post of POST_POINTS) { const px = post[0], py = post[1];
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
    return this._goalScorer;
  }
  separateBallShared(p, side) {
    const b = this.ball;
    let dx = b.x - p.x, dy = b.y - p.y;
    let d = Math.hypot(dx, dy);
    const min = COLLISION_R;
    if (d >= min) return;
    // degenerado igual cliente/offline: direcao pela face, d=1
    if (d < 0.001) { dx = Math.cos(p.face); dy = Math.sin(p.face); d = 1; }
    else { dx /= d; dy /= d; }
    const overlap = min - d;
    const invB = 1 / BALL_MASS, invP = 1 / PLAYER_MASS, tot = invB + invP;
    b.x += dx * overlap * (invB / tot); b.y += dy * overlap * (invB / tot);
    p.x -= dx * overlap * (invP / tot); p.y -= dy * overlap * (invP / tot);
    this.clampPlayerBounds(p, side);
    // v1.98: igual ao cliente — a bola separada nao pode ficar
    // fora da linha/rede (antes so os chamadores clampavam, e
    // nem todos: collideBall chamava sem clamp depois)
    this.clampBallInside(GY0, GY1); // v2.27 hoisted
  }
  wallPinDrag(p) {
    // v1.99 PRENSA NA PAREDE: igual ao cliente — bola encostada
    // na linha e jogador prensando: atrito tangencial arrasta a
    // bola junto ao longo da parede, ate a velocidade tangencial
    // do jogador, nunca alem; reacao leve no corpo.
    const b = this.ball;
    const gy0 = GY0, gy1 = GY1; // v2.27 hoisted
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
  collideBall(p, side) { // contato classico com massa/momentum (offline)
    const b = this.ball;
    let dx = b.x - p.x, dy = b.y - p.y;
    const d = Math.hypot(dx, dy), min = COLLISION_R;
    if (d >= min) return;
    // degenerado igual cliente/offline: direcao pela face
    if (d < 0.001) { dx = Math.cos(p.face); dy = Math.sin(p.face); }
    else { dx /= d; dy /= d; }
    this.separateBallShared(p, side);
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
    // v2.27: frame unico reutilizado p/ os dois destinatarios
    const frame = wsFrame(Buffer.from(JSON.stringify(obj)));
    const droppable = obj.t === 'state'; // v1.75: estado velho nao enfileira
    for (const c of this.clients) if (c && !c.gone) wsSendFrame(c.socket, frame, droppable);
  }
  destroy() { this.dead = true; clearInterval(this.timer); }
}


// ---------- X1 ARENA v2.02: sistema ranqueado + login Google ----------
// Camada competitiva isolada: nao altera fisica/constantes/salas/
// reconexao. Pontos so mudam por resultado ranqueado validado no
// servidor (fim de partida ou abandono confirmado); casual, convite
// e bot nunca alteram. Sem temporada/reset/decay: progresso
// permanente. Patentes: Bronze 0-119, Prata 120-419, Ouro 420-1019,
// Diamante 1020-2019, Mestre 2020+. Vitoria +15, derrota -15
// (piso 0), empate 0, sem teto.
// Persistencia em JSON (load/save isolados p/ migrar p/ banco
// depois). AVISO HONESTO: o filesystem da Guara pode nao persistir
// entre redeploys/reinicios da plataforma — p/ garantia real e
// preciso banco de dados/hospedagem definitiva (fora deste escopo).
// Login Google: identidade pelo `sub` validado no backend (RS256
// via JWKS, iss/aud/exp). GOOGLE_CLIENT_SECRET so existe no
// servidor; nenhum segredo vai p/ o cliente e nunca se pede senha
// do Gmail. Sem GOOGLE_CLIENT_ID o recurso fica desligado de
// verdade (googleEnabled:false / google_not_configured).
const fs = require('fs');
const path = require('path');
const https = require('https');
const RANKED_DATA_FILE = process.env.RANKED_DATA_FILE ||
  path.join(__dirname, 'ranked-data.json');
// Client ID publico do projeto X1 Arena (x1-arena-517620),
// criado pelo Lucas em 2026-12-13; pode ser sobrescrito por
// ambiente. O SECRET nunca vai no codigo: so GOOGLE_CLIENT_SECRET
// no ambiente do servidor (painel da Guara).
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID ||
  '545779507886-big1mbu9rgsa5hqdn95uv060cokcir75.apps.googleusercontent.com';
const GOOGLE_CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET || '';
const GOOGLE_CONFIGURED = !!(GOOGLE_CLIENT_ID && GOOGLE_CLIENT_SECRET);
const GOOGLE_JWKS_URL = process.env.GOOGLE_JWKS_URL ||
  'https://www.googleapis.com/oauth2/v3/certs';
const GOOGLE_TOKEN_URL = process.env.GOOGLE_TOKEN_URL ||
  'https://oauth2.googleapis.com/token'; // env so p/ mock em teste
const SESSION_TTL_MS = 180 * 24 * 3600 * 1000; // token de sessao: 180 dias
const RANKS = [
  { name: 'Bronze', min: 0 }, { name: 'Prata', min: 120 },
  { name: 'Ouro', min: 420 }, { name: 'Diamante', min: 1020 },
  { name: 'Mestre', min: 2020 },
];
function rankIdxFor(points) {
  let idx = 0;
  for (let i = 0; i < RANKS.length; i++) if (points >= RANKS[i].min) idx = i;
  return idx;
}
const rankNameFor = points => RANKS[rankIdxFor(points)].name;
const ACHIEVEMENTS = [
  { id: 'first_win', name: 'Primeira Vitória', desc: 'Vença sua primeira partida ranqueada' },
  { id: 'wins_10', name: '10 Vitórias', desc: 'Vença 10 partidas ranqueadas' },
  { id: 'wins_50', name: '50 Vitórias', desc: 'Vença 50 partidas ranqueadas' },
  { id: 'wins_100', name: '100 Vitórias', desc: 'Vença 100 partidas ranqueadas' },
  { id: 'rank_prata', name: 'Patente Prata', desc: 'Alcance a patente Prata (120 pontos)' },
  { id: 'rank_ouro', name: 'Patente Ouro', desc: 'Alcance a patente Ouro (420 pontos)' },
  { id: 'rank_diamante', name: 'Patente Diamante', desc: 'Alcance a patente Diamante (1.020 pontos)' },
  { id: 'rank_mestre', name: 'Patente Mestre', desc: 'Alcance a patente Mestre (2.020 pontos)' },
  { id: 'streak_3', name: 'Sequência de 3', desc: 'Vença 3 partidas ranqueadas seguidas' },
  { id: 'streak_5', name: 'Sequência de 5', desc: 'Vença 5 partidas ranqueadas seguidas' },
  { id: 'streak_10', name: 'Sequência de 10', desc: 'Vença 10 partidas ranqueadas seguidas' },
  { id: 'peak_500', name: '500 Pontos', desc: 'Alcance 500 pontos ranqueados' },
  { id: 'peak_1000', name: '1.000 Pontos', desc: 'Alcance 1.000 pontos ranqueados' },
  { id: 'peak_2020', name: '2.020 Pontos', desc: 'Alcance 2.020 pontos ranqueados' },
];
function achievementMet(id, p) {
  const s = p.stats;
  switch (id) {
    case 'first_win': return s.w >= 1;
    case 'wins_10': return s.w >= 10;
    case 'wins_50': return s.w >= 50;
    case 'wins_100': return s.w >= 100;
    case 'rank_prata': return p.points >= 120;
    case 'rank_ouro': return p.points >= 420;
    case 'rank_diamante': return p.points >= 1020;
    case 'rank_mestre': return p.points >= 2020;
    case 'streak_3': return s.bestStreak >= 3;
    case 'streak_5': return s.bestStreak >= 5;
    case 'streak_10': return s.bestStreak >= 10;
    case 'peak_500': return s.peakPoints >= 500;
    case 'peak_1000': return s.peakPoints >= 1000;
    case 'peak_2020': return s.peakPoints >= 2020;
    default: return false;
  }
}
// ---------- v2.04: carteira, skins, missoes, diaria ----------
// Economia separada do ranking: moedas/diamantes NAO compram
// pontos/patente. Skins sao cosmeticas (cliente desenha as 5).
const MIN_CLIENT_VERSION = 212; // v2.12 loja reconstruida
const QUEUE_TIMEOUT_MS = Number(process.env.RANK_QUEUE_TIMEOUT_MS ||
  5 * 60 * 1000); // env so p/ teste/ajuste operacional
// Ordem de Lucas (2026-12-16): sempre que entrar, saldo minimo
// de 5.000 DIAMANTES (ouro sem piso). Conta nova ja nasce com
// 5.000; existente abaixo e completada a cada entrada (auth),
// sem reduzir quem tiver mais. Compras debitam na sessao; ao
// entrar de novo o piso reaplica. Idempotente, nunca alem.
const WALLET_FLOOR = 5000; // piso de DIAMANTES (ordem Lucas 2026-12-16)
const START_COINS = 0, START_DIAMONDS = WALLET_FLOOR;
function applyWalletFloor(player) { // toda entrada: diamantes no minimo 5.000
  let changed = false;
  if (!Number.isFinite(player.coins) || player.coins < 0) { player.coins = 0; changed = true; }
  if (!Number.isFinite(player.diamonds) || player.diamonds < WALLET_FLOOR) {
    player.diamonds = WALLET_FLOOR; changed = true;
  }
  return changed;
}
// v2.06: 30 skins so diamantes + 10 so ouro + Mestre fora de
// venda. Ids legados preservados (neon/ouro/fogo/branco/
// listras): quem ja tinha continua tendo, sem tirar nada.
const SKIN_CATALOG = {
  // v4.04 skinPadraoBranca404 (Lucas): skin padrao BRANCA lisa,
  // sem nada, de quem cria conta. Nao e item de loja/inventario:
  // free/defaultOnly (compra recusada, equipar liberado).
  skin_padrao_branca: { free: true, defaultOnly: true }, // legado v4.04
  // v4.06 skinsPadraoListras406 (Lucas): padrao listrada
  // horizontal branco+cor; conta nova nasce com uma delas.
  // Fora da loja/inventario (defaultOnly, compra recusada).
  skin_padrao_azul: { free: true, defaultOnly: true },
  skin_padrao_preta: { free: true, defaultOnly: true },
  skin_padrao_vermelha: { free: true, defaultOnly: true },
  // v3.08 skins de times + Mestre; v4.04 Botafogo vira COMUM
  // compravel (quem ja tinha mantem a posse).
  time_botafogo: { coins: 600 }, // Botafogo COMUM (v4.21)
  time_fluminense: { coins: 600 }, // Fluminense COMUM (v4.21)
  time_palmeiras: { coins: 1500 }, // Palmeiras RARA (v4.21)
  time_corinthians: { coins: 1500 }, // Corinthians RARA (v4.21)
  time_flamengo: { diamonds: 180 }, // Flamengo EPICA
  time_gremio: { diamonds: 180 }, // Gremio EPICA
  time_liverpool: { diamonds: 450 }, // Liverpool LENDARIA
  time_bayern: { diamonds: 450 }, // Bayern LENDARIA
  time_real_madrid: { diamonds: 950 }, // Real Madrid MITICA
  time_barcelona: { diamonds: 950 }, // Barcelona MITICA
  mestre: { master: true }, // exclusiva 2020 pts
};
// master2020 (Lucas): trial encerrado. Skin Mestre so
// coleta/equipa/usa com 2020+ pts atuais; posse antiga nao
// libera uso abaixo de Mestre.
const MASTER_SKIN_TRIAL378 = false;
function canEquipSkin378(player, skin) {
  if (skin === 'mestre')
    return !!player && (player.points || 0) >= 2020 &&
      Array.isArray(player.skinsOwned) &&
      player.skinsOwned.includes('mestre');
  return !!(SKIN_CATALOG[skin] && SKIN_CATALOG[skin].defaultOnly) ||
    player.skinsOwned.includes(skin);
}
// master2020 (Lucas): trial encerrado. Emoji Mestre so
// coleta/equipa/usa com 2020+ pts atuais.
const MASTER_EMOJI_TRIAL386 = false;
function canUseMasterEmoji386(player) {
  return MASTER_EMOJI_TRIAL386 ||
    (!!player && (player.points || 0) >= 2020);
}

const LEGACY_SKIN_PRICES = {
  // v3.08 skins antigas removidas (reembolso na migracao)
  campo_verde: { coins: 200 }, areia_dourada: { coins: 250 },
  noite_roxa: { coins: 300 }, vermelho_rua: { coins: 350 },
  gelo_claro: { coins: 500 }, neon_lima: { coins: 600 },
  laranja_turbo: { coins: 700 }, rosa_choque: { coins: 800 },
  grafite_ouro: { coins: 900 }, tempestade: { diamonds: 35 },
  vulcao: { diamonds: 40 }, oceano_profundo: { diamonds: 45 },
  floresta_neon: { diamonds: 50 }, ametista: { diamonds: 55 },
  dragao_carmesim: { diamonds: 85 }, fenix_solar: { diamonds: 90 },
  titan_glacial: { diamonds: 95 }, imperador: { diamonds: 100 },
  celestial_ouro: { diamonds: 110 }, eclipse_eterno: { diamonds: 130 },
  buraco_cosmico: { diamonds: 140 }, deus_raio: { diamonds: 150 },
  rei_sombras: { diamonds: 160 }, supernova: { diamonds: 175 },
  fogo: { diamonds: 120 },
  fenix: { diamonds: 110 },
  buraco: { diamonds: 130 },
  tita: { diamonds: 100 },
  deus: { diamonds: 105 },
  celestial: { diamonds: 115 },
  veneno: { diamonds: 95 },
  galaxia: { diamonds: 55 },
  lava: { diamonds: 50 },
  cristal: { diamonds: 90 },
  ouro: { diamonds: 85 },
  platina: { diamonds: 60 },
  neon: { diamonds: 25 },
  neonrosa: { diamonds: 30 },
  neonverde: { diamonds: 30 },
  samurai: { diamonds: 45 },
  pirata: { diamonds: 40 },
  robo: { diamonds: 48 },
  caveira: { diamonds: 95 },
  lobo: { diamonds: 42 },
  tigre: { diamonds: 46 },
  aguia: { diamonds: 44 },
  tubarao: { diamonds: 52 },
  farao: { diamonds: 100 },
  viking: { diamonds: 47 },
  ninja: { diamonds: 43 },
  mago: { diamonds: 54 },
  cavaleiro: { diamonds: 98 },
  sol: { diamonds: 38 },
  eclipse: { diamonds: 150 },
  classicoazul: { coins: 200 },
  classicovm: { coins: 200 },
  listras: { coins: 600 },
  branco: { coins: 300 },
  brasil: { coins: 800 },
  argentina: { coins: 750 },
  preto: { coins: 350 },
  verde: { coins: 300 },
  laranja: { coins: 900 },
  roxo: { coins: 450 },
  temporada_solsticio: { diamonds: 120 }
};

// v2.12: catalogo de skins refeito (25 novas + Mestre). Quem
// tinha skin antiga comprada recebe reembolso 1x: preco pago
// registrado na auditoria quando existe; senao preco de tabela
// antigo. Conquista/Mestre/iniciais sem custo nao reembolsam
// (Mestre e preservada). Idempotente: as antigas saem da posse
// na migracao, entao rodar de novo nao reembolsa outra vez.
// v4.06 skinsPadraoListras406: variantes padrao da conta
const DEFAULT_SKINS406 = ['skin_padrao_azul',
  'skin_padrao_preta', 'skin_padrao_vermelha'];
const isDefaultSkin406 = id =>
  DEFAULT_SKINS406.includes(id) || id === 'skin_padrao_branca';
function randomDefaultSkin406(exclude) {
  const pool = DEFAULT_SKINS406.filter(id => id !== exclude);
  return pool[crypto.randomInt(pool.length)];
}
// Garante a variante padrao da conta (sorteia 1x e guarda em
// player.defaultSkin); branca lisa v4.04/invalida migra pra
// ela. Quem tem skin de verdade equipada nao muda.
function ensureDefaultSkin406(player) {
  if (!DEFAULT_SKINS406.includes(player.defaultSkin))
    player.defaultSkin =
      DEFAULT_SKINS406.includes(player.equippedSkin)
        ? player.equippedSkin : randomDefaultSkin406();
  if (!Array.isArray(player.skinsOwned)) player.skinsOwned = [];
  player.skinsOwned = player.skinsOwned.filter(id =>
    !isDefaultSkin406(id) || id === player.defaultSkin);
  if (!player.skinsOwned.includes(player.defaultSkin))
    player.skinsOwned.unshift(player.defaultSkin);
  if (isDefaultSkin406(player.equippedSkin) ||
      !canEquipSkin378(player, player.equippedSkin))
    player.equippedSkin = player.defaultSkin;
  return player.defaultSkin;
}
// Cores da partida: dois sem skin (so padrao) NUNCA da mesma
// cor. Ja diferentes = mantem; iguais/legado = sorteia par
// distinto. Com skin de verdade de um lado, nada muda.
function matchSkins406(skinA, skinB) {
  const a = isDefaultSkin406(skinA) || !skinA;
  const b = isDefaultSkin406(skinB) || !skinB;
  if (!a || !b) return [skinA || null, skinB || null];
  if (DEFAULT_SKINS406.includes(skinA) &&
      DEFAULT_SKINS406.includes(skinB) && skinA !== skinB)
    return [skinA, skinB];
  const pool = DEFAULT_SKINS406.slice();
  for (let i = pool.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return [pool[0], pool[1]];
}
const STARTER_SKIN = 'skin_padrao_azul'; // v4.06 fallback
function migrateLegacySkins(player, auditIn) {
  if (!Array.isArray(player.skinsOwned)) player.skinsOwned = [];
  const audit = Array.isArray(auditIn) ? auditIn : [];
  let refundCoins = 0, refundDiamonds = 0; const removed = [];
  const kept = [];
  for (const id of player.skinsOwned) {
    if (SKIN_CATALOG[id]) { if (!kept.includes(id)) kept.push(id); continue; }
    removed.push(id);
    if (id === 'neon' || id === 'classicoazul' ||
        id === 'arena_azul') continue; // iniciais sem custo // iniciais sem custo
    const paid = audit.filter(a => a && a.type === 'purchase' &&
      a.playerId === player.id && a.skin === id)
      .sort((a, b) => (b.at || 0) - (a.at || 0))[0];
    if (paid && paid.pricePaid > 0 &&
        (paid.currency === 'coins' || paid.currency === 'diamonds')) {
      if (paid.currency === 'coins') refundCoins += paid.pricePaid;
      else refundDiamonds += paid.pricePaid;
    } else if (LEGACY_SKIN_PRICES[id]) {
      const c = LEGACY_SKIN_PRICES[id];
      if (c.coins) refundCoins += c.coins;
      else if (c.diamonds) refundDiamonds += c.diamonds;
    }
  }
  player.skinsOwned = kept;
  ensureDefaultSkin406(player); // v4.06 variante da conta
  if ((player.points || 0) >= 2020 &&
      !player.skinsOwned.includes('mestre'))
    player.skinsOwned.push('mestre');
  if (!canEquipSkin378(player, player.equippedSkin))
    player.equippedSkin = player.defaultSkin;
  if (removed.length) {
    player.coins = (player.coins || 0) + refundCoins;
    player.diamonds = (player.diamonds || 0) + refundDiamonds;
    player.skinMigration212 = { at: Date.now(), removed,
      refundCoins, refundDiamonds };
    try { if (rankedDb && Array.isArray(rankedDb.shopAudit))
      rankedDb.shopAudit.push({ type: 'skin_migration_212',
        playerId: player.id, removed, refundCoins,
        refundDiamonds, at: Date.now() }); } catch (e) {}
  }
  return { removed, refundCoins, refundDiamonds };
}
// ---------- v2.12: loja reconstruida (cosmeticos genericos) ----------
// Bolas/rastros/emojis/comemoracoes/portais: compra e equipar
// autoritativos no servidor, mesma carteira. Item conhecido e
// direto (sem bau aleatorio). Diamantes com dinheiro real NAO
// existem: a categoria no cliente e vitrine bloqueada (EM BREVE),
// sem handler de compra aqui.
const COSMETIC_TYPES = ['ball', 'trail', 'emoji', 'celebration', 'portal', 'banner'];
const COSMETIC_CATALOG = {
  ball_arena: { type: 'ball', coins: 200 }, // COMUM v4.22
  // v3.81 (Lucas): Bola Classica NAO e skin nem item de loja/
  // inventario - e a bola padrao preta/branca de quem nao tem
  // skin de bola. free/defaultOnly: sem preco (compra recusada),
  // normalize concede/mantem equipada, conta nova nasce com ela.
  ball_classica: { type: 'ball', free: true, defaultOnly: true },
  ball_tecnologica: { type: 'ball', coins: 600 }, // RARA v4.22
  ball_flamejante: { type: 'ball', coins: 200 }, // COMUM v4.22
  ball_eletrica: { type: 'ball', diamonds: 120 },
  ball_espacial: { type: 'ball', diamonds: 120 },
  ball_dourada: { type: 'ball', diamonds: 300 },
  ball_lendaria: { type: 'ball', diamonds: 300 },
  ball_futurista: { type: 'ball', coins: 600 }, // RARA v4.22
  ball_cosmica: { type: 'ball', diamonds: 650 },
  ball_edicao: { type: 'ball', diamonds: 650 },
  ball_mestre: { type: 'ball', master: true }, // v3.33 Mestre 2020+
  trail_fumaca: { type: 'trail', coins: 200 }, // COMUM v4.25
  trail_fogo: { type: 'trail', diamonds: 100 },
  trail_eletrica: { type: 'trail', diamonds: 100 },
  trail_estrelas: { type: 'trail', coins: 650 }, // RARA v4.25
  trail_particulas: { type: 'trail', coins: 650 }, // RARA v4.25
  trail_verde: { type: 'trail', coins: 200 }, // COMUM v4.25
  trail_roxa: { type: 'trail', coins: 650 }, // RARA v4.25
  trail_dourada: { type: 'trail', diamonds: 250 },
  trail_cosmica: { type: 'trail', diamonds: 550 },
  trail_diamantes: { type: 'trail', diamonds: 550 },
  trail_mestre: { type: 'trail', master: true }, // v3.33
  emoji_feliz: { type: 'emoji', coins: 300 },
  emoji_raivoso: { type: 'emoji', coins: 300 },
  emoji_surpreso: { type: 'emoji', coins: 300 },
  emoji_rindo: { type: 'emoji', diamonds: 150 }, // v4.23 MITICA (Lucas)
  emoji_troll: { type: 'emoji', diamonds: 150 }, // v4.23 EPICA
  emoji_chorando: { type: 'emoji', diamonds: 150 }, // v4.23 RARA
  emoji_confuso: { type: 'emoji', diamonds: 150 }, // v4.23 RARA
  emoji_impressionado: { type: 'emoji', diamonds: 150 }, // v4.23 EPICA
  emoji_vitorioso: { type: 'emoji', coins: 300 }, // v3.28 COMUM
  emoji_especial: { type: 'emoji', coins: 300 }, // v3.28 COMUM
  emoji_mestre: { type: 'emoji', master: true }, // v3.27 exclusivo Mestre 2020+
  celeb_confetes: { type: 'celebration', coins: 200 }, // COMUM v4.24
  celeb_fogos: { type: 'celebration', diamonds: 150 },
  celeb_explosao: { type: 'celebration', diamonds: 150 },
  celeb_estrelas: { type: 'celebration', coins: 600 }, // RARA v4.24
  celeb_neon: { type: 'celebration', coins: 600 }, // RARA v4.24
  celeb_dourada: { type: 'celebration', diamonds: 350 },
  celeb_cosmica: { type: 'celebration', diamonds: 750 },
  celeb_lendaria: { type: 'celebration', diamonds: 750 },
  celeb_mestre: { type: 'celebration', master: true }, // v3.33
  portal_azul: { type: 'portal', coins: 150 }, // COMUM v4.25
  portal_roxo: { type: 'portal', coins: 300 }, // RARA v4.25
  portal_cosmico: { type: 'portal', diamonds: 600 }, // MITICA v4.25
  portal_fogo: { type: 'portal', diamonds: 150 }, // EPICA v4.25
  portal_eletrico: { type: 'portal', diamonds: 150 }, // EPICA v4.25
  portal_dourado: { type: 'portal', diamonds: 350 }, // LENDARIA v4.25
  portal_mestre: { type: 'portal', master: true }, // v3.33
  // v3.05 banners equipaveis (2 por raridade): fundo do nome no
  // lobby, perfil, perfil publico e linha do ranking global.
  banner_botafogo: { type: 'banner', free: true }, // Botafogo COMUM
  banner_fluminense: { type: 'banner', coins: 700 }, // Fluminense COMUM
  banner_palmeiras: { type: 'banner', coins: 1800 }, // Palmeiras RARA
  banner_corinthians: { type: 'banner', coins: 1800 }, // Corinthians RARA
  banner_flamengo: { type: 'banner', diamonds: 120 }, // Flamengo ÉPICA
  banner_gremio: { type: 'banner', diamonds: 120 }, // Grêmio ÉPICA
  banner_liverpool: { type: 'banner', diamonds: 220 }, // Liverpool LENDÁRIA
  banner_bayern: { type: 'banner', diamonds: 220 }, // Bayern LENDÁRIA
  banner_real_madrid: { type: 'banner', diamonds: 500 }, // Real Madrid MÍTICA
  banner_barcelona: { type: 'banner', diamonds: 500 }, // Barcelona MÍTICA
  banner_mestre: { type: 'banner', master: true }, // v3.08 exclusivo Mestre 2020+
};
const COSMETIC_DEFAULTS = { ball: 'ball_classica', trail: null, // v3.81 padrao
  emoji: null, celebration: null, portal: null, // v4.24 Confetes 200
  banner: 'banner_botafogo' };
function cosmeticPrice(item) {
  const c = COSMETIC_CATALOG[item];
  if (!c || c.free || c.master) return null; // v3.08 Mestre nao comprável
  const currency = c.diamonds ? 'diamonds' : 'coins';
  return { currency, price: c[currency] };
}
function validFavoriteKey(key) {
  if (typeof key !== 'string' || key.length > 64) return false;
  if (key.startsWith('skin:')) return !!SKIN_CATALOG[key.slice(5)];
  return !!COSMETIC_CATALOG[key];
}
const LEGACY_BANNER_306 = { banner_arena: 'banner_botafogo',
  banner_azul: 'banner_fluminense', banner_gramado: 'banner_palmeiras',
  banner_neon: 'banner_corinthians', banner_fogo: 'banner_flamengo',
  banner_eletrico: 'banner_gremio', banner_ouro: 'banner_liverpool',
  banner_campeao: 'banner_bayern', banner_cosmico: 'banner_real_madrid',
  banner_supremo: 'banner_barcelona' };
function normalizeCosmetics(p) {
  if (Array.isArray(p.cosmeticsOwned))
    p.cosmeticsOwned = p.cosmeticsOwned.map(id => LEGACY_BANNER_306[id] || id);
  if (p.equippedCosmetics && LEGACY_BANNER_306[p.equippedCosmetics.banner])
    p.equippedCosmetics.banner = LEGACY_BANNER_306[p.equippedCosmetics.banner];
  if (Array.isArray(p.favorites))
    p.favorites = p.favorites.map(id => LEGACY_BANNER_306[id] || id);
  const owned = Array.isArray(p.cosmeticsOwned)
    ? [...new Set(p.cosmeticsOwned.filter(id => COSMETIC_CATALOG[id]))]
    : [];
  for (const [id, c] of Object.entries(COSMETIC_CATALOG))
    if (c.free && !owned.includes(id)) owned.push(id);
  // v3.08/v3.27/v3.33 exclusivos Mestre: so 2020+ pts
  const MASTER_COSMETICS333 = ['banner_mestre', 'emoji_mestre',
    'ball_mestre', 'trail_mestre', 'celeb_mestre', 'portal_mestre'];
  if ((p.points || 0) >= 2020) {
    for (const id of MASTER_COSMETICS333)
      if (!owned.includes(id)) owned.push(id);
  } else if (p.equippedCosmetics) {
    // caiu de Mestre: desequipa exclusivos (normalize abaixo
    // tambem barra, pois owned nao concede sem 2020+)
    for (const type of COSMETIC_TYPES) {
      const id = p.equippedCosmetics[type];
      if (id && COSMETIC_CATALOG[id] && COSMETIC_CATALOG[id].master &&
          !(MASTER_EMOJI_TRIAL386 && id === 'emoji_mestre'))
        p.equippedCosmetics[type] = COSMETIC_DEFAULTS[type];
    }
  }
  p.cosmeticsOwned = owned;
  const eq = (p.equippedCosmetics &&
    typeof p.equippedCosmetics === 'object')
    ? p.equippedCosmetics : {};
  p.equippedCosmetics = {};
  for (const type of COSMETIC_TYPES) {
    const id = eq[type] === undefined ? COSMETIC_DEFAULTS[type] : eq[type];
    p.equippedCosmetics[type] =
      (id && COSMETIC_CATALOG[id] &&
       COSMETIC_CATALOG[id].type === type &&
       (owned.includes(id) ||
        (MASTER_EMOJI_TRIAL386 && id === 'emoji_mestre')))
        ? id : COSMETIC_DEFAULTS[type];
  }
  p.favorites = Array.isArray(p.favorites)
    ? [...new Set(p.favorites.filter(validFavoriteKey))].slice(0, 200)
    : [];
}
// ---------- v2.11: loja (oferta/cashback/presente/conjuntos) ----------
const SEASONAL_SKIN = 'temporada_solsticio';
// Prazo oficial da limitada; env so p/ teste/ajuste operacional
// (padrao e sempre a data do contrato).
const SEASONAL_ENDS_AT = process.env.SHOP_SEASONAL_ENDS_AT ||
  '2027-01-31T23:59:59-03:00';
const SEASONAL_ENDS_MS = Date.parse(SEASONAL_ENDS_AT);
const OFFER_DISCOUNT_PCT = 30;
// Metas das skins de conquista (stats reais da conta:
// w/gf/points/bestStreak/partidas=w+d+l). Progresso exibido
// e limitado a meta em profile.shop.achievementSkins.
const ACHIEVEMENT_SKINS = []; // v2.12: skins de conquista removidas
// Conjuntos cosmeticos: possuir TODAS as skins do conjunto
// desbloqueia o titulo (so exibicao, sem vantagem).
const SKIN_SETS = []; // v2.12: conjuntos antigos removidos
// Concessao automatica e idempotente das skins de conquista
// (permanente: nunca remove, mesmo se os pontos cairem).
// Chamada na normalizacao (boot/auth), no profileOf e apos
// partida processada; como deriva de stats/pontos persistidos,
// re-concede sozinha apos restart mesmo sem save intermediario.
function grantAchievementSkins(player) {
  const granted = [];
  for (const def of ACHIEVEMENT_SKINS) {
    if (!player.skinsOwned.includes(def.skin) &&
        def.progress(player) >= def.target) {
      player.skinsOwned.push(def.skin);
      granted.push(def.skin);
    }
  }
  return granted;
}
// Oferta do dia: rotacao deterministica pela data civil
// America/Sao_Paulo (dayKey) entre as skins compraveis de
// diamantes/coins, excluindo mestre/conquista/limitada e as
// iniciais neon/classicoazul (toda conta ja as possui, oferta
// delas seria incomprável). Ordem = ordem do catalogo
// (estavel entre restarts).
const OFFER_SKINS = Object.keys(SKIN_CATALOG).filter(id => {
  const c = SKIN_CATALOG[id];
  return (c.coins || c.diamonds) && !c.master &&
    !c.achievement && !c.seasonal &&
    id !== STARTER_SKIN;
});
function dailyOffer(at) {
  const day = dayKey(at); // YYYY-MM-DD em SP
  const dayNum = Math.floor(Date.parse(day + 'T12:00:00Z') / 86400000);
  const skin = OFFER_SKINS[((dayNum % OFFER_SKINS.length) +
    OFFER_SKINS.length) % OFFER_SKINS.length];
  const cost = SKIN_CATALOG[skin];
  const currency = cost.diamonds ? 'diamonds' : 'coins';
  const basePrice = cost[currency];
  return { skin, currency, basePrice,
    // -30% arredondado p/ baixo, minimo 1
    price: basePrice, // v3.68 sem desconto furando a tabela
    discountPct: 0,
    endsAt: day + 'T23:59:59-03:00' }; // fim do dia SP (UTC-3)
}
// Preco efetivo de compra hoje: oferta cobra com desconto,
// demais preco base (precos base do catalogo preservados).
function priceForSkin(skin, at) {
  const cost = SKIN_CATALOG[skin];
  if (!cost || cost.master || cost.achievement || cost.free) return null;
  const currency = cost.diamonds ? 'diamonds' : 'coins';
  const basePrice = cost[currency];
  const offer = dailyOffer(at);
  const isOffer = offer.skin === skin;
  return { currency, basePrice, isOffer,
    price: isOffer ? offer.price : basePrice,
    discountPct: 0 };
}
const seasonalAvailable = at =>
  (at == null ? Date.now() : at) <= SEASONAL_ENDS_MS;
// Cashback da 1a compra do dia (sempre em coins/ouro):
// pagou coins -> 20% em coins (piso); pagou diamantes ->
// 5 coins por diamante pago (equivalente simples adotado:
// ex. 25 diamantes -> 125 coins). Uma vez/dia SP, registrado
// em rankedDb.shopAudit; presente NAO gera nem consome.
function cashbackCoinsFor(currency, pricePaid) { return 0; } // v3.68 sem cashback
function shopView(player, at) {
  const t = at == null ? Date.now() : at;
  const sets = SKIN_SETS.map(set => {
    const owned = set.skins.filter(s =>
      player.skinsOwned.includes(s)).length;
    return { id: set.id, name: set.name, title: set.title,
      owned, total: set.skins.length,
      complete: owned === set.skins.length,
      skins: set.skins.slice() };
  });
  return {
    offer: dailyOffer(t),
    seasonal: { skin: SEASONAL_SKIN, endsAt: SEASONAL_ENDS_AT,
      available: false, // v2.12 limitada removida
      currency: 'diamonds',
      price: (SKIN_CATALOG[SEASONAL_SKIN] || {}).diamonds || 0,
      owned: player.skinsOwned.includes(SEASONAL_SKIN) },
    firstPurchaseBonusAvailable:
      (player.shopState || {}).lastFirstPurchaseDay !== dayKey(t),
    titles: sets.filter(s => s.complete).map(s => s.title),
    sets,
    cosmeticsOwned: (player.cosmeticsOwned || []).slice(),
    equippedCosmetics: Object.assign({}, player.equippedCosmetics),
    favorites: (player.favorites || []).slice(),
    achievementSkins: ACHIEVEMENT_SKINS.map(def => ({
      skin: def.skin,
      owned: player.skinsOwned.includes(def.skin),
      progress: Math.min(def.progress(player), def.target),
      target: def.target, label: def.label })),
  };
}
// missoesDia403 (Lucas): 6 missoes ranqueadas/dia, total
// 200 de ouro/dia; mais ouro nas mais dificeis (ganhe20=70,
// jogue20=50, demais 20). Reset 00:00 America/Sao_Paulo
// (dayKey/ensureMissionDay abaixo).
const MISSION_DEFS = [
  { id: 'play10', key: 'play', target: 10, reward: { coins: 20, diamonds: 0 },
    desc: 'Jogue 10 partidas ranqueadas' },
  { id: 'win10', key: 'win', target: 10, reward: { coins: 20, diamonds: 0 },
    desc: 'Vença 10 partidas ranqueadas' },
  { id: 'goals10', key: 'goals', target: 10, reward: { coins: 20, diamonds: 0 },
    desc: 'Marque 10 gols em partidas ranqueadas' },
  { id: 'play20', key: 'play', target: 20, reward: { coins: 50, diamonds: 0 },
    desc: 'Jogue 20 partidas ranqueadas' },
  { id: 'win20', key: 'win', target: 20, reward: { coins: 70, diamonds: 0 },
    desc: 'Vença 20 partidas ranqueadas' },
  { id: 'goals20', key: 'goals', target: 20, reward: { coins: 20, diamonds: 0 },
    desc: 'Marque 20 gols em partidas ranqueadas' },
];
const MISSION_TOTAL_COINS403 =
  MISSION_DEFS.reduce((a, d) => a + d.reward.coins, 0); // 200
// Dia civil America/Sao_Paulo (missoes/diaria resetam a meia-
// noite de SP). Intl com fuso; sem ICU de fuso, UTC-3 fixo
// (Brasil sem horario de verao desde 2019: equivalente).
let spDayFmt = null;
try {
  spDayFmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo', year: 'numeric',
    month: '2-digit', day: '2-digit' });
  spDayFmt.format(0); // valida o fuso ja no boot
} catch (e) { spDayFmt = null; }
function dayKey(at) {
  const t = at == null ? Date.now() : at;
  if (spDayFmt) return spDayFmt.format(t); // YYYY-MM-DD
  return new Date(t - 3 * 3600 * 1000).toISOString().slice(0, 10);
}
function prevDayKey(key) {
  const d = new Date(key + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}
function freshMissions(day) {
  return { day, play: 0, win: 0, goals: 0, claimed: [] };
}
// Garante missoes do dia corrente (reset quando o dia muda).
function ensureMissionDay(player, at) {
  const today = dayKey(at);
  if (!player.missions || player.missions.day !== today)
    player.missions = freshMissions(today);
  return player.missions;
}
// anuncios420 (Lucas): AdMob rewarded +10 ouros/anuncio,
// limite 10/dia (America/Sao_Paulo, dayKey), idempotente por
// reqId e cooldown de 10s entre creditos. O cliente so pede
// depois do callback 'rewarded' do SDK; quem credita e o
// servidor. (SSV do AdMob fica como endurecimento futuro.)
const ADS_REWARD_COINS420 = 10;
const ADS_DAILY_LIMIT420 = 10;
const ADS_COOLDOWN_MS420 = 10000;
function ensureAdsDay420(player, at) {
  const today = dayKey(at);
  if (!player.adsReward420 || typeof player.adsReward420 !== 'object' ||
      player.adsReward420.day !== today)
    player.adsReward420 = { day: today, count: 0, lastAt: 0, reqs: {} };
  if (!player.adsReward420.reqs ||
      typeof player.adsReward420.reqs !== 'object')
    player.adsReward420.reqs = {};
  return player.adsReward420;
}
function adsRewardView420(player) {
  const a = ensureAdsDay420(player);
  return { day: a.day, count: a.count, limit: ADS_DAILY_LIMIT420,
    rewardCoins: ADS_REWARD_COINS420,
    remaining: Math.max(0, ADS_DAILY_LIMIT420 - a.count) };
}
// Retorna {status:'claimed'|'already'|'limit'|'cooldown', coins}
function claimAdsReward420(player, reqId, at) {
  const now = at == null ? Date.now() : at;
  const a = ensureAdsDay420(player, now);
  const rid = String(reqId || '').slice(0, 64);
  if (rid && a.reqs[rid]) return { status: 'already', coins: 0 };
  if (a.count >= ADS_DAILY_LIMIT420)
    return { status: 'limit', coins: 0 };
  if (a.lastAt && now - a.lastAt < ADS_COOLDOWN_MS420)
    return { status: 'cooldown', coins: 0 };
  a.count += 1; a.lastAt = now;
  if (rid) a.reqs[rid] = now;
  player.coins = (player.coins || 0) + ADS_REWARD_COINS420;
  return { status: 'claimed', coins: ADS_REWARD_COINS420 };
}
function missionsView(player) {
  const m = ensureMissionDay(player);
  return { day: m.day, play: m.play, win: m.win, goals: m.goals,
    totalCoins: MISSION_TOTAL_COINS403, // missoesDia403: 200/dia
    claimed: m.claimed.slice(),
    list: MISSION_DEFS.map(d => ({
      id: d.id, desc: d.desc, target: d.target,
      progress: Math.min(m[d.key], d.target),
      reward: { coins: d.reward.coins, diamonds: d.reward.diamonds },
      claimed: m.claimed.includes(d.id),
      done: m[d.key] >= d.target,
    })) };
}
// ---------- v2.04: moderacao pt-BR (nomes; chat e so cliente) ----------
// Normaliza acentos e leetspeak basico (0=o,1=i,3=e,4=a,5=s,
// 7=t,@=a,$=s). Casamento por token (nao substring crua, p/
// "disputa"/"computador" nao cairem em "puta") + forma compacta
// p/ "p.u.t.a"/"f i l h o..." e palavras longas distintivas.
const PROFANITY = ['puta', 'putaria', 'caralho', 'porra', 'merda',
  'foda', 'foder', 'fodase', 'buceta', 'xoxota', 'piroca', 'cacete',
  'corno', 'viado', 'bicha', 'baitola', 'arrombado', 'arrombada',
  'desgracado', 'desgracada', 'filhadaputa', 'vadia', 'vagabunda',
  'vagabundo', 'babaca', 'otario', 'otaria', 'imbecil', 'retardado',
  'retardada', 'nazista', 'nazi', 'hitler', 'pedofilo', 'pedofila',
  'estuprador', 'estupro', 'cuzao', 'siririca', 'punheta',
  'boquete', 'tesao', 'safada', 'safado', 'piranha', 'escroto',
  'escrota', 'trouxa', 'bosta', 'cagado'];
const PROFANITY_SET = new Set(PROFANITY);
const PROFANITY_LONG = PROFANITY.filter(w => w.length >= 6);
function normalizeForModeration(text) {
  return String(text || '').toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/0/g, 'o').replace(/1/g, 'i').replace(/3/g, 'e')
    .replace(/4/g, 'a').replace(/5/g, 's').replace(/7/g, 't')
    .replace(/@/g, 'a').replace(/\$/g, 's');
}
const collapseRepeats = s => s.replace(/(.)\1+/g, '$1');
function moderationTokens(text) {
  return normalizeForModeration(text).split(/[^a-z]+/).filter(Boolean);
}
function isOffensiveText(text) {
  const tokens = moderationTokens(text);
  for (const tok of tokens)
    if (PROFANITY_SET.has(tok) || PROFANITY_SET.has(collapseRepeats(tok)))
      return true;
  const compact = collapseRepeats(tokens.join(''));
  if (PROFANITY_SET.has(compact)) return true;
  // so palavras longas/distintivas como substring do compacto
  // (ex.: "xcaralhox", "filhadaputa"); curtas gerariam falso
  // positivo em palavra legitima ("disputa" contem "puta").
  return PROFANITY_LONG.some(w => compact.includes(collapseRepeats(w)));
}
// Mascara token ofensivo com *** (uso futuro se houver repasse
// de chat; hoje aplicado a nomes de sala/hello).
function maskProfanity(text) {
  return String(text || '').split(/(\s+)/).map(part => {
    if (!part.trim()) return part;
    return isOffensiveText(part) ? '***' : part;
  }).join('');
}
// Nome do jogo: 2-24 chars, sem controle nem <>, sem ofensa.
function validateRankName(name) {
  if (typeof name !== 'string') return null;
  const n = name.trim();
  if (n.length < 2 || n.length > 24) return null;
  if (/[<>\u0000-\u001f\u007f]/.test(n)) return null;
  if (isOffensiveText(n)) return null; // v2.04 moderacao
  return n;
}
// Nome vindo do perfil Google: sanitiza em vez de recusar.
function sanitizeGoogleName(name) {
  const n = String(name || '').replace(/[<>\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ').trim().slice(0, 24).trim();
  if (n.length < 2 || isOffensiveText(n)) return 'Jogador'; // v2.04
  return n;
}
const sha256Hex = s => crypto.createHash('sha256').update(String(s)).digest('hex');
function secretMatches(secret, hashHex) {
  if (!secret || !hashHex) return false;
  const a = Buffer.from(sha256Hex(secret), 'hex');
  const b = Buffer.from(String(hashHex), 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
const newSessionToken = () => crypto.randomBytes(32).toString('base64url');
function newRecoveryCode() {
  const chars = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < 12; i++) {
    if (i && i % 4 === 0) out += '-';
    out += chars[crypto.randomInt(chars.length)];
  }
  return out;
}
function emptyRankedDb() {
  return { players: {}, matches: {}, audit: [], reports: [], flags: [],
           pendingNotices: {}, shopAudit: [], clubs: {} }; // v2.11 loja, v2.50 clubes
}
function normalizePlayer(p, auditIn) {
  p.stats = Object.assign({ w: 0, d: 0, l: 0, gf: 0, ga: 0, streak: 0,
    bestStreak: 0, peakPoints: p.points || 0 }, p.stats || {});
  p.achievements = p.achievements || {};
  p.history = Array.isArray(p.history) ? p.history : [];
  // v2.68 perfil: stats casuais online + historico recente unificado
  p.casualStats = Object.assign({ w: 0, d: 0, l: 0, gf: 0, ga: 0,
    streak: 0, bestStreak: 0 }, p.casualStats || {});
  p.recentMatches = Array.isArray(p.recentMatches) ? p.recentMatches : [];
  p.evolution = Array.isArray(p.evolution) ? p.evolution
    : [{ at: p.createdAt || Date.now(), points: p.points || 0 }];
  if (p.googleSub === undefined) p.googleSub = null;
  // v2.50 clube: conta antiga nasce sem clube; existencia do
  // clube e unicidade de membro sao validadas em normalizeClubs.
  p.clubId = (typeof p.clubId === 'string' && p.clubId) ? p.clubId : null;
  if (p.emailVerified === undefined) p.emailVerified = false;
  if (p.email === undefined) p.email = null;
  if (!p.tokenIssuedAt) p.tokenIssuedAt = p.createdAt || Date.now();
  if (!p.pointsReachedAt) p.pointsReachedAt = p.createdAt || Date.now();
  // v2.04 migracao: conta antiga ganha carteira/skins/social/
  // missoes/diaria com os valores iniciais; campo presente e
  // valido e preservado (saldo 0 continua 0).
  const nonNegInt = (v, dflt) => Number.isFinite(v)
    ? Math.max(0, Math.floor(v)) : dflt;
  p.xp = Math.min(10000000, nonNegInt(p.xp, 0)); // v2.74 nivel publico
  p.coins = nonNegInt(p.coins, START_COINS);
  p.diamonds = nonNegInt(p.diamonds, START_DIAMONDS);
  migrateLegacySkins(p, auditIn); // v2.12 reembolso + catalogo novo
  normalizeCosmetics(p); // v2.12 cosmeticos + favoritos
  // v2.11 estado da loja: dia do ultimo cashback de 1a compra
  // + presentes ja processados (idempotencia por reqId)
  const ss = (p.shopState && typeof p.shopState === 'object')
    ? p.shopState : {};
  const giftReqs = {};
  if (ss.giftReqs && typeof ss.giftReqs === 'object')
    for (const [reqId, g] of Object.entries(ss.giftReqs))
      if (g && typeof g === 'object' && SKIN_CATALOG[g.skin] &&
          typeof g.friendId === 'string')
        giftReqs[String(reqId).slice(0, 64)] = {
          skin: g.skin, friendId: g.friendId,
          pricePaid: nonNegInt(g.pricePaid, 0),
          at: Number.isFinite(g.at) ? g.at : 0 };
  p.shopState = {
    lastFirstPurchaseDay: typeof ss.lastFirstPurchaseDay === 'string'
      ? ss.lastFirstPurchaseDay : '',
    giftReqs };

  const idList = v => Array.isArray(v)
    ? [...new Set(v.filter(x => typeof x === 'string' && x && x !== p.id))]
    : [];
  p.friends = idList(p.friends);
  delete p.blocked; // v3.24: bloquear removido, limpa legado
  // v2.66 amigos: pedidos recebidos + oponentes recentes
  p.friendRequests = idList(p.friendRequests)
    .filter(id => !p.friends.includes(id));
  p.recentOpponents = (Array.isArray(p.recentOpponents)
    ? p.recentOpponents : [])
    .filter(r => r && typeof r.id === 'string' && r.id && r.id !== p.id)
    .map(r => ({ id: r.id, at: Number.isFinite(r.at) ? r.at : 0 }))
    .slice(0, 20);
  const m = (p.missions && typeof p.missions === 'object') ? p.missions : {};
  p.missions = {
    day: typeof m.day === 'string' ? m.day : '',
    play: nonNegInt(m.play, 0), win: nonNegInt(m.win, 0),
    goals: nonNegInt(m.goals, 0),
    claimed: Array.isArray(m.claimed)
      ? [...new Set(m.claimed.filter(id =>
          MISSION_DEFS.some(d => d.id === id)))] : [],
  };
  // semRecompensaDiaria405 (Lucas): recompensa diaria removida
  // do jogo; campo daily legado e descartado na normalizacao.
  delete p.daily;
  // v4.00 evento Instagram +30 diamantes: 1x por conta
  const ig = (p.instagramEvent400 &&
    typeof p.instagramEvent400 === 'object') ? p.instagramEvent400 : {};
  p.instagramEvent400 = {
    claimedAt: Number.isFinite(ig.claimedAt) && ig.claimedAt > 0
      ? Math.floor(ig.claimedAt) : 0 };
  // anuncios420: rewarded AdMob +10 ouros, limite diario
  const ad = (p.adsReward420 && typeof p.adsReward420 === 'object')
    ? p.adsReward420 : {};
  const adReqs = {};
  if (ad.reqs && typeof ad.reqs === 'object')
    for (const [rid, at] of Object.entries(ad.reqs).slice(-50))
      if (Number.isFinite(at)) adReqs[String(rid).slice(0, 64)] = at;
  p.adsReward420 = {
    day: typeof ad.day === 'string' ? ad.day : '',
    count: Math.min(ADS_DAILY_LIMIT420, nonNegInt(ad.count, 0)),
    lastAt: Number.isFinite(ad.lastAt) && ad.lastAt > 0
      ? Math.floor(ad.lastAt) : 0,
    reqs: adReqs };
  return p;
}

// ---------- v2.50: ranking global + clubes ----------
// Ranking apenas Global (sem pais/bandeira, decisao do Lucas).
// Pontos do clube = soma transparente dos points reais dos
// membros; gols do clube = soma de stats.gf dos membros. Um
// jogador pertence a no maximo um clube. Nao altera pontos,
// patentes, fisica, online nem matchmaking.
const CLUB_SHIELDS = ['azul', 'ouro', 'vermelho', 'verde',
  'roxo', 'preto', 'prata', 'ciano'];
function validateClubName(name) {
  if (typeof name !== 'string') return null;
  const n = name.trim();
  if (n.length < 3 || n.length > 24) return null;
  // reutiliza a validacao existente (HTML/controle/ofensa)
  return validateRankName(n) === n ? n : null;
}
function oldestClubMember(club) {
  let best = null;
  for (const m of club.members)
    if (!best || m.joinedAt < best.joinedAt) best = m; // empate: ordem da lista
  return best;
}
// Migracao/integridade de clubes no load: DB antigo sem clubs
// ganha {}; clube invalido ou nome duplicado (case-insensitive)
// cai; membro duplicado mantem o primeiro clube; clubId de
// clube inexistente e limpo; dono ausente transfere p/ o membro
// mais antigo; clube vazio e apagado.
function normalizeClubs(db) {
  if (!db.clubs || typeof db.clubs !== 'object' || Array.isArray(db.clubs))
    db.clubs = {};
  const claimed = new Map(); // playerId -> clubId (primeiro vence)
  const seenNames = new Set();
  for (const key of Object.keys(db.clubs)) {
    const raw = db.clubs[key];
    const name = (raw && typeof raw === 'object')
      ? validateClubName(raw.name) : null;
    if (!name || seenNames.has(name.toLowerCase())) {
      delete db.clubs[key]; continue;
    }
    seenNames.add(name.toLowerCase());
    const club = {
      id: key, name,
      shield: CLUB_SHIELDS.includes(raw.shield) ? raw.shield : 'azul',
      ownerId: typeof raw.ownerId === 'string' ? raw.ownerId : null,
      createdAt: Number.isFinite(raw.createdAt) ? raw.createdAt : 0,
      members: [],
    };
    const rawMembers = Array.isArray(raw.members) ? raw.members : [];
    for (const m of rawMembers) {
      const pid = (m && typeof m === 'object') ? m.id
        : (typeof m === 'string' ? m : null);
      if (!pid || !db.players[pid] || claimed.has(pid)) continue;
      claimed.set(pid, key);
      club.members.push({ id: pid,
        joinedAt: (m && Number.isFinite(m.joinedAt)) ? m.joinedAt
          : (club.createdAt || db.players[pid].createdAt || 0) });
    }
    db.clubs[key] = club;
  }
  // clubId apontando p/ clube existente sem estar na lista de
  // membros: repara incluindo (se ainda nao esta em outro).
  for (const pl of Object.values(db.players)) {
    if (pl.clubId && db.clubs[pl.clubId] && !claimed.has(pl.id)) {
      claimed.set(pl.id, pl.clubId);
      db.clubs[pl.clubId].members.push(
        { id: pl.id, joinedAt: pl.createdAt || 0 });
    }
  }
  for (const key of Object.keys(db.clubs)) {
    const club = db.clubs[key];
    if (!club.members.length) { delete db.clubs[key]; continue; }
    if (!club.members.some(m => m.id === club.ownerId))
      club.ownerId = oldestClubMember(club).id;
  }
  for (const pl of Object.values(db.players)) {
    const cid = claimed.get(pl.id);
    pl.clubId = (cid && db.clubs[cid]) ? cid : null;
  }
  return db.clubs;
}
function clubsDb() {
  if (!rankedDb.clubs || typeof rankedDb.clubs !== 'object' ||
      Array.isArray(rankedDb.clubs)) rankedDb.clubs = {};
  return rankedDb.clubs;
}
function clubOfPlayer(player) {
  if (!player || !player.clubId) return null;
  return clubsDb()[player.clubId] || null;
}
function clubTotals(club) {
  let points = 0, goals = 0, members = 0;
  for (const m of club.members) {
    const pl = rankedDb.players[m.id];
    if (!pl) continue;
    members++;
    points += pl.points || 0;
    goals += (pl.stats && pl.stats.gf) || 0;
  }
  return { points, goals, members };
}
function clubView(club) {
  if (!club) return null;
  const t = clubTotals(club);
  return { id: club.id, name: club.name, shield: club.shield,
    ownerId: club.ownerId, members: t.members,
    points: t.points, goals: t.goals };
}
const cmpRankName = (a, b) => {
  const x = String(a.name).toLowerCase(), y = String(b.name).toLowerCase();
  return x < y ? -1 : x > y ? 1 : (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
};
const statOf = (pl, k) => (pl.stats && pl.stats[k]) || 0;
function clubEntry(row, position, me) {
  const club = row.club;
  return { position, id: club.id, name: club.name,
    clubId: club.id, clubName: club.name, shield: club.shield,
    skin: null, rankName: null, points: row.points,
    goals: row.goals, value: row.points, members: row.members,
    ownerId: club.ownerId, isMe: false,
    isMyClub: !!(me && me.clubId === club.id) };
}
// Ordenacao de clubes: pontos (soma), gols (soma), membros, nome.
function sortedClubEntries(me) {
  return Object.values(clubsDb())
    .map(club => Object.assign({ club }, clubTotals(club)))
    .sort((a, b) => (b.points - a.points) || (b.goals - a.goals) ||
      (b.members - a.members) || cmpRankName(a.club, b.club))
    .map((row, i) => clubEntry(row, i + 1, me));
}
function playerRankEntry(pl, position, category, me, clubRowsById) {
  const club = clubOfPlayer(pl);
  const goals = statOf(pl, 'gf');
  const crow = club ? clubRowsById.get(club.id) : null;
  return { position, id: pl.id, name: pl.name,
    clubId: club ? club.id : null,
    clubName: club ? club.name : null,
    shield: club ? club.shield : null,
    skin: pl.equippedSkin || null,
    banner: (pl.equippedCosmetics && pl.equippedCosmetics.banner) || 'banner_botafogo',
    rankName: rankNameFor(pl.points || 0),
    points: pl.points || 0, goals,
    value: category === 'goals' ? goals : (pl.points || 0),
    members: crow ? crow.members : 0,
    ownerId: club ? club.ownerId : null,
    isMe: !!(me && me.id === pl.id),
    isMyClub: !!(club && me && me.clubId === club.id) };
}
// Payload ranking_v250 calculado na hora (sem cache novo: nada
// fica velho quando pontos/gols/clube mudam). me/myClub trazem
// a posicao real mesmo fora da pagina pedida.
function rankingV250Payload(category, offset, limit, me) {
  const clubRows = sortedClubEntries(me);
  const myClub = (me && me.clubId)
    ? (clubRows.find(e => e.id === me.clubId) || null) : null;
  if (category === 'clubs')
    return { t: 'ranking_v250', category, total: clubRows.length,
      offset, entries: clubRows.slice(offset, offset + limit),
      me: myClub, myClub };
  const players = Object.values(rankedDb.players).sort(
    category === 'goals'
      ? (a, b) => (statOf(b, 'gf') - statOf(a, 'gf')) ||
          ((b.points || 0) - (a.points || 0)) ||
          (statOf(b, 'w') - statOf(a, 'w')) || cmpRankName(a, b)
      : (a, b) => ((b.points || 0) - (a.points || 0)) ||
          (statOf(b, 'w') - statOf(a, 'w')) ||
          (statOf(b, 'gf') - statOf(a, 'gf')) || cmpRankName(a, b));
  const byClub = new Map(clubRows.map(e => [e.id, e]));
  const all = players.map((pl, i) =>
    playerRankEntry(pl, i + 1, category, me, byClub));
  return { t: 'ranking_v250', category, total: all.length, offset,
    entries: all.slice(offset, offset + limit),
    me: me ? (all.find(e => e.id === me.id) || null) : null, myClub };
}
// Remove do clube sem salvar (quem chama persiste): dono saindo
// transfere p/ o membro mais antigo; clube vazio e apagado.
function removePlayerFromClub(player) {
  const club = clubOfPlayer(player);
  player.clubId = null;
  if (!club) return null;
  club.members = club.members.filter(m => m.id !== player.id);
  if (!club.members.length) { delete clubsDb()[club.id]; return club; }
  if (club.ownerId === player.id)
    club.ownerId = oldestClubMember(club).id;
  return club;
}
function createClub(player, name, shield) {
  if (clubOfPlayer(player))
    return { ok: false, club: null,
      error: 'Você já está em um clube. Saia dele antes de criar outro.' };
  const validName = validateClubName(name);
  if (!validName)
    return { ok: false, club: null,
      error: 'Nome de clube inválido: use de 3 a 24 caracteres, sem < ou >.' };
  if (!CLUB_SHIELDS.includes(shield))
    return { ok: false, club: null, error: 'Escudo de clube inválido.' };
  for (const c of Object.values(clubsDb()))
    if (c.name.toLowerCase() === validName.toLowerCase())
      return { ok: false, club: null,
        error: 'Já existe um clube com esse nome.' };
  let id;
  do { id = 'c_' + crypto.randomBytes(9).toString('base64url'); }
  while (clubsDb()[id]);
  const now = Date.now();
  const club = { id, name: validName, shield, ownerId: player.id,
    createdAt: now, members: [{ id: player.id, joinedAt: now }] };
  clubsDb()[id] = club;
  player.clubId = id;
  saveRankedDb(); // v2.50 mutacao de clube persiste sincrona
  return { ok: true, error: null, club };
}
function joinClub(player, clubId) {
  if (clubOfPlayer(player))
    return { ok: false, club: null,
      error: 'Você já está em um clube. Saia dele antes de entrar em outro.' };
  const club = clubsDb()[String(clubId || '')] || null;
  if (!club)
    return { ok: false, club: null, error: 'Clube não encontrado.' };
  club.members.push({ id: player.id, joinedAt: Date.now() });
  player.clubId = club.id;
  saveRankedDb(); // v2.50
  return { ok: true, error: null, club };
}
function leaveClub(player) {
  if (!clubOfPlayer(player))
    return { ok: false, club: null, error: 'Você não está em nenhum clube.' };
  const club = removePlayerFromClub(player);
  saveRankedDb(); // v2.50
  return { ok: true, error: null, club };
}

// load/save isolados: trocar por banco depois nao toca o resto.
function loadRankedDb() {
  const candidates = [RANKED_DATA_FILE, RANKED_DATA_FILE + '.bak1',
    RANKED_DATA_FILE + '.bak2', RANKED_DATA_FILE + '.bak3'];
  for (const file of candidates) {
    try {
      const raw = fs.readFileSync(file, 'utf8');
      const db = JSON.parse(raw);
      if (!db || typeof db.players !== 'object' || !db.players) throw new Error('formato');
      const out = Object.assign(emptyRankedDb(), db);
      if (!Array.isArray(out.shopAudit)) out.shopAudit = []; // v2.11
      for (const id of Object.keys(out.players)) normalizePlayer(out.players[id], out.shopAudit);
      normalizeClubs(out); // v2.50 migracao/integridade de clubes
      if (file !== RANKED_DATA_FILE)
        console.log('ranqueado: arquivo principal ilegivel, recuperado de', file);
      return out;
    } catch (e) { /* tenta o proximo backup */ }
  }
  return emptyRankedDb();
}
let rankedDb = loadRankedDb();
const googleSubIndex = new Map(); // sub -> playerId (unico)
function rebuildGoogleIndex() {
  googleSubIndex.clear();
  for (const p of Object.values(rankedDb.players))
    if (p.googleSub) googleSubIndex.set(p.googleSub, p.id);
}
rebuildGoogleIndex();
// v2.27 SAVE: dois caminhos, mesma escrita atomica (tmp+rename)
// e mesmo formato. CRITICO (saveRankedDb, sincrono como antes):
// pending pre-apply + apply do resultado ranqueado, criacao de
// conta/credenciais (token/recovery/Google/logout), exclusao de
// conta e flag de integridade no boot — nada disso pode esperar.
// COSMETICO (scheduleSaveRankedDb): nome, favorito, piso de
// carteira, compra/presente/equipar, diaria/missao, amigos/
// bloqueio, denuncia e baixa de pendingNotices. Esses coalescem
// numa fila assincrona serializada (janela de 1s do primeiro
// dirty; flush imediato na desconexao e no SIGTERM). Como o
// snapshot e do banco inteiro, crash dentro da janela reverte
// debito+credito juntos (compra/piso/diaria refazem sem duplicar;
// presente idempotente por reqId tambem reverte inteiro).
// Serializacao: geracao invalida escrita assincrona em voo quando
// um save critico sincrono passa na frente — o rename assincrono
// so acontece (sincrono, no callback) se a geracao nao mudou,
// entao snapshot velho nunca sobrescreve o novo.
const SAVE_COALESCE_MS = Number(process.env.SAVE_COALESCE_MS || 1000); // env so p/ teste
let saveDirty = false, saveTimer = null, saveWriting = false;
let saveGen = 0, lastBakAt = 0;
function rotateBakIfDue(asyncBak) {
  const now = Date.now();
  if (now - lastBakAt < 60000) return; // v2.27: .bak no max 1x/min
  lastBakAt = now;
  const pairs = [[RANKED_DATA_FILE + '.bak2', RANKED_DATA_FILE + '.bak3'],
                 [RANKED_DATA_FILE + '.bak1', RANKED_DATA_FILE + '.bak2'],
                 [RANKED_DATA_FILE, RANKED_DATA_FILE + '.bak1']];
  if (asyncBak) { // v2.49: flush cosmetico nao trava partidas
    let i = 0;
    const next = () => { if (i >= pairs.length) return;
      const [from, to] = pairs[i++];
      fs.copyFile(from, to, () => next()); };
    next(); return;
  }
  for (const [from, to] of pairs) {
    try { fs.copyFileSync(from, to); } catch (e) { /* ainda nao existe */ }
  }
}
function saveRankedDb() { // critico: sincrono, como antes da v2.27
  saveGen++; // invalida escrita assincrona em voo (snapshot velho)
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
  saveDirty = false;
  try {
    fs.mkdirSync(path.dirname(RANKED_DATA_FILE), { recursive: true });
    rotateBakIfDue();
    const tmp = RANKED_DATA_FILE + '.tmp-' + process.pid;
    fs.writeFileSync(tmp, JSON.stringify(rankedDb));
    fs.renameSync(tmp, RANKED_DATA_FILE); // escrita atomica
  } catch (e) { console.error('ranqueado: falha ao salvar', e.message); }
}
function scheduleSaveRankedDb() { // cosmetico: coalesce 1s, async
  saveDirty = true;
  if (saveTimer || saveWriting) return; // ja agendado/em voo: coalesce
  saveTimer = setTimeout(flushSaveRankedDbAsync, SAVE_COALESCE_MS);
  if (saveTimer.unref) saveTimer.unref();
}
function flushSaveRankedDbAsync() {
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
  if (!saveDirty || saveWriting) return;
  saveDirty = false;
  saveWriting = true;
  const gen = ++saveGen;
  let data;
  try {
    fs.mkdirSync(path.dirname(RANKED_DATA_FILE), { recursive: true });
    rotateBakIfDue(true);
    data = JSON.stringify(rankedDb);
  } catch (e) {
    saveWriting = false; saveDirty = true;
    console.error('ranqueado: falha ao salvar', e.message);
    return;
  }
  // tmp proprio: save critico sincrono durante a escrita async
  // usa outro arquivo e nunca intercala bytes neste snapshot
  const tmp = RANKED_DATA_FILE + '.tmp-async-' + process.pid;
  fs.writeFile(tmp, data, err => {
    saveWriting = false;
    if (err) {
      console.error('ranqueado: falha ao salvar', err.message);
      saveDirty = true; // tenta de novo no proximo agendamento
      if (!saveTimer) {
        saveTimer = setTimeout(flushSaveRankedDbAsync, 5000);
        if (saveTimer.unref) saveTimer.unref();
      }
      return;
    }
    if (gen !== saveGen) {
      // save critico sincrono ja gravou estado mais novo: descarta
      try { fs.unlinkSync(tmp); } catch (e) {}
    } else {
      try { fs.renameSync(tmp, RANKED_DATA_FILE); } // atomico
      catch (e) { console.error('ranqueado: falha ao salvar', e.message);
                  saveDirty = true; }
    }
    if (saveDirty) scheduleSaveRankedDb(); // mutacao durante a escrita
  });
}
// Flush sincrono do pendente (SIGTERM): so escreve se ha dirty
// ou escrita assincrona em voo (cujo snapshot pode estar velho).
function flushSaveRankedDbSync() {
  if (saveDirty || saveWriting || saveTimer) saveRankedDb();
}
function createAccount(name, google) {
  let id;
  do { id = 'p_' + crypto.randomBytes(9).toString('base64url'); }
  while (rankedDb.players[id]);
  const token = newSessionToken(), recoveryCode = newRecoveryCode();
  const now = Date.now();
  const player = normalizePlayer({
    id, name, points: 0, pointsReachedAt: now, createdAt: now,
    tokenHash: sha256Hex(token), tokenIssuedAt: now,
    recoveryHash: sha256Hex(recoveryCode),
    googleSub: google ? google.sub : null,
    emailVerified: !!(google && google.emailVerified),
    email: google && google.emailVerified ? google.email : null,
    stats: { w: 0, d: 0, l: 0, gf: 0, ga: 0, streak: 0, bestStreak: 0, peakPoints: 0 },
    casualStats: { w: 0, d: 0, l: 0, gf: 0, ga: 0, streak: 0, bestStreak: 0 },
    xp: 0, // v2.74 nivel sincronizado do cliente
    achievements: {}, history: [], recentMatches: [],
    evolution: [{ at: now, points: 0 }],
    coins: START_COINS, diamonds: START_DIAMONDS, // v2.04
    // v4.06: conta nova nasce com uma padrao listrada sorteada
    defaultSkin: randomDefaultSkin406(),
    skinsOwned: [], equippedSkin: null,
    cosmeticsOwned: ['ball_classica'], // v4.24 Confetes compravel
    equippedCosmetics: Object.assign({}, COSMETIC_DEFAULTS),
    favorites: [],
    friends: [],
    missions: freshMissions(dayKey(now)),
    instagramEvent400: { claimedAt: 0 }, // v4.00
    adsReward420: { day: '', count: 0, lastAt: 0, reqs: {} }, // v4.20
  });
  rankedDb.players[id] = player;
  if (player.googleSub) googleSubIndex.set(player.googleSub, id);
  invalidateSortedPlayers(); // v2.27
  saveRankedDb(); // critico: credenciais emitidas ja persistidas
  return { player, token, recoveryCode };
}
function rotateSessionToken(player) {
  const token = newSessionToken();
  player.tokenHash = sha256Hex(token);
  player.tokenIssuedAt = Date.now();
  return token;
}
// Ranking mundial: pontos, vitorias, aproveitamento, menos
// derrotas, quem alcancou os pontos antes.
// v2.27: cache da ordenacao (mesmo comparador/desempate).
// Invalidado quando pontos/stats/nome mudam, conta entra ou sai
// (applyRankedMatch, createAccount, rank_name, exclusao). O
// array retornado e o cache: chamadores nao podem mutar.
let sortedCache = null, sortedPosCache = null;
function invalidateSortedPlayers() { sortedCache = null; sortedPosCache = null; }
function sortedPlayers() {
  if (sortedCache) return sortedCache;
  sortedCache = Object.values(rankedDb.players).sort((a, b) => {
    if (b.points !== a.points) return b.points - a.points;
    if (b.stats.w !== a.stats.w) return b.stats.w - a.stats.w;
    const pa = a.stats.w + a.stats.d + a.stats.l;
    const pb = b.stats.w + b.stats.d + b.stats.l;
    const ra = pa ? a.stats.w / pa : 0, rb = pb ? b.stats.w / pb : 0;
    if (rb !== ra) return rb - ra;
    if (a.stats.l !== b.stats.l) return a.stats.l - b.stats.l;
    if (a.pointsReachedAt !== b.pointsReachedAt)
      return a.pointsReachedAt - b.pointsReachedAt;
    return a.createdAt - b.createdAt;
  });
  sortedPosCache = new Map(sortedCache.map((pl, i) => [pl.id, i]));
  return sortedCache;
}
function positionOf(playerId) {
  sortedPlayers(); // garante cache+mapa
  const idx = sortedPosCache.get(playerId);
  return idx === undefined ? null : idx + 1;
}
// v2.04: clientes conectados autenticados agora.
function onlineCount() {
  let n = 0;
  for (const c of clients) if (c.accountId && !c.gone) n++;
  return n;
}
function isOnline(accountId) {
  for (const c of clients)
    if (c.accountId === accountId && !c.gone) return true;
  return false;
}
function profileOf(player) {
  grantAchievementSkins(player); // v2.11 idempotente (auth/perfil)
  const myClubProfile = clubOfPlayer(player); // v2.50
  const idx = rankIdxFor(player.points);
  const next = RANKS[idx + 1] || null;
  const s = player.stats;
  const played = s.w + s.d + s.l;
  return {
    id: player.id, name: player.name, points: player.points,
    rankIdx: idx, rankName: RANKS[idx].name,
    nextRankName: next ? next.name : null, nextAt: next ? next.min : null,
    position: positionOf(player.id),
    // v2.50 clube (null sem clube)
    clubId: myClubProfile ? myClubProfile.id : null,
    clubName: myClubProfile ? myClubProfile.name : null,
    clubShield: myClubProfile ? myClubProfile.shield : null,
    stats: { w: s.w, d: s.d, l: s.l, played, gf: s.gf, ga: s.ga,
      winRate: played ? +(s.w / played).toFixed(4) : 0,
      streak: s.streak, bestStreak: s.bestStreak,
      peakPoints: s.peakPoints, peakRankName: rankNameFor(s.peakPoints) },
    achievements: ACHIEVEMENTS.map(a => ({ id: a.id, name: a.name, desc: a.desc,
      unlockedAt: player.achievements[a.id] || null })),
    history: player.history.slice().reverse().map(h => Object.assign({}, h, {
      oppSkin: h.oppSkin ||
        (rankedDb.players[h.oppId] || {}).equippedSkin || null })),
    // v2.68 perfil: casual online + recentes unificado
    casualStats: (() => { const cs = player.casualStats ||
      { w: 0, d: 0, l: 0, gf: 0, ga: 0, streak: 0, bestStreak: 0 };
      const played = cs.w + cs.d + cs.l;
      return { w: cs.w, d: cs.d, l: cs.l, played, gf: cs.gf, ga: cs.ga,
        winRate: played ? +(cs.w / played).toFixed(4) : 0,
        streak: cs.streak, bestStreak: cs.bestStreak }; })(),
    recentMatches: (player.recentMatches || []).slice().reverse(),
    evolution: player.evolution,
    createdAt: player.createdAt,
    googleLinked: !!player.googleSub,
    emailVerified: !!player.emailVerified,
    email: player.emailVerified ? player.email : null, // so o dono ve
    // v2.04
    coins: player.coins, diamonds: player.diamonds,
    skinsOwned: player.skinsOwned.slice(),
    equippedSkin: player.equippedSkin,
    defaultSkin: player.defaultSkin || null, // v4.06
    cosmeticsOwned: (player.cosmeticsOwned || []).slice(),
    equippedCosmetics: Object.assign({}, player.equippedCosmetics),
    favorites: (player.favorites || []).slice(),
    masterSkinUnlocked: (player.points || 0) >= 2020 &&
      player.skinsOwned.includes('mestre'),
    masterSkinTrial: MASTER_SKIN_TRIAL378, // v3.78 teste p/ todos
    masterEmojiTrial: MASTER_EMOJI_TRIAL386, // v3.86 teste p/ todos
    instagramEventClaimed: !!(player.instagramEvent400 &&
      player.instagramEvent400.claimedAt), // v4.00 1x por conta
    adsReward: adsRewardView420(player), // v4.20 rewarded +10
    nameChangesLeft: Math.max(0, 1 - (player.nameChangesUsed || 0)), // v3.08
    friendCode: player.id,
    online: onlineCount(),
    missions: missionsView(player),
    shop: shopView(player), // v2.11 (campo novo; cliente antigo ignora)
    event: null, // sem evento real ativo (nao inventar)
  };
}
let lastIntegrity = { ok: true, issues: [], at: 0 };
let lastIntegritySignature = '';
function verifyIntegrity() {
  const issues = [];
  const auditSum = {};
  for (const a of rankedDb.audit)
    auditSum[a.playerId] = (auditSum[a.playerId] || 0) + a.delta;
  for (const p of Object.values(rankedDb.players)) {
    if (!Number.isInteger(p.points) || p.points < 0)
      issues.push(p.id + ': pontos invalidos ' + p.points);
    if ((auditSum[p.id] || 0) !== p.points)
      issues.push(p.id + ': pontos ' + p.points + ' != soma da auditoria ' + (auditSum[p.id] || 0));
    const s = p.stats;
    const hw = p.history.filter(h => h.result === 'win').length;
    const hd = p.history.filter(h => h.result === 'draw').length;
    const hl = p.history.filter(h => h.result === 'loss').length;
    if (s.w !== hw || s.d !== hd || s.l !== hl)
      issues.push(p.id + ': stats ' + s.w + '/' + s.d + '/' + s.l +
        ' != historico ' + hw + '/' + hd + '/' + hl);
    const gf = p.history.reduce((t, h) => t + h.score[0], 0);
    const ga = p.history.reduce((t, h) => t + h.score[1], 0);
    if (s.gf !== gf || s.ga !== ga)
      issues.push(p.id + ': gols ' + s.gf + '/' + s.ga + ' != historico ' + gf + '/' + ga);
    if (s.peakPoints < p.points)
      issues.push(p.id + ': pico menor que os pontos atuais');
    for (const aid of Object.keys(p.achievements))
      if (!ACHIEVEMENTS.some(a => a.id === aid))
        issues.push(p.id + ': conquista desconhecida ' + aid);
    // v2.04: carteira/skins/social coerentes
    if (!Number.isInteger(p.coins) || p.coins < 0 ||
        !Number.isInteger(p.diamonds) || p.diamonds < 0)
      issues.push(p.id + ': saldo invalido ' + p.coins + '/' + p.diamonds);
    if (!canEquipSkin378(p, p.equippedSkin) ||
        p.skinsOwned.some(s => !SKIN_CATALOG[s]))
      issues.push(p.id + ': skin equipada/possuida invalida');
    if (!Array.isArray(p.cosmeticsOwned) ||
        p.cosmeticsOwned.some(id => !COSMETIC_CATALOG[id]) ||
        !p.equippedCosmetics ||
        COSMETIC_TYPES.some(t => {
          const id = p.equippedCosmetics[t];
          return id !== null && (!COSMETIC_CATALOG[id] ||
            COSMETIC_CATALOG[id].type !== t ||
            !p.cosmeticsOwned.includes(id));
        }) ||
        !Array.isArray(p.favorites) ||
        p.favorites.some(k => !validFavoriteKey(k)))
      issues.push(p.id + ': cosmetico/favorito invalido');
    if (p.friends.includes(p.id))
      issues.push(p.id + ': amigo de si mesmo');
  }
  const subs = {};
  for (const p of Object.values(rankedDb.players)) if (p.googleSub) {
    if (subs[p.googleSub]) issues.push('googleSub duplicado: ' + p.googleSub);
    subs[p.googleSub] = p.id;
  }
  lastIntegrity = { ok: issues.length === 0, issues, at: Date.now() };
  if (issues.length) {
    // divergencia so registra flag/log — nunca corrige em silencio
    console.error('ranqueado: integridade com divergencias:', issues.join(' | '));
    const sig = issues.join('|');
    if (sig !== lastIntegritySignature) {
      lastIntegritySignature = sig;
      rankedDb.flags.push({ type: 'integrity', issues, at: Date.now() });
    }
  } else lastIntegritySignature = '';
  return lastIntegrity;
}
function findClientByAccount(accountId) {
  for (const c of clients)
    if (c.accountId === accountId && !c.gone) return c;
  return null;
}
function checkAntiFarm(ids, at) {
  const pair = Object.values(rankedDb.matches)
    .filter(m => m.status === 'applied' &&
      ((m.ids[0] === ids[0] && m.ids[1] === ids[1]) ||
       (m.ids[0] === ids[1] && m.ids[1] === ids[0])))
    .sort((a, b) => a.at - b.at);
  const lastHour = pair.filter(m => at - m.at <= 3600 * 1000).length;
  let streakSide = -1, streakCount = 0;
  for (let i = pair.length - 1; i >= 0 && pair.length - i <= 10; i--) {
    const m = pair[i];
    const winner = m.abandonSide != null ? m.ids[1 - m.abandonSide]
      : m.score[0] === m.score[1] ? null : m.ids[m.score[0] > m.score[1] ? 0 : 1];
    if (!winner) break;
    if (streakSide === -1) { streakSide = winner; streakCount = 1; }
    else if (winner === streakSide) streakCount++;
    else break;
  }
  if (lastHour < 6 && streakCount < 8) return;
  const recent = rankedDb.flags.some(f => f.type === 'farm_suspect' &&
    at - f.at <= 3600 * 1000 && f.ids &&
    ((f.ids[0] === ids[0] && f.ids[1] === ids[1]) ||
     (f.ids[0] === ids[1] && f.ids[1] === ids[0])));
  if (recent) return; // sem punicao automatica: so sinaliza p/ revisao
  rankedDb.flags.push({ type: 'farm_suspect', ids: ids.slice(),
    evidence: { matchesLastHour: lastHour, pairWinStreak: streakCount,
                streakWinnerId: streakSide === -1 ? null : streakSide },
    at });
  console.log('ranqueado: possivel farm sinalizado', ids.join(' x '),
    'hora=' + lastHour, 'seq=' + streakCount);
}
// Aplica um resultado ja gravado como pending. Idempotente:
// reprocessar o mesmo matchId e no-op.
function applyRankedMatch(matchId) {
  const rec = rankedDb.matches[matchId];
  if (!rec || rec.status === 'applied') return false;
  const players = rec.ids.map(id => rankedDb.players[id]);
  if (!players[0] || !players[1]) {
    console.error('ranqueado: partida pending sem jogador', matchId);
    return false;
  }
  const at = rec.at || Date.now();
  const winnerSide = rec.abandonSide != null ? 1 - rec.abandonSide
    : rec.score[0] === rec.score[1] ? -1 : (rec.score[0] > rec.score[1] ? 0 : 1);
  const results = [];
  for (let i = 0; i < 2; i++) {
    const p = players[i], opp = players[1 - i];
    const result = winnerSide === -1 ? 'draw' : winnerSide === i ? 'win' : 'loss';
    const before = p.points;
    const nominal = result === 'win' ? 15 : result === 'loss' ? -15 : 0; // pontos15v383 (Lucas)
    const after = Math.max(0, before + nominal); // piso 0, sem teto
    const delta = after - before; // delta real (auditoria soma = pontos)
    p.points = after;
    if (after >= 2020 && !p.skinsOwned.includes('mestre'))
      p.skinsOwned.push('mestre');
    if (after !== before) p.pointsReachedAt = at;
    const s = p.stats;
    if (result === 'win') { s.w++; s.streak = s.streak > 0 ? s.streak + 1 : 1; }
    else if (result === 'loss') { s.l++; s.streak = s.streak < 0 ? s.streak - 1 : -1; }
    else { s.d++; s.streak = 0; }
    s.bestStreak = Math.max(s.bestStreak, s.streak);
    // v2.04 economia + missoes: dentro do processamento
    // idempotente (status applied barra reprocessar), 1x so.
    // Vitoria +50, empate +20, derrota +10 coins.
    const coinsEarned = 0; // v3.68 ouro so missao/evento/diaria
    const diamondsEarned = 0;
    p.coins += coinsEarned; p.diamonds += diamondsEarned;
    const mis = ensureMissionDay(p); // dia da aplicacao (SP)
    mis.play += 1;
    if (result === 'win') mis.win += 1;
    mis.goals += rec.score[i];
    s.gf += rec.score[i]; s.ga += rec.score[1 - i];
    s.peakPoints = Math.max(s.peakPoints, after);
    grantAchievementSkins(p); // v2.11: meta batida na partida
    const oppSkin = (rec.skinsAtStart && rec.skinsAtStart[1 - i]) ||
      opp.equippedSkin || null;
    p.history.push({ matchId, oppId: opp.id,
      oppName: (rec.namesAtStart && rec.namesAtStart[1 - i]) || opp.name,
      oppRankName: (rec.ranksAtStart && rec.ranksAtStart[1 - i]) || rankNameFor(opp.points),
      oppSkin,
      score: [rec.score[i], rec.score[1 - i]], result, at,
      before, delta, after, reason: rec.reason });
    pushRecentMatch(p, { matchId, mode: 'ranked',
      oppId: opp.id,
      oppName: (rec.namesAtStart && rec.namesAtStart[1 - i]) || opp.name,
      oppRankName: (rec.ranksAtStart && rec.ranksAtStart[1 - i]) || rankNameFor(opp.points),
      oppSkin, score: [rec.score[i], rec.score[1 - i]], result, at, delta });
    p.evolution.push({ at, points: after });
    rankedDb.audit.push({ playerId: p.id, matchId, before, after, delta,
      reason: rec.reason, at,
      origin: rec.reason === 'abandon' ? 'abandon' : 'match' });
    const unlocked = [];
    for (const a of ACHIEVEMENTS) {
      if (!p.achievements[a.id] && achievementMet(a.id, p)) {
        p.achievements[a.id] = at;
        unlocked.push(a.name);
      }
    }
    results.push({ player: p, result, before, after, delta, unlocked,
      coinsEarned, diamondsEarned,
      rankBefore: rankNameFor(before), rankAfter: rankNameFor(after),
      promoted: rankIdxFor(after) > rankIdxFor(before),
      demoted: rankIdxFor(after) < rankIdxFor(before),
      oppName: (rec.namesAtStart && rec.namesAtStart[1 - i]) || opp.name });
  }
  rec.status = 'applied';
  rec.appliedAt = Date.now();
  invalidateSortedPlayers(); // v2.27: pontos/stats mudaram
  checkAntiFarm(rec.ids, at);
  verifyIntegrity();
  for (let i = 0; i < 2; i++) {
    const r = results[i];
    const notice = { t: 'ranked_result', matchId, result: r.result,
      score: [rec.score[i], rec.score[1 - i]], delta: r.delta,
      before: r.before, after: r.after, rankBefore: r.rankBefore,
      rankAfter: r.rankAfter, promoted: r.promoted, demoted: r.demoted,
      achievements: r.unlocked, position: positionOf(r.player.id),
      coinsEarned: r.coinsEarned, coins: r.player.coins,
      diamondsEarned: r.diamondsEarned, diamonds: r.player.diamonds, // v2.06
      reason: rec.reason, oppName: r.oppName };
    const client = findClientByAccount(r.player.id);
    if (client) wsSend(client.socket, notice);
    else { // offline: entrega no proximo rank_auth
      if (!rankedDb.pendingNotices[r.player.id])
        rankedDb.pendingNotices[r.player.id] = [];
      rankedDb.pendingNotices[r.player.id].push(notice);
    }
  }
  saveRankedDb();
  return true;
}
// v2.68 perfil: historico recente unificado (ranqueada + online)
function pushRecentMatch(player, entry) {
  if (!Array.isArray(player.recentMatches)) player.recentMatches = [];
  if (player.recentMatches.some(h => h.matchId === entry.matchId)) return;
  player.recentMatches.push(entry);
  if (player.recentMatches.length > 30)
    player.recentMatches = player.recentMatches.slice(-30);
}
// v2.68: fim de partida online casual (sala/convite) entre 2 contas:
// registra casualStats + recentMatches. Nao mexe em pontos/moedas.
function recordCasualMatch(room, score, reason, forfeitSide) { // v3.21 desistir321
  if (room.ranked || room._casualRecorded) return;
  const [a, b] = room.players;
  if (!a || !b || !a.accountId || !b.accountId ||
      a.accountId === b.accountId) return;
  const pa = rankedDb.players[a.accountId];
  const pb = rankedDb.players[b.accountId];
  if (!pa || !pb) return;
  room._casualRecorded = true;
  const at = Date.now();
  const matchId = 'c_' + room.id + '_' + at.toString(36);
  const players = [pa, pb], clients = [a, b];
  for (let i = 0; i < 2; i++) {
    const p = players[i], opp = players[1 - i];
    const result = forfeitSide != null
      ? (i === forfeitSide ? 'loss' : 'win') // v3.21 desistir321
      : score[i] === score[1 - i] ? 'draw'
      : score[i] > score[1 - i] ? 'win' : 'loss';
    normalizePlayer(p);
    const cs = p.casualStats;
    if (result === 'win') { cs.w++; cs.streak = cs.streak > 0 ? cs.streak + 1 : 1; }
    else if (result === 'loss') { cs.l++; cs.streak = cs.streak < 0 ? cs.streak - 1 : -1; }
    else { cs.d++; cs.streak = 0; }
    cs.bestStreak = Math.max(cs.bestStreak, cs.streak);
    cs.gf += score[i]; cs.ga += score[1 - i];
    pushRecentMatch(p, { matchId, mode: 'online', oppId: opp.id,
      oppName: clients[1 - i].name || opp.name,
      oppRankName: rankNameFor(opp.points),
      oppSkin: (room.matchSkins406 &&
        room.matchSkins406[1 - i]) || opp.equippedSkin || null,
      score: [score[i], score[1 - i]], result, at, delta: 0 });
  }
  saveRankedDb();
}
// Fim/abandono confirmado: grava pending + save, aplica, save.
function finalizeRankedMatch(room, score, reason, goalEvents, abandonSide) {
  if (!room.ranked || room.ranked.processed) return;
  room.ranked.processed = true;
  const matchId = room.ranked.matchId;
  if (!rankedDb.matches[matchId]) {
    rankedDb.matches[matchId] = { matchId, status: 'pending',
      ids: room.ranked.ids.slice(), score: score.slice(), reason,
      at: Date.now(), goalEvents: goalEvents || [],
      ranksAtStart: room.ranked.ranksAtStart,
      skinsAtStart: room.ranked.skinsAtStart || [null, null],
      namesAtStart: room.ranked.namesAtStart,
      abandonSide: abandonSide == null ? null : abandonSide };
    saveRankedDb(); // v2.27 CRITICO: pending sincrono pre-apply
  }
  applyRankedMatch(matchId);
}
// Boot: partida pending (servidor caiu entre gravar e aplicar)
// e aplicada uma unica vez. Sem fim/abandono confirmado, nada
// e inventado: partida em andamento na queda nao gera vencedor.
function recoverPendingRanked() {
  let n = 0;
  for (const rec of Object.values(rankedDb.matches))
    if (rec.status === 'pending' && applyRankedMatch(rec.matchId)) n++;
  if (n) console.log('ranqueado: partidas pending recuperadas:', n);
  verifyIntegrity();
  if (!lastIntegrity.ok) saveRankedDb(); // persiste a flag
  console.log('ranqueado: jogadores=' + Object.keys(rankedDb.players).length +
    ' integridade=' + (lastIntegrity.ok ? 'ok' : 'DIVERGENCIA') +
    ' google=' + (GOOGLE_CONFIGURED ? 'configurado' : 'desligado (falta GOOGLE_CLIENT_SECRET no ambiente)'));
}
// ---------- Fila / matchmaking ----------
const rankQueue = new Map(); // accountId -> {accountId, client, joinedAt, lastNotifyAt, expiresAt}
// v2.04 estimativa honesta: media movel das ultimas esperas
// reais ate parear (os dois lados). Sem dados = null, nunca
// numero inventado. Memoria do processo (zera no restart).
const recentQueueWaits = [];
function queueEstimateMs() {
  if (!recentQueueWaits.length) return null;
  const sum = recentQueueWaits.reduce((t, v) => t + v, 0);
  return Math.round(sum / recentQueueWaits.length);
}
function queueRangeForWait(waitSec) {
  return null; // v2.73: matchmaking ranqueado TOTALMENTE ABERTO
  // (ordem do Lucas): qualquer elo/pontuacao pareia com qualquer
  // um, sem faixa. Pontos +15/-15 (pontos15v383).
}
function sendQueueState(client, state, message, entry) {
  const now = Date.now();
  const waitedMs = entry ? Math.max(0, now - entry.joinedAt) : 0;
  const waitSec = Math.floor(waitedMs / 1000);
  wsSend(client.socket, { t: 'rank_queue_state', state, message,
    waitSec, range: queueRangeForWait(waitSec),
    queueSize: rankQueue.size, waitedMs, // v2.04
    estimateMs: queueEstimateMs(),
    expiresAt: entry ? entry.expiresAt : null });
}
function removeFromQueue(client, notifyCancelled) {
  if (!client.accountId) return;
  const entry = rankQueue.get(client.accountId);
  if (entry && entry.client === client) {
    rankQueue.delete(client.accountId);
    if (notifyCancelled)
      sendQueueState(client, 'cancelled', 'Busca cancelada.', entry);
  }
}
function pairRankedPlayers(entryA, entryB) {
  // v3.05: lado totalmente aleatorio e equilibrado (50/50) na
  // ranqueada — quem entrou primeiro na fila nao fica mais sempre
  // de azul (lado 0). O sorteio troca a ordem antes de montar a
  // sala, entao players/ids/pontos/skins seguem alinhados por lado.
  if (crypto.randomInt(2) === 1) { const t = entryA; entryA = entryB; entryB = t; }
  const pairedAt = Date.now(); // v2.04: espera real p/ estimativa
  for (const e of [entryA, entryB]) {
    recentQueueWaits.push(Math.max(0, pairedAt - e.joinedAt));
    if (recentQueueWaits.length > 20) recentQueueWaits.shift();
  }
  rankQueue.delete(entryA.accountId);
  rankQueue.delete(entryB.accountId);
  const a = entryA.client, b = entryB.client;
  const pa = rankedDb.players[entryA.accountId];
  const pb = rankedDb.players[entryB.accountId];
  sendQueueState(a, 'found', 'Adversário encontrado!', entryA);
  sendQueueState(b, 'found', 'Adversário encontrado!', entryB);
  sendQueueState(a, 'preparing', 'Preparando a partida...', entryA);
  sendQueueState(b, 'preparing', 'Preparando a partida...', entryB);
  let matchId;
  do { matchId = 'm_' + crypto.randomBytes(9).toString('base64url'); }
  while (rankedDb.matches[matchId]);
  const room = {
    id: 'r' + (++roomSeq) + Date.now().toString(36),
    code: genCode(), visibility: 'ranked', // fora da lista publica
    name: 'Partida Ranqueada', players: [a, b],
    match: null, closed: false,
    createdAt: Date.now(), lastActivity: Date.now(),
    ranked: { matchId, ids: [pa.id, pb.id], processed: false,
      ranksAtStart: [rankNameFor(pa.points), rankNameFor(pb.points)],
      pointsAtStart: [pa.points, pb.points],
      skinsAtStart: [pa.equippedSkin || null, pb.equippedSkin || null],
      namesAtStart: [pa.name, pb.name] },
  };
  rooms.set(room.id, room);
  a.room = room; b.room = room;
  console.log('ranqueada pareada:', pa.name, '(' + pa.points + ') x',
    pb.name, '(' + pb.points + ')', matchId);
  startRoomMatch(room); // inicio automatico, matched com ranked:true
}
setInterval(() => {
  const now = Date.now();
  for (const [accountId, entry] of [...rankQueue]) {
    const c = entry.client;
    if (c.gone || c.accountId !== accountId || c.room || c.match ||
        !rankedDb.players[accountId]) {
      rankQueue.delete(accountId);
      continue;
    }
    if (now >= entry.expiresAt) { // v2.04 timeout de fila (5 min)
      rankQueue.delete(accountId);
      sendQueueState(c, 'expired',
        'A busca expirou sem encontrar adversário. ' +
        'Toque em procurar de novo quando quiser.', entry);
      continue;
    }
    if (now - entry.lastNotifyAt >= 5000) { // waitSec/range atualizados
      entry.lastNotifyAt = now;
      sendQueueState(c, 'searching', 'Procurando adversário...', entry);
    }
  }
  const entries = [...rankQueue.values()]
    .sort((x, y) => x.joinedAt - y.joinedAt);
  const used = new Set();
  for (const entry of entries) {
    if (used.has(entry.accountId)) continue;
    const me = rankedDb.players[entry.accountId];
    let best = null;
    for (const other of entries) {
      if (other === entry || used.has(other.accountId)) continue;
      const opp = rankedDb.players[other.accountId];
      // ABERTO: primeiro da fila pareia com o proximo disponivel,
      // independente de elo/pontos (ninguem preso na fila).
      best = other; break;
    }
    if (best) {
      used.add(entry.accountId); used.add(best.accountId);
      pairRankedPlayers(entry, best);
    }
  }
}, 1000).unref();
// ---------- Google: validacao do ID token (backend) ----------
let jwksCache = { keys: [], fetchedAt: 0, ttlMs: 3600 * 1000 };
function fetchJson(url, options) {
  return new Promise((resolve, reject) => {
    const lib = url.startsWith('https:') ? https : require('http');
    const req = lib.request(url, options || {}, res => {
      let data = '';
      res.on('data', chunk => {
        data += chunk;
        if (data.length > 262144) { req.destroy(); reject(new Error('resposta grande')); }
      });
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(data); } catch (e) { /* nao-JSON */ }
        resolve({ status: res.statusCode, headers: res.headers, json, text: data });
      });
    });
    req.setTimeout(6000, () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    if (options && options.body) req.write(options.body);
    req.end();
  });
}
async function fetchJwks(force) {
  const now = Date.now();
  if (!force && jwksCache.keys.length &&
      now - jwksCache.fetchedAt < jwksCache.ttlMs) return jwksCache.keys;
  const res = await fetchJson(GOOGLE_JWKS_URL);
  if (res.status !== 200 || !res.json || !Array.isArray(res.json.keys))
    throw new Error('JWKS indisponivel');
  let ttlMs = 3600 * 1000;
  const cc = String(res.headers['cache-control'] || '');
  const m = cc.match(/max-age=(\d+)/);
  if (m) ttlMs = Math.min(24 * 3600, Math.max(60, Number(m[1]))) * 1000;
  jwksCache = { keys: res.json.keys, fetchedAt: now, ttlMs };
  return jwksCache.keys;
}
const b64urlJson = s => JSON.parse(Buffer.from(s, 'base64url').toString('utf8'));
// Assinatura RS256 via JWKS (kid), iss, aud, exp, sub obrigatorio.
// Identidade e o sub — nunca so o e-mail.
async function verifyGoogleIdToken(idToken) {
  if (!GOOGLE_CONFIGURED) throw new Error('google_not_configured');
  if (typeof idToken !== 'string' || idToken.length > 8192)
    throw new Error('token invalido');
  const parts = idToken.split('.');
  if (parts.length !== 3) throw new Error('token invalido');
  const header = b64urlJson(parts[0]);
  const claims = b64urlJson(parts[1]);
  if (header.alg !== 'RS256' || !header.kid) throw new Error('alg/kid invalido');
  let keys = await fetchJwks(false);
  let jwk = keys.find(k => k.kid === header.kid);
  if (!jwk) { keys = await fetchJwks(true); jwk = keys.find(k => k.kid === header.kid); }
  if (!jwk) throw new Error('kid desconhecido');
  const key = crypto.createPublicKey({ key: jwk, format: 'jwk' });
  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(parts[0] + '.' + parts[1]);
  if (!verifier.verify(key, Buffer.from(parts[2], 'base64url')))
    throw new Error('assinatura invalida');
  if (claims.iss !== 'accounts.google.com' &&
      claims.iss !== 'https://accounts.google.com')
    throw new Error('iss invalido');
  if (claims.aud !== GOOGLE_CLIENT_ID) throw new Error('aud invalido');
  if (!claims.exp || claims.exp * 1000 <= Date.now())
    throw new Error('token expirado');
  if (!claims.sub || typeof claims.sub !== 'string')
    throw new Error('sub ausente');
  const emailVerified = claims.email_verified === true ||
    claims.email_verified === 'true';
  return { sub: claims.sub, name: claims.name || '',
    email: typeof claims.email === 'string' ? claims.email : null,
    emailVerified };
}
// Resolve conta pelo sub (v3.50, regra simples do Lucas):
// e-mail ja vinculado entra DIRETO na conta dele, mesmo se o
// aparelho tinha outra conta local/temporaria autenticada (ex.:
// depois de limpar os dados). E-mail sem conta vincula a conta
// atual sem Google (preserva progresso) ou cria uma nova.
// Nunca mescla progresso de contas diferentes.
function resolveGoogleAccount(google, linkPlayer) {
  const existingId = googleSubIndex.get(google.sub);
  const existing = existingId ? rankedDb.players[existingId] : null;
  if (existing) {
    if (google.emailVerified) {
      existing.emailVerified = true;
      existing.email = google.email;
      saveRankedDb();
    }
    return { player: existing, created: false,
             switched: !linkPlayer || linkPlayer.id !== existing.id };
  }
  if (existingId) googleSubIndex.delete(google.sub); // indice orfao
  if (linkPlayer && !linkPlayer.googleSub) {
    linkPlayer.googleSub = google.sub;
    googleSubIndex.set(google.sub, linkPlayer.id);
    if (google.emailVerified) {
      linkPlayer.emailVerified = true;
      linkPlayer.email = google.email;
    }
    saveRankedDb();
    return { player: linkPlayer, linked: true };
  }
  const created = createAccount(sanitizeGoogleName(google.name), google);
  return { player: created.player, created: true,
           recoveryCode: created.recoveryCode };
}
// Codigos temporarios em memoria (hash guardado, uso unico):
// state do OAuth, link de vinculo e codigo p/ digitar no jogo.
// Reinicio do servidor invalida fluxos pendentes (10 min) — o
// jogador so refaz o login; nenhuma conta e afetada.
const googleStates = new Map();     // state -> {expiresAt, linkAccountId, redirectUri}
const googleLinkCodes = new Map();  // hash -> {accountId, expiresAt}
const googleLoginCodes = new Map(); // hash -> {accountId, expiresAt}
const googlePolls = new Map(); // v3.45 hash -> {accountId,error,expiresAt,linkAccountId}
function pruneGoogleMaps() {
  const now = Date.now();
  for (const map of [googleStates, googleLinkCodes, googleLoginCodes, googlePolls])
    for (const [k, v] of map) if (v.expiresAt < now) map.delete(k);
}
function newShortCode(len) {
  const chars = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < len; i++) out += chars[crypto.randomInt(chars.length)];
  return out;
}
function serverOrigin(req) {
  // PUBLIC_ORIGIN (env) manda: o redirect_uri enviado ao Google
  // tem que ser EXATAMENTE o cadastrado na credencial
  // (https://<dominio-publico>/auth/google/callback). Sem ela,
  // usa os headers de proxy da Guara (x-forwarded-proto/host)
  // p/ nao gerar http:// nem host interno (mismatch no Google).
  const pub = String(process.env.PUBLIC_ORIGIN || '').trim().replace(/\/+$/, '');
  if (pub) return pub;
  const proto = String(req.headers['x-forwarded-proto'] || 'http')
    .split(',')[0].trim();
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || 'localhost');
  return proto + '://' + host;
}
function googlePage(res, status, title, bodyHtml) {
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end('<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>X1 ARENA — ' + title + '</title><style>' +
    'body{margin:0;font-family:Arial,sans-serif;background:#0b1226;color:#fff;' +
    'display:flex;min-height:100vh;align-items:center;justify-content:center}' +
    '.card{max-width:420px;margin:16px;padding:28px;border-radius:16px;' +
    'background:#131c3a;border:1px solid #2b3a6e;text-align:center}' +
    'h1{margin:0 0 4px;font-size:30px;letter-spacing:1px}' +
    'h1 .x{color:#c0c8dc}h1 .a{color:#ffb020}' +
    '.code{font-size:40px;font-weight:bold;letter-spacing:6px;color:#ffb020;' +
    'background:#0b1226;border:2px dashed #ffb020;border-radius:12px;' +
    'padding:14px;margin:18px 0;font-family:monospace}' +
    'p{color:#c0c8dc;line-height:1.5}</style></head><body><div class="card">' +
    '<h1><span class="x">X1</span> <span class="a">ARENA</span></h1>' +
    bodyHtml + '</div></body></html>');
}
function handleGoogleStart(req, res, url) {
  if (!GOOGLE_CONFIGURED)
    return googlePage(res, 503, 'Login Google',
      '<p>O login com Google ainda não foi configurado neste servidor.</p>' +
      '<p>Volte ao jogo e entre com sua conta normalmente.</p>');
  pruneGoogleMaps();
  let linkAccountId = null, pollHash = null;
  const poll = url.searchParams.get('poll');
  if (poll) {
    pollHash = sha256Hex(poll);
    const pe = googlePolls.get(pollHash);
    if (!pe || pe.expiresAt < Date.now() || pe.accountId || pe.error)
      return googlePage(res, 400, 'Login Google',
        '<p>Este login expirou. Volte ao X1 ARENA e toque de novo.</p>');
    linkAccountId = pe.linkAccountId || null;
  }
  const link = url.searchParams.get('link');
  if (link) {
    const entry = googleLinkCodes.get(sha256Hex(link));
    if (!entry || entry.expiresAt < Date.now() ||
        !rankedDb.players[entry.accountId])
      return googlePage(res, 400, 'Vínculo Google',
        '<p>Este link de vínculo expirou ou é inválido.</p>' +
        '<p>Volte ao X1 ARENA e gere um novo link.</p>');
    linkAccountId = entry.accountId;
  }
  const state = crypto.randomBytes(24).toString('base64url');
  const redirectUri = serverOrigin(req) + '/auth/google/callback';
  googleStates.set(state, { expiresAt: Date.now() + 10 * 60 * 1000,
    linkAccountId, linkHash: link ? sha256Hex(link) : null, pollHash, redirectUri });
  const params = new URLSearchParams({
    client_id: GOOGLE_CLIENT_ID, redirect_uri: redirectUri,
    response_type: 'code', scope: 'openid email profile',
    state, prompt: 'select_account',
  });
  res.writeHead(302, { Location:
    'https://accounts.google.com/o/oauth2/v2/auth?' + params.toString() });
  res.end();
}
async function handleGoogleCallback(req, res, url) {
  if (!GOOGLE_CONFIGURED)
    return googlePage(res, 503, 'Login Google',
      '<p>O login com Google ainda não foi configurado neste servidor.</p>');
  pruneGoogleMaps();
  const state = url.searchParams.get('state') || '';
  const code = url.searchParams.get('code') || '';
  const entry = googleStates.get(state);
  googleStates.delete(state); // state de uso unico
  if (!entry || entry.expiresAt < Date.now() || !code)
    return googlePage(res, 400, 'Login Google',
      '<p>Este link de login expirou ou é inválido.</p>' +
      '<p>Volte ao X1 ARENA e tente de novo.</p>');
  let google;
  try {
    const body = new URLSearchParams({
      code, client_id: GOOGLE_CLIENT_ID,
      client_secret: GOOGLE_CLIENT_SECRET, // so no servidor
      redirect_uri: entry.redirectUri, grant_type: 'authorization_code',
    }).toString();
    const tokenRes = await fetchJson(GOOGLE_TOKEN_URL, { method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded',
                 'Content-Length': Buffer.byteLength(body) }, body });
    if (tokenRes.status !== 200 || !tokenRes.json || !tokenRes.json.id_token)
      throw new Error('troca de codigo falhou');
    google = await verifyGoogleIdToken(tokenRes.json.id_token);
  } catch (e) {
    console.error('google callback:', e.message);
    return googlePage(res, 502, 'Login Google',
      '<p>Não foi possível confirmar seu login com o Google agora.</p>' +
      '<p>Volte ao X1 ARENA e tente de novo em instantes.</p>');
  }
  const linkPlayer = entry.linkAccountId
    ? rankedDb.players[entry.linkAccountId] : null;
  if (entry.linkAccountId && !linkPlayer)
    return googlePage(res, 400, 'Vínculo Google',
      '<p>A conta do jogo deste vínculo não existe mais.</p>');
  const resolved = resolveGoogleAccount(google, linkPlayer);
  if (resolved.error)
    return googlePage(res, 409, 'Vínculo Google',
      '<p>' + resolved.message + '</p><p>Volte ao X1 ARENA.</p>');
  if (entry.linkHash) googleLinkCodes.delete(entry.linkHash);
  if (entry.pollHash) {
    const pe = googlePolls.get(entry.pollHash);
    if (pe) { pe.accountId = resolved.player.id; pe.expiresAt = Date.now() + 2*60*1000; }
    return googlePage(res, 200, 'Login confirmado',
      '<p>Login confirmado, <b>' + resolved.player.name.replace(/[<>&]/g, '') +
      '</b>!</p><p>Voltando ao X1 ARENA…</p>' +
      '<p><a href="x1arena://login" style="display:inline-block;padding:14px 26px;border-radius:999px;background:#ffb020;color:#111;font-weight:bold;text-decoration:none">VOLTAR AO JOGO</a></p>' +
      '<script>setTimeout(function(){location.href="x1arena://login";},700);</script>');
  }
  const loginCode = newShortCode(8);
  googleLoginCodes.set(sha256Hex(loginCode),
    { accountId: resolved.player.id, expiresAt: Date.now() + 10 * 60 * 1000 });
  const shown = loginCode.slice(0, 4) + '-' + loginCode.slice(4);
  return googlePage(res, 200, 'Login confirmado',
    '<p>Login confirmado, <b>' + resolved.player.name.replace(/[<>&]/g, '') +
    '</b>!</p><p>Digite este código no X1 ARENA para entrar:</p>' +
    '<div class="code">' + shown + '</div>' +
    '<p>Vale por 10 minutos e só pode ser usado uma vez. ' +
    'Não compartilhe com ninguém.</p>');
}
// ---------- Protocolo ranqueado (WebSocket) ----------
function rankError(client, code, message) {
  wsSend(client.socket, { t: 'rank_error', code, message });
}
function rankRateLimited(client) { // 30/min por conexao (rank_*)
  const now = Date.now();
  client.rankTokens = Math.min(30,
    (client.rankTokens == null ? 30 : client.rankTokens) +
    (now - (client.rankTokensAt || now)) * 0.0005);
  client.rankTokensAt = now;
  if (client.rankTokens < 1) return true;
  client.rankTokens -= 1;
  return false;
}
function googleRateLimited(client) { // 10/min por conexao (Google/codigo)
  const now = Date.now();
  client.googleTries = (client.googleTries || []).filter(t => now - t < 60000);
  if (client.googleTries.length >= 10) return true;
  client.googleTries.push(now);
  return false;
}
// Nova conexao assume a conta: a antiga perde o accountId (sem
// duplicar fila/sessao). Fila e vaga em partida ranqueada passam
// p/ a conexao nova (reconexao dentro da graca preserva tudo).
function attachAccount(client, player) {
  for (const other of clients) {
    if (other === client || other.accountId !== player.id) continue;
    other.accountId = null;
    const entry = rankQueue.get(player.id);
    if (entry && entry.client === other) entry.client = client;
    if (other.room && other.room.ranked && other.room.match &&
        other.room.players[other.side] === other) {
      const room = other.room, side = other.side;
      clearTimeout(other.graceTimer); other.graceTimer = null; // v2.27
      other.room = null; other.match = null;
      room.players[side] = client;
      client.room = room; client.side = side; client.match = room.match;
      room.match.clients[side] = client;
      client._resumeRankedRoom = room; // matched apos o rank_auth_ok
    }
  }
  // queda de conexao tira o cliente antigo do set `clients`:
  // a vaga segurada na graca e achada varrendo as salas
  if (!client._resumeRankedRoom && !client.room) {
    for (const room of rooms.values()) {
      if (!room.ranked || !room.match || room.closed) continue;
      const side = room.ranked.ids.indexOf(player.id);
      if (side < 0 || room.players[side] === client) continue;
      const old = room.players[side];
      if (old) { clearTimeout(old.graceTimer); old.graceTimer = null; old.room = null; old.match = null; } // v2.27
      room.players[side] = client;
      client.room = room; client.side = side; client.match = room.match;
      room.match.clients[side] = client;
      client._resumeRankedRoom = room;
      break;
    }
  }
  if (client.accountId && client.accountId !== player.id)
    removeFromQueue(client, false);
  client.accountId = player.id;
  client.name = player.name;
  client.helloed = true; // v2.29: identidade definida p/ chat
}
function sendAuthOk(client, player, extra) {
  // Piso de carteira a cada entrada (token, recuperacao,
  // conta nova, Google e codigo passam todos por aqui).
  if (applyWalletFloor(player)) scheduleSaveRankedDb(); // v2.27 cosmetico coalescido
  wsSend(client.socket, Object.assign({ t: 'rank_auth_ok',
    playerId: player.id, googleEnabled: GOOGLE_CONFIGURED,
    minClientVersion: MIN_CLIENT_VERSION, // v2.04
    profile: profileOf(player) }, extra || {}));
  sendFriends(client, player); // v2.66 badge/lista ao entrar
  for (const fid of player.friends || [])
    pushFriends(rankedDb.players[fid]); // v2.66 online real
  // resultados que chegaram com o jogador offline
  const notices = rankedDb.pendingNotices[player.id] || [];
  if (notices.length) {
    delete rankedDb.pendingNotices[player.id];
    scheduleSaveRankedDb(); // v2.27 cosmetico coalescido
    for (const notice of notices) wsSend(client.socket, notice);
  }
  if (client._resumeRankedRoom) {
    const room = client._resumeRankedRoom;
    client._resumeRankedRoom = null;
    if (room.match && !room.closed) {
      const i = client.side, mp = room.match.players[i];
      const opp = rankedDb.players[room.ranked.ids[1 - i]];
      wsSend(client.socket, { t: 'matched', side: i,
        opponent: room.players[1 - i] ? room.players[1 - i].name : 'Rival',
        roomId: room.id, resumed: true, ranked: true,
        matchId: room.ranked.matchId, koSide: room.match.koSide,
        koLeftMs: room.match.koLeftMs(),
        opponentRankName: room.ranked.ranksAtStart[1 - i],
        opponentPoints: room.ranked.pointsAtStart[1 - i],
        opponentId: room.ranked.ids[1 - i],
        mySkin: (room.matchSkins406 && room.matchSkins406[i]) || null,
        opponentSkin: (room.matchSkins406 &&
            room.matchSkins406[1 - i]) ||
          ((opp && SKIN_CATALOG[opp.equippedSkin])
            ? opp.equippedSkin : null),
        opponentLoadout: Object.assign(
          loadoutOf(room.players[1 - i]),
          { skin: (room.matchSkins406 &&
              room.matchSkins406[1 - i]) || null }),
        ballId: room.match.ballId || null, // v3.33
        trailSide: room.match.trailSide414, // v4.14
        score: room.match.score, timeLeft: +room.match.timeLeft.toFixed(2),
        goldenGoal: room.match.goldenGoal, tick: room.match.tick,
        seqBase: Math.max(mp.ack || 0, mp.lastSeq || 0),
        kickPresses: mp.kickPresses, passPresses: mp.passPresses });
      room.match.broadcastState(true); // reconexao: mesmo tick com ss novo
      sendRoom(room); broadcastRooms();
      // v2.29: reconexao ranqueada recebe o historico do chat
      // da partida; o adversario ve o evento de reconexao.
      chatMatchSystem(room, 'reconnect', client, client);
      sendChatMatchHistory(client, room);
    }
  }
}
// ---------- v2.04: carteira / social ----------
function sendWallet(client, player, reward, extra) {
  const out = Object.assign({ t: 'rank_wallet',
    profile: profileOf(player) }, extra || {});
  if (reward) out.reward = reward;
  wsSend(client.socket, out);
}
// v2.74: XP do nivel vive no cliente (fx1prog); o servidor
// guarda o maior valor ja visto p/ exibir o nivel no perfil
// publico. Monotonico: nunca regride, teto anti-abuso.
function syncPlayerXp(player, msg) {
  const xp = Number(msg && msg.xp);
  if (!player || !Number.isFinite(xp)) return;
  const v = Math.min(10000000, Math.max(0, Math.floor(xp)));
  if (v > (player.xp || 0)) {
    player.xp = v;
    scheduleSaveRankedDb();
  }
}
// v2.74: perfil PUBLICO (clique no ranking). So o que ja e
// visivel no jogo: nome/skin/patente/pontos/posicao/clube/
// nivel/estatisticas/historico recente. Nada de email,
// moedas, diamantes, inventario ou missoes.
function publicProfileOf(target, me) {
  const club = clubOfPlayer(target);
  const st = target.stats || { w: 0, d: 0, l: 0, gf: 0, ga: 0, streak: 0, bestStreak: 0 };
  const cs = target.casualStats || { w: 0, d: 0, l: 0, gf: 0, ga: 0, streak: 0, bestStreak: 0 };
  const pack = x => ({ w: x.w || 0, d: x.d || 0, l: x.l || 0,
    played: (x.w || 0) + (x.d || 0) + (x.l || 0),
    gf: x.gf || 0, ga: x.ga || 0,
    streak: x.streak || 0, bestStreak: x.bestStreak || 0 });
  const recent = (target.recentMatches && target.recentMatches.length
    ? target.recentMatches : (target.history || []))
    .slice().reverse().slice(0, 8)
    .map(h => ({ mode: h.mode || 'ranked', at: h.at || 0,
      result: h.result, score: h.score,
      oppName: h.oppName || 'Adversário',
      oppSkin: h.oppSkin ||
        (rankedDb.players[h.oppId] || {}).equippedSkin || null,
      delta: h.delta || 0 }));
  return {
    id: target.id, name: target.name,
    points: target.points || 0,
    rankName: rankNameFor(target.points || 0),
    position: positionOf(target.id),
    clubName: club ? club.name : null,
    clubShield: club ? club.shield : null,
    equippedSkin: (target.equippedSkin && SKIN_CATALOG[target.equippedSkin])
      ? target.equippedSkin : null,
    banner: (target.equippedCosmetics && target.equippedCosmetics.banner) || 'banner_botafogo',
    friendCode: target.id,
    xp: target.xp || 0,
    stats: pack(st), casualStats: pack(cs),
    recentMatches: recent,
    online: isOnline(target.id),
    isMe: !!(me && me.id === target.id),
    isFriend: !!(me && me.friends.includes(target.id)),
    requestedOut: !!(me &&
      (target.friendRequests || []).includes(me.id)),
    requestedIn: !!(me &&
      (me.friendRequests || []).includes(target.id)),
  };
}
// v2.66: visao publica de um jogador p/ listas de amigos
// (skin equipada, clube e patente reais; sem pais/bandeira).
function friendView(f) {
  const club = clubOfPlayer(f);
  return { id: f.id, name: f.name, points: f.points,
    rankName: rankNameFor(f.points),
    skin: (f.equippedSkin && SKIN_CATALOG[f.equippedSkin])
      ? f.equippedSkin : null,
    clubName: club ? club.name : null,
    online: isOnline(f.id) };
}
function friendsPayload(player) {
  const view = id => rankedDb.players[id]
    ? friendView(rankedDb.players[id]) : null;
  const friends = player.friends.map(view).filter(Boolean)
    .sort((a, b) => (b.online - a.online) ||
      a.name.localeCompare(b.name));
  const requests = (player.friendRequests || []).map(view)
    .filter(Boolean);
  const pendingOut = new Set(Object.values(rankedDb.players)
    .filter(p => (p.friendRequests || []).includes(player.id))
    .map(p => p.id));
  const suggested = (player.recentOpponents || [])
    .filter(r => !player.friends.includes(r.id) &&
      !(player.friendRequests || []).includes(r.id))
    .map(r => { const v = view(r.id);
      if (v) v.requested = pendingOut.has(r.id); return v; })
    .filter(Boolean);
  return { t: 'rank_friends', friends, requests, suggested,
    pendingOut: [...pendingOut] };
}
function sendFriends(client, player) {
  wsSend(client.socket, friendsPayload(player));
}
// v2.66: empurra a lista atualizada p/ todas as conexoes de
// um jogador (badge/pedido/online mudam sem ele pedir).
function pushFriends(player) {
  if (!player) return;
  const payload = friendsPayload(player);
  for (const c of clients)
    if (c.accountId === player.id && !c.gone)
      wsSend(c.socket, payload);
}
function friendNotice(player, kind, fromName) {
  for (const c of clients)
    if (c.accountId === player.id && !c.gone)
      wsSend(c.socket, { t: 'friend_notice', kind, fromName });
}
// v2.66: registra oponente recente dos dois lados (sugeridos)
function recordRecentOpponents(aId, bId) {
  if (!aId || !bId || aId === bId) return;
  const now = Date.now();
  for (const [meId, oppId] of [[aId, bId], [bId, aId]]) {
    const me = rankedDb.players[meId];
    if (!me || !rankedDb.players[oppId]) continue;
    me.recentOpponents = [{ id: oppId, at: now }]
      .concat((me.recentOpponents || [])
        .filter(r => r.id !== oppId)).slice(0, 20);
  }
  scheduleSaveRankedDb();
}
// Jogador autenticado ou erro padrao (null). Todas as mensagens
// novas exigem auth e passam pelo rate-limit rank_* existente.
function requirePlayer(client) {
  const player = client.accountId
    ? rankedDb.players[client.accountId] : null;
  if (!player)
    rankError(client, 'not_authenticated', 'Entre na sua conta primeiro.');
  return player || null;
}
function handleRankAuth(client, msg) {
  // v2.04: versao do cliente guardada na conexao (fila exige
  // >= MIN_CLIENT_VERSION; auth segue p/ versoes antigas)
  client.clientVersion = Number(msg.clientVersion) || 0;
  const existing = msg.playerId ? rankedDb.players[String(msg.playerId)] : null;
  if (existing && msg.token && secretMatches(msg.token, existing.tokenHash)) {
    if (Date.now() - existing.tokenIssuedAt > SESSION_TTL_MS)
      return rankError(client, 'session_expired',
        'Sua sessão expirou. Entre de novo para continuar.');
    syncPlayerXp(existing, msg); // v2.74
    attachAccount(client, existing);
    return sendAuthOk(client, existing);
  }
  if (existing && msg.recoveryCode &&
      secretMatches(msg.recoveryCode, existing.recoveryHash)) {
    // codigo de recuperacao valido: rotaciona token E codigo
    const token = rotateSessionToken(existing);
    const recoveryCode = newRecoveryCode();
    existing.recoveryHash = sha256Hex(recoveryCode);
    saveRankedDb();
    syncPlayerXp(existing, msg); // v2.74
    attachAccount(client, existing);
    return sendAuthOk(client, existing, { token, recoveryCode });
  }
  // sem credencial valida: conta nova (nome obrigatorio e valido)
  const name = validateRankName(msg.name);
  if (!name)
    return rankError(client, 'invalid_name',
      'Nome inválido: use de 2 a 24 caracteres, sem < ou >.');
  const created = createAccount(name, null);
  syncPlayerXp(created.player, msg); // v2.74
  attachAccount(client, created.player);
  return sendAuthOk(client, created.player,
    { token: created.token, recoveryCode: created.recoveryCode });
}
async function handleRankGoogle(client, msg) {
  if (!GOOGLE_CONFIGURED)
    return rankError(client, 'google_not_configured',
      'O login com Google ainda não foi configurado neste servidor.');
  if (googleRateLimited(client))
    return rankError(client, 'google_rate',
      'Muitas tentativas com Google. Espera um pouco.');
  let google;
  try { google = await verifyGoogleIdToken(msg.idToken); }
  catch (e) {
    return rankError(client, 'google_invalid_token',
      'Não foi possível validar seu login com o Google. Tente de novo.');
  }
  const linkPlayer = client.accountId
    ? rankedDb.players[client.accountId] : null;
  const resolved = resolveGoogleAccount(google, linkPlayer);
  if (resolved.error) return rankError(client, resolved.error, resolved.message);
  const token = rotateSessionToken(resolved.player);
  saveRankedDb();
  attachAccount(client, resolved.player);
  const extra = { token };
  if (resolved.recoveryCode) extra.recoveryCode = resolved.recoveryCode;
  sendAuthOk(client, resolved.player, extra);
}
function handleRankMessage(client, msg) {
  if (rankRateLimited(client))
    return rankError(client, 'rate', 'Muitas mensagens. Espera um pouco.');
  // v2.04: qualquer rank_* pode atualizar a versao conhecida
  // (o caminho oficial e o rank_auth; isto cobre Google/codigo)
  if (msg.clientVersion !== undefined)
    client.clientVersion = Number(msg.clientVersion) || 0;
  switch (msg.t) {
    case 'rank_auth': return handleRankAuth(client, msg);
    case 'rank_google': return handleRankGoogle(client, msg);
    case 'rank_google_link_start': {
      if (!GOOGLE_CONFIGURED)
        return rankError(client, 'google_not_configured',
          'O login com Google ainda não foi configurado neste servidor.');
      if (!client.accountId)
        return rankError(client, 'not_authenticated', 'Entre na sua conta primeiro.');
      if (googleRateLimited(client))
        return rankError(client, 'google_rate', 'Muitas tentativas. Espera um pouco.');
      pruneGoogleMaps();
      const linkCode = crypto.randomBytes(18).toString('base64url');
      googleLinkCodes.set(sha256Hex(linkCode),
        { accountId: client.accountId, expiresAt: Date.now() + 10 * 60 * 1000 });
      const origin = client.origin || 'http://localhost';
      return wsSend(client.socket, { t: 'rank_google_link',
        url: origin + '/auth/google/start?link=' + encodeURIComponent(linkCode) });
    }
    case 'rank_google_poll_start': { // v3.45 sem codigo manual
      if (!GOOGLE_CONFIGURED) return rankError(client,'google_not_configured','O login com Google ainda não foi configurado neste servidor.');
      if (msg.link && !client.accountId) return rankError(client,'not_authenticated','Entre na sua conta primeiro.');
      if (googleRateLimited(client)) return rankError(client,'google_rate','Muitas tentativas. Espera um pouco.');
      pruneGoogleMaps();
      const poll = crypto.randomBytes(24).toString('base64url');
      googlePolls.set(sha256Hex(poll), { accountId:null, error:null,
        linkAccountId: msg.link ? client.accountId : null,
        expiresAt: Date.now() + 10*60*1000 });
      const origin = client.origin || serverOrigin({headers:{}});
      return wsSend(client.socket,{t:'rank_google_poll',poll,
        url:origin+'/auth/google/start?poll='+encodeURIComponent(poll)});
    }
    case 'rank_google_poll': {
      pruneGoogleMaps();
      const hash = sha256Hex(String(msg.poll||''));
      const pe = googlePolls.get(hash);
      if (!pe || pe.expiresAt < Date.now())
        return wsSend(client.socket,{t:'rank_google_poll_state',state:'expired'});
      if (!pe.accountId)
        return wsSend(client.socket,{t:'rank_google_poll_state',state:'waiting'});
      googlePolls.delete(hash);
      const player = rankedDb.players[pe.accountId];
      if (!player) return wsSend(client.socket,{t:'rank_google_poll_state',state:'expired'});
      const token = rotateSessionToken(player); saveRankedDb();
      attachAccount(client,player);
      return sendAuthOk(client,player,{token});
    }
    case 'rank_google_code': {
      if (!GOOGLE_CONFIGURED)
        return rankError(client, 'google_not_configured',
          'O login com Google ainda não foi configurado neste servidor.');
      if (googleRateLimited(client))
        return rankError(client, 'google_rate', 'Muitas tentativas. Espera um pouco.');
      pruneGoogleMaps();
      const code = String(msg.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
      const entry = googleLoginCodes.get(sha256Hex(code));
      if (!entry || entry.expiresAt < Date.now() ||
          !rankedDb.players[entry.accountId])
        return rankError(client, 'google_code_invalid',
          'Código inválido, expirado ou já usado. Gere um novo no navegador.');
      googleLoginCodes.delete(sha256Hex(code)); // uso unico
      const player = rankedDb.players[entry.accountId];
      const token = rotateSessionToken(player);
      saveRankedDb();
      attachAccount(client, player);
      return sendAuthOk(client, player, { token });
    }
    case 'rank_logout': {
      if (!client.accountId)
        return rankError(client, 'not_authenticated', 'Você não está conectado.');
      const player = rankedDb.players[client.accountId];
      removeFromQueue(client, false);
      if (player) { rotateSessionToken(player); saveRankedDb(); } // sessoes antigas morrem
      for (const c of clients) if (c.accountId === client.accountId) c.accountId = null;
      client.accountId = null;
      return wsSend(client.socket, { t: 'rank_logged_out' });
    }
    case 'rank_name': {
      if (!client.accountId)
        return rankError(client, 'not_authenticated', 'Entre na sua conta primeiro.');
      const name = validateRankName(msg.name);
      if (!name)
        return rankError(client, 'invalid_name',
          'Nome inválido: use de 2 a 24 caracteres, sem < ou >.');
      const player = rankedDb.players[client.accountId];
      if (player.name === name)
        return wsSend(client.socket,
          { t: 'rank_profile', profile: profileOf(player) });
      // v3.08: so 1 troca apos a criacao; depois nome definitivo
      if ((player.nameChangesUsed || 0) >= 1)
        return rankError(client, 'name_change_used',
          'Você já usou sua única troca de nome.');
      player.name = name;
      player.nameChangesUsed = (player.nameChangesUsed || 0) + 1;
      client.name = name;
      invalidateSortedPlayers(); scheduleSaveRankedDb(); // v2.27 cosmetico coalescido
      return wsSend(client.socket, { t: 'rank_profile', profile: profileOf(player) });
    }
    case 'rank_profile': {
      if (!client.accountId)
        return rankError(client, 'not_authenticated', 'Entre na sua conta primeiro.');
      return wsSend(client.socket, { t: 'rank_profile',
        profile: profileOf(rankedDb.players[client.accountId]) });
    }
    case 'rank_queue': {
      if (!client.accountId)
        return rankError(client, 'not_authenticated', 'Entre na sua conta primeiro.');
      if (msg.action === 'leave') {
        const entry = rankQueue.get(client.accountId);
        if (entry && entry.client === client) {
          rankQueue.delete(client.accountId);
          sendQueueState(client, 'cancelled', 'Busca cancelada.', entry);
        } else sendQueueState(client, 'cancelled', 'Busca cancelada.', null);
        return;
      }
      if (msg.action !== 'join')
        return rankError(client, 'invalid_action', 'Ação de fila inválida.');
      if ((client.clientVersion || 0) < MIN_CLIENT_VERSION) // v2.04
        return rankError(client, 'outdated_client',
          'Atualize o jogo para a versão mais nova para jogar ranqueada.');
      if (rankQueue.has(client.accountId))
        return rankError(client, 'already_in_queue', 'Você já está procurando partida.');
      // sala ranqueada ja encerrada nao bloqueia procurar de novo
      if (client.room && client.room.ranked && !client.room.match)
        leaveRoom(client);
      if (client.match)
        return rankError(client, 'in_match', 'Você já está numa partida.');
      if (client.room)
        return rankError(client, 'in_room', 'Saia da sala atual para procurar partida ranqueada.');
      const joinedAt = Date.now();
      const entry = { accountId: client.accountId, client,
        joinedAt, lastNotifyAt: joinedAt,
        expiresAt: joinedAt + QUEUE_TIMEOUT_MS }; // v2.04
      rankQueue.set(client.accountId, entry);
      sendQueueState(client, 'searching', 'Procurando adversário...', entry);
      return;
    }
    case 'rank_wallet': { // v2.04
      const player = requirePlayer(client);
      if (!player) return;
      return sendWallet(client, player);
    }
    case 'rank_daily_claim': { // semRecompensaDiaria405
      // Lucas removeu a recompensa diaria: nao credita nada.
      // Cliente antigo recebe erro claro e atualiza o jogo.
      const player = requirePlayer(client);
      if (!player) return;
      return rankError(client, 'daily_removed',
        'A recompensa diária foi removida. Ganhe ouro nas ' +
        'Missões do dia!');
    }
    case 'rank_instagram_claim400': { // v4.00 +30💎 1x por conta
      const player = requirePlayer(client);
      if (!player) return;
      if (!player.instagramEvent400 ||
          typeof player.instagramEvent400 !== 'object')
        player.instagramEvent400 = { claimedAt: 0 };
      if (player.instagramEvent400.claimedAt)
        return sendWallet(client, player, null,
          { instagramEvent400: 'already' });
      player.instagramEvent400.claimedAt = Date.now();
      player.diamonds = (player.diamonds || 0) + 30;
      scheduleSaveRankedDb();
      return sendWallet(client, player, { diamonds: 30 },
        { instagramEvent400: 'claimed' });
    }
    case 'rank_ads_reward_claim420': { // v4.20 AdMob +10 ouros
      const player = requirePlayer(client);
      if (!player) return;
      const r = claimAdsReward420(player, msg.reqId);
      if (r.status === 'claimed') scheduleSaveRankedDb();
      return sendWallet(client, player,
        r.coins ? { coins: r.coins } : null,
        { adsReward420: r.status });
    }
    case 'rank_mission_claim': { // v2.04
      const player = requirePlayer(client);
      if (!player) return;
      const def = MISSION_DEFS.find(d => d.id === String(msg.id || ''));
      if (!def)
        return rankError(client, 'mission_unknown', 'Missão desconhecida.');
      const mis = ensureMissionDay(player);
      if (mis.claimed.includes(def.id))
        return rankError(client, 'mission_done',
          'Você já resgatou essa missão hoje.');
      if (mis[def.key] < def.target)
        return rankError(client, 'mission_locked',
          'Missão ainda não concluída.');
      mis.claimed.push(def.id);
      player.coins += def.reward.coins;
      player.diamonds += def.reward.diamonds;
      scheduleSaveRankedDb(); // v2.27 cosmetico coalescido
      return sendWallet(client, player,
        { coins: def.reward.coins, diamonds: def.reward.diamonds });
    }
    case 'rank_buy_skin': { // v3.15 compra NAO equipa (inventario)
      const player = requirePlayer(client);
      if (!player) return;
      const skin = String(msg.skin || '');
      const cost = SKIN_CATALOG[skin];
      if (!cost)
        return rankError(client, 'skin_unknown', 'Skin desconhecida.');
      if (cost.defaultOnly) // v4.04 branca nao esta a venda
        return rankError(client, 'skin_default_only',
          'Essa é a skin padrão da conta, não está à venda.');
      if (cost.master)
        return rankError(client, 'skin_master_only',
          'Essa skin é exclusiva de quem alcança Mestre (2.020 pts).');
      if (cost.achievement) { // v2.11: conquista nao se compra
        const def = ACHIEVEMENT_SKINS.find(d => d.skin === skin);
        return rankError(client, 'skin_achievement_only',
          'Essa skin é de conquista e não está à venda: ' +
          (def ? def.label + '.' : 'complete a conquista para ganhar.'));
      }
      if (player.skinsOwned.includes(skin))
        return rankError(client, 'skin_owned', 'Você já tem essa skin.');
      if (cost.free) { player.skinsOwned.push(skin);
        scheduleSaveRankedDb(); // v3.15 sem equipar automatico
        return sendWallet(client, player, null, { skin }); }
      if (cost.seasonal && !seasonalAvailable())
        return rankError(client, 'skin_seasonal_expired',
          'Essa skin de temporada saiu da loja em 31/01/2027 ' +
          'e não pode mais ser comprada.');
      // v2.11: skin da oferta do dia cobra com -30%; demais, base
      const priced = priceForSkin(skin);
      if (player[priced.currency] < priced.price)
        return rankError(client, 'insufficient',
          priced.currency === 'diamonds'
            ? 'Diamantes insuficientes para essa skin.'
            : 'Moedas insuficientes para essa skin.');
      player[priced.currency] -= priced.price;
      player.skinsOwned.push(skin); // v3.15 sem equipar automatico
      // v2.11 cashback da 1a compra do dia (SP), 1x/dia, em coins
      const today = dayKey();
      let cashback = 0, firstPurchaseBonus = false;
      if (player.shopState.lastFirstPurchaseDay !== today) {
        firstPurchaseBonus = true;
        cashback = cashbackCoinsFor(priced.currency, priced.price);
        player.coins += cashback;
        player.shopState.lastFirstPurchaseDay = today;
      }
      rankedDb.shopAudit.push({ type: 'purchase',
        playerId: player.id, skin, currency: priced.currency,
        basePrice: priced.basePrice, pricePaid: priced.price,
        discountPct: priced.discountPct, cashbackCoins: cashback,
        firstPurchaseBonus, day: today, at: Date.now() });
      scheduleSaveRankedDb(); // v2.27 cosmetico coalescido
      return sendWallet(client, player, null, {
        // info da compra (campos novos; cliente antigo ignora)
        skin, currency: priced.currency, pricePaid: priced.price,
        cashback, // coins creditados (0 se nao era a 1a do dia)
        purchase: { skin, currency: priced.currency,
          basePrice: priced.basePrice, pricePaid: priced.price,
          discountPct: priced.discountPct, cashbackCoins: cashback,
          firstPurchaseBonus } });
    }
    case 'rank_gift_skin': { // v2.11 presente p/ amigo
      const player = requirePlayer(client);
      if (!player) return;
      const skin = String(msg.skin || '');
      const friendId = String(msg.friendId || '');
      const reqId = String(msg.reqId || '').slice(0, 64);
      if (!reqId)
        return rankError(client, 'invalid_req',
          'Presente sem código de confirmação (reqId). Tente de novo.');
      // idempotencia: mesmo reqId do mesmo presenteador nao
      // debita de novo; responde o resultado ja processado
      const done = player.shopState.giftReqs[reqId];
      if (done)
        return wsSend(client.socket, { t: 'rank_gift_ok',
          duplicate: true, reqId, skin: done.skin,
          friendId: done.friendId, pricePaid: done.pricePaid,
          currency: 'diamonds', profile: profileOf(player) });
      const cost = SKIN_CATALOG[skin];
      if (!cost)
        return rankError(client, 'skin_unknown', 'Skin desconhecida.');
      if (cost.master || cost.achievement || !cost.diamonds)
        return rankError(client, 'skin_not_giftable',
          'Só skins de diamantes podem ser presenteadas ' +
          '(conquista, Mestre e skins de moedas não podem).');
      if (cost.seasonal && !seasonalAvailable())
        return rankError(client, 'skin_seasonal_expired',
          'Essa skin de temporada saiu da loja em 31/01/2027 ' +
          'e não pode mais ser presenteada.');
      if (!player.friends.includes(friendId))
        return rankError(client, 'not_friend',
          'Esse jogador não está na sua lista de amigos.');
      const friend = rankedDb.players[friendId];
      if (!friend)
        return rankError(client, 'not_found', 'Jogador não encontrado.');
      if (friend.skinsOwned.includes(skin))
        return rankError(client, 'skin_owned',
          'Seu amigo já tem essa skin.');
      // presente cobra o preco base (sem desconto da oferta e
      // sem cashback de 1a compra)
      if (player.diamonds < cost.diamonds)
        return rankError(client, 'insufficient',
          'Diamantes insuficientes para presentear essa skin.');
      player.diamonds -= cost.diamonds;
      friend.skinsOwned.push(skin); // posse permanente; nao equipa
      const at = Date.now();
      player.shopState.giftReqs[reqId] = { skin, friendId,
        pricePaid: cost.diamonds, at };
      // mantem so os 100 reqIds mais recentes por presenteador
      const reqIds = Object.keys(player.shopState.giftReqs);
      if (reqIds.length > 100) {
        reqIds.sort((a, b) => player.shopState.giftReqs[a].at -
          player.shopState.giftReqs[b].at);
        for (const old of reqIds.slice(0, reqIds.length - 100))
          delete player.shopState.giftReqs[old];
      }
      rankedDb.shopAudit.push({ type: 'gift', fromId: player.id,
        toId: friendId, skin, currency: 'diamonds',
        pricePaid: cost.diamonds, reqId, at });
      scheduleSaveRankedDb(); // v2.27 cosmetico coalescido
      const friendClient = findClientByAccount(friendId);
      if (friendClient) // avisa o amigo online (cliente antigo ignora)
        wsSend(friendClient.socket, { t: 'rank_gift_received',
          skin, fromId: player.id, fromName: player.name,
          profile: profileOf(friend) });
      return wsSend(client.socket, { t: 'rank_gift_ok',
        duplicate: false, reqId, skin, friendId,
        pricePaid: cost.diamonds, currency: 'diamonds',
        profile: profileOf(player) });
    }
    case 'rank_equip_skin': { // v2.04
      const player = requirePlayer(client);
      if (!player) return;
      const skin = String(msg.skin || '');
      if (!SKIN_CATALOG[skin])
        return rankError(client, 'skin_unknown', 'Skin desconhecida.');
      if (!canEquipSkin378(player, skin))
        return rankError(client, 'skin_not_owned',
          'Você ainda não tem essa skin.');
      // v4.06: desequipar volta pra variante da conta
      player.equippedSkin = isDefaultSkin406(skin)
        ? ensureDefaultSkin406(player) : skin;
      scheduleSaveRankedDb(); // v2.27 cosmetico coalescido
      return sendWallet(client, player);
    }
    case 'rank_buy_item': { // v3.15 compra NAO equipa (inventario)
      const player = requirePlayer(client);
      if (!player) return;
      normalizeCosmetics(player);
      const item = String(msg.item || '');
      const cat = COSMETIC_CATALOG[item];
      if (!cat)
        return rankError(client, 'item_unknown', 'Item desconhecido.');
      if (player.cosmeticsOwned.includes(item)) {
        // idempotente: repetir a compra nao debita de novo
        // v3.15: e tambem nao equipa
        scheduleSaveRankedDb(); // v2.27 cosmetico coalescido
        return sendWallet(client, player, null, {
          item, duplicate: true, pricePaid: 0,
          purchase: { item, duplicate: true, pricePaid: 0 } });
      }
      if (cat.master) {
        if ((player.points || 0) < 2020)
          return rankError(client, 'item_master_only',
            'Item exclusivo de quem alcança Mestre (2.020 pts).');
        if (!player.cosmeticsOwned.includes(item))
          player.cosmeticsOwned.push(item); // v3.15 sem equipar
        scheduleSaveRankedDb();
        return sendWallet(client, player, null, { item });
      }
      const priced = cosmeticPrice(item);
      if (!priced)
        return rankError(client, 'item_free',
          'Esse item já vem com a conta.');
      if (player[priced.currency] < priced.price)
        return rankError(client, 'insufficient',
          priced.currency === 'diamonds'
            ? 'Diamantes insuficientes para esse item.'
            : 'Moedas insuficientes para esse item.');
      player[priced.currency] -= priced.price;
      player.cosmeticsOwned.push(item); // v3.15 sem equipar
      const today = dayKey();
      let cashback = 0, firstPurchaseBonus = false;
      if (player.shopState.lastFirstPurchaseDay !== today) {
        firstPurchaseBonus = true;
        cashback = cashbackCoinsFor(priced.currency, priced.price);
        player.coins += cashback;
        player.shopState.lastFirstPurchaseDay = today;
      }
      rankedDb.shopAudit.push({ type: 'purchase_item',
        playerId: player.id, item, itemType: cat.type,
        currency: priced.currency, pricePaid: priced.price,
        cashbackCoins: cashback, firstPurchaseBonus,
        day: today, at: Date.now() });
      scheduleSaveRankedDb(); // v2.27 cosmetico coalescido
      return sendWallet(client, player, null, {
        item, currency: priced.currency, pricePaid: priced.price,
        cashback,
        purchase: { item, currency: priced.currency,
          pricePaid: priced.price, cashbackCoins: cashback,
          firstPurchaseBonus } });
    }
    case 'rank_equip_item': { // v2.12 equipar/desequipar (item null)
      const player = requirePlayer(client);
      if (!player) return;
      normalizeCosmetics(player);
      const type = String(msg.type || '');
      if (!COSMETIC_TYPES.includes(type))
        return rankError(client, 'item_unknown', 'Tipo desconhecido.');
      if (msg.item == null || msg.item === '') {
        player.equippedCosmetics[type] = COSMETIC_DEFAULTS[type];
        scheduleSaveRankedDb(); // v2.27 cosmetico coalescido
        return sendWallet(client, player, null,
          { item: null, itemType: type });
      }
      const item = String(msg.item);
      const cat = COSMETIC_CATALOG[item];
      if (!cat || cat.type !== type)
        return rankError(client, 'item_unknown', 'Item desconhecido.');
      if (cat.master && (player.points || 0) < 2020 &&
          !(MASTER_EMOJI_TRIAL386 && item === 'emoji_mestre'))
        return rankError(client, 'item_master_only',
          'Item exclusivo de quem alcança Mestre (2.020 pts).');
      if (!player.cosmeticsOwned.includes(item) &&
          !(MASTER_EMOJI_TRIAL386 && item === 'emoji_mestre'))
        return rankError(client, 'item_not_owned',
          'Você ainda não tem esse item.');
      player.equippedCosmetics[type] = item;
      scheduleSaveRankedDb(); // v2.27 cosmetico coalescido
      return sendWallet(client, player, null,
        { item, itemType: type });
    }
    case 'rank_toggle_favorite': { // v2.12 favoritos persistentes
      const player = requirePlayer(client);
      if (!player) return;
      normalizeCosmetics(player);
      const key = String(msg.item || '');
      if (!validFavoriteKey(key))
        return rankError(client, 'item_unknown', 'Item desconhecido.');
      const i = player.favorites.indexOf(key);
      if (i >= 0) player.favorites.splice(i, 1);
      else {
        if (player.favorites.length >= 200)
          return rankError(client, 'favorites_full',
            'Limite de favoritos atingido.');
        player.favorites.push(key);
      }
      scheduleSaveRankedDb(); // v2.27 cosmetico coalescido
      return sendWallet(client, player, null,
        { favorite: key, favorited: i < 0 });
    }
    case 'rank_friends': { // v2.04
      const player = requirePlayer(client);
      if (!player) return;
      return sendFriends(client, player);
    }
    case 'rank_public_profile': { // v2.74 clique no ranking
      const player = requirePlayer(client);
      if (!player) return;
      syncPlayerXp(player, msg);
      const id = String(msg.id || '').trim();
      const name = String(msg.name || '').trim();
      let target = id ? rankedDb.players[id] : null;
      if (!target && name) {
        const lower = name.toLowerCase();
        target = Object.values(rankedDb.players)
          .filter(p => p.name.toLowerCase() === lower)
          .sort((a, b) => a.createdAt - b.createdAt)[0] || null;
      }
      if (!target)
        return rankError(client, 'not_found', 'Jogador não encontrado.');
      return wsSend(client.socket, { t: 'rank_public_profile',
        profile: publicProfileOf(target, player) });
    }
    case 'rank_friend_add': { // v2.04: NAO mutuo (so quem adiciona)
      const player = requirePlayer(client);
      if (!player) return;
      const code = String(msg.code || '').trim();
      let target = code ? rankedDb.players[code] : null; // id exato
      if (!target && code) { // ou nome exato (case-insensitive)
        const lower = code.toLowerCase();
        const matches = Object.values(rankedDb.players)
          .filter(p => p.name.toLowerCase() === lower)
          .sort((a, b) => a.createdAt - b.createdAt);
        target = matches[0] || null; // nome repetido: o mais antigo
      }
      if (!target)
        return rankError(client, 'not_found', 'Jogador não encontrado.');
      if (target.id === player.id)
        return rankError(client, 'self', 'Você não pode se adicionar.');
      if (player.friends.includes(target.id))
        return rankError(client, 'already', 'Esse jogador já é seu amigo.');
      // v2.66: se ele ja te pediu, adicionar = aceitar (mutuo)
      if ((player.friendRequests || []).includes(target.id)) {
        player.friendRequests = player.friendRequests
          .filter(id => id !== target.id);
        if (!player.friends.includes(target.id))
          player.friends.push(target.id);
        if (!target.friends.includes(player.id))
          target.friends.push(player.id);
        scheduleSaveRankedDb();
        pushFriends(target);
        friendNotice(target, 'accepted', player.name);
        return sendFriends(client, player);
      }
      if ((target.friendRequests || []).includes(player.id))
        return rankError(client, 'pending',
          'Pedido já enviado. Aguardando ele aceitar.');
      target.friendRequests = target.friendRequests || [];
      target.friendRequests.push(player.id);
      scheduleSaveRankedDb();
      pushFriends(target); // badge sobe na hora p/ ele
      friendNotice(target, 'request', player.name);
      return sendFriends(client, player);
    }
    case 'rank_friend_remove': { // v2.04 (idempotente)
      const player = requirePlayer(client);
      if (!player) return;
      const rid = String(msg.id || '');
      player.friends = player.friends.filter(id => id !== rid);
      const other = rankedDb.players[rid]; // v2.66 mutuo
      if (other) {
        other.friends = other.friends.filter(id => id !== player.id);
        pushFriends(other);
      }
      scheduleSaveRankedDb();
      return sendFriends(client, player);
    }
    case 'rank_friend_accept': { // v2.66
      const player = requirePlayer(client);
      if (!player) return;
      const id = String(msg.id || '');
      const target = rankedDb.players[id];
      if (!target || !(player.friendRequests || []).includes(id))
        return rankError(client, 'not_found',
          'Esse pedido não existe mais.');
      player.friendRequests = player.friendRequests
        .filter(x => x !== id);
      if (!player.friends.includes(id)) player.friends.push(id);
      if (!target.friends.includes(player.id))
        target.friends.push(player.id);
      scheduleSaveRankedDb();
      pushFriends(target);
      friendNotice(target, 'accepted', player.name);
      return sendFriends(client, player);
    }
    case 'rank_friend_reject': { // v2.66
      const player = requirePlayer(client);
      if (!player) return;
      const id = String(msg.id || '');
      player.friendRequests = (player.friendRequests || [])
        .filter(x => x !== id);
      scheduleSaveRankedDb();
      if (rankedDb.players[id]) pushFriends(rankedDb.players[id]);
      return sendFriends(client, player);
    }
    case 'friend_invite': { // v3.24 convite interno, sem tela de sala
      const player = requirePlayer(client);
      if (!player) return;
      const target = rankedDb.players[String(msg.id || '')];
      if (!target)
        return rankError(client, 'not_found', 'Jogador não encontrado.');
      // v2.74: convite liberado p/ qualquer jogador online
      // (botao Invite no perfil publico do ranking); offline
      // e em-partida seguem barrando abaixo.
      if (target.id === player.id)
        return rankError(client, 'self',
          'Você não pode se convidar.');
      const targetClient = [...clients].find(c =>
        c.accountId === target.id && !c.gone);
      if (!targetClient)
        return rankError(client, 'offline',
          target.name + ' está offline agora.');
      if (targetClient.match)
        return rankError(client, 'in_match',
          target.name + ' já está em partida.');
      // reaproveita convite esperando ou cria um novo (interno)
      if (!client.room) createRoom(client, 'invite');
      const room = client.room;
      if (!room || room.visibility !== 'invite' || room.match ||
          room.players[1])
        return rankError(client, 'room_busy',
          'Você já está numa partida ou convite.');
      wsSend(targetClient.socket, { t: 'friend_invite',
        fromName: player.name, code: room.code });
      return wsSend(client.socket, { t: 'friend_invite_sent',
        toName: target.name });
    }
    case 'rank_delete_account': { // v2.04 exclusao definitiva
      const player = requirePlayer(client);
      if (!player) return;
      if (msg.confirm !== 'EXCLUIR')
        return rankError(client, 'invalid_confirm',
          'Confirme a exclusão para apagar sua conta.');
      const id = player.id;
      rankQueue.delete(id);
      // partida/sala ativa: sai antes (ranqueada vira abandono
      // pela regra existente, com o jogador ainda presente p/
      // processar; casual so libera a sala)
      for (const c of [...clients])
        if (c.accountId === id && c.room) leaveRoom(c);
      removePlayerFromClub(player); // v2.50 sem membro fantasma
      delete rankedDb.players[id];
      delete rankedDb.pendingNotices[id];
      if (player.googleSub) googleSubIndex.delete(player.googleSub);
      for (const other of Object.values(rankedDb.players)) {
        other.friends = other.friends.filter(f => f !== id);
        other.friendRequests = (other.friendRequests || [])
          .filter(f => f !== id); // v2.66
        other.recentOpponents = (other.recentOpponents || [])
          .filter(r => r.id !== id); // v2.66
      }
      // auditoria/partidas antigas ficam como registro minimo
      // (sem o jogador, nao expoem perfil nem permitem login)
      for (const c of clients) if (c.accountId === id) c.accountId = null;
      invalidateSortedPlayers(); // v2.27
      saveRankedDb(); // v2.27 CRITICO: exclusao definitiva sincrona
      console.log('ranqueado: conta excluida pelo jogador', id);
      return wsSend(client.socket, { t: 'rank_account_deleted' });
    }
    case 'ranking_v250': { // v2.50 ranking global players/clubs/goals
      const player = requirePlayer(client);
      if (!player) return;
      const category = String(msg.category || '');
      if (!['players', 'clubs', 'goals'].includes(category))
        return rankError(client, 'invalid_category',
          'Categoria de ranking inválida.');
      const offRaw = Number(msg.offset);
      const offset = Number.isFinite(offRaw)
        ? Math.max(0, Math.floor(offRaw)) : 0;
      const limRaw = Number(msg.limit);
      const limit = (msg.limit !== undefined && msg.limit !== null &&
          Number.isFinite(limRaw))
        ? Math.min(50, Math.max(1, Math.floor(limRaw))) : 50;
      return wsSend(client.socket,
        rankingV250Payload(category, offset, limit, player));
    }
    case 'club_create': case 'club_join': case 'club_leave': { // v2.50
      const player = client.accountId
        ? rankedDb.players[client.accountId] : null;
      if (!player)
        return wsSend(client.socket, { t: 'club_result', ok: false,
          error: 'Entre na sua conta primeiro.',
          profile: null, club: null });
      const r = msg.t === 'club_create'
        ? createClub(player, msg.name, msg.shield)
        : msg.t === 'club_join' ? joinClub(player, msg.clubId)
        : leaveClub(player);
      return wsSend(client.socket, { t: 'club_result', ok: r.ok,
        error: r.error, profile: profileOf(player),
        // sucesso: clube atual (null apos sair); erro: clube
        // atual do jogador, se tiver um
        club: r.ok && msg.t !== 'club_leave' ? clubView(r.club)
          : r.ok ? null : clubView(clubOfPlayer(player)) });
    }
    case 'rank_leaderboard': {
      const offset = Math.max(0, Math.floor(Number(msg.offset) || 0));
      const limit = Math.min(50, Math.max(1, Math.floor(Number(msg.limit) || 50)));
      const query = String(msg.query || '').slice(0, 24).toLowerCase();
      const sorted = sortedPlayers();
      const filtered = query
        ? sorted.filter(p => p.name.toLowerCase().includes(query)) : sorted;
      const rows = filtered.slice(offset, offset + limit).map(p => ({
        pos: positionOf(p.id), id: p.id, name: p.name, // v2.27 cache
        points: p.points, rankName: rankNameFor(p.points), w: p.stats.w }));
      return wsSend(client.socket, { t: 'rank_leaderboard',
        total: filtered.length, offset, rows,
        myPosition: client.accountId ? positionOf(client.accountId) : null });
    }
    case 'rank_report': {
      if (!client.accountId)
        return rankError(client, 'not_authenticated', 'Entre na sua conta primeiro.');
      const targetId = String(msg.targetId || '');
      if (targetId === client.accountId)
        return rankError(client, 'self_report', 'Você não pode denunciar a si mesmo.');
      if (!rankedDb.players[targetId])
        return rankError(client, 'not_found', 'Jogador não encontrado.');
      const now = Date.now();
      const today = rankedDb.reports.filter(r => r.fromId === client.accountId &&
        now - r.at < 24 * 3600 * 1000).length;
      if (today >= 5)
        return rankError(client, 'report_limit',
          'Limite de denúncias por dia atingido. Obrigado por ajudar.');
      rankedDb.reports.push({
        id: 'rep_' + crypto.randomBytes(6).toString('base64url'),
        fromId: client.accountId, targetId,
        category: String(msg.category || 'other').slice(0, 32),
        description: String(msg.description || '').slice(0, 500),
        matchId: msg.matchId ? String(msg.matchId).slice(0, 64) : null,
        at: now, status: 'open' });
      saveRankedDb(); // v2.27: denuncia e registro de moderacao
      // (integridade, max 5/dia): sincrono, nao coalesce
      return wsSend(client.socket, { t: 'rank_report_ok',
        message: 'Denúncia registrada. Nossa equipe vai analisar.' });
    }
  }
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
// v2.27: broadcastRooms coalescido — dirty-flag + flush no max
// 1x/300ms (primeiro apos idle sai na hora; rajada vira 1 flush
// trailing com o estado final). Payload/frame cacheados entre
// flushes sem mudanca. hello (sendRooms) responde direto, sem
// esperar a janela, reaproveitando o cache se estiver limpo.
const ROOMS_COALESCE_MS = Number(process.env.ROOMS_COALESCE_MS || 300); // env so p/ teste
let roomsDirty = false, roomsTimer = null, roomsLastFlush = 0;
let roomsPayloadCache = null;
function roomsPayload() {
  if (roomsPayloadCache) return roomsPayloadCache;
  const list = [...rooms.values()]
    .filter(() => false) // v3.24: sem lista de salas
    .sort((a, b) => a.createdAt - b.createdAt)
    .map(publicRoomView);
  roomsPayloadCache = Buffer.from(JSON.stringify({ t: 'rooms', rooms: list }));
  return roomsPayloadCache;
}
function flushRooms() {
  if (roomsTimer) { clearTimeout(roomsTimer); roomsTimer = null; }
  if (!roomsDirty) return;
  roomsDirty = false;
  roomsLastFlush = Date.now();
  const frame = wsFrame(roomsPayload()); // frame unico p/ todos
  for (const c of clients) if (!c.gone) wsSendFrame(c.socket, frame, true);
}
function broadcastRooms() {
  roomsDirty = true;
  roomsPayloadCache = null; // estado mudou: payload remontado no flush
  if (roomsTimer) return; // ja ha flush agendado: coalesce
  const wait = ROOMS_COALESCE_MS - (Date.now() - roomsLastFlush);
  if (wait <= 0) { flushRooms(); return; }
  roomsTimer = setTimeout(flushRooms, wait);
  if (roomsTimer.unref) roomsTimer.unref();
}
function sendRooms(client) { // v1.75: hello responde so a quem pediu
  if (!client.gone) wsSendRaw(client.socket, roomsPayload(), true);
}
function roomView(room, client) {
  const side = room.players.indexOf(client);
  return { id: room.id, visibility: room.visibility,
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
  if (client.room) return roomError(client, 'already_in_room', 'Você já está numa partida ou convite.');
  if (rooms.size >= 200) return roomError(client, 'full', 'Servidor cheio agora. Tenta de novo em instantes.');
  const room = {
    id: 'r' + (++roomSeq) + Date.now().toString(36),
    code: genCode(),
    visibility: 'invite', // v3.24: so convite interno
    name: 'Sala de ' + client.name,
    players: [client, null],
    match: null, closed: false,
    createdAt: Date.now(), lastActivity: Date.now(),
  };
  rooms.set(room.id, room);
  client.room = room; client.side = 0;
  chatMatchSystem(room, 'join', client, client); // v2.29
  console.log('sala criada:', room.visibility, room.code, 'por', client.name, '| salas:', rooms.size);
  sendRoom(room); broadcastRooms();
  sendChatMatchHistory(client, room); // v2.29
}
function joinRoom(client, room, viaCode) {
  if (client.room) return roomError(client, 'already_in_room', 'Você já está numa partida ou convite.');
  if (!room || room.closed)
    return roomError(client, 'not_found', 'Esse convite não existe mais.');
  // reconexao: vaga segurada de quem caiu (mesmo nome) volta
  // p/ a sala — inclusive no meio da partida
  for (let i = 0; i < 2; i++) {
    const p = room.players[i];
    if (p && p.gone && p.name === client.name) {
      clearTimeout(p.graceTimer); p.graceTimer = null; // v2.27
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
          opponentSkin: loadoutOf(room.players[1 - i]).skin,
          opponentLoadout: loadoutOf(room.players[1 - i]),
        ballId: room.match.ballId || null, // v3.33
          trailSide: room.match.trailSide414, // v4.14
          roomId: room.id, resumed: true, koSide: room.match.koSide,
          koLeftMs: room.match.koLeftMs(),
          ...(room.ranked ? { ranked: true, matchId: room.ranked.matchId,
            opponentRankName: room.ranked.ranksAtStart[1 - i],
            opponentPoints: room.ranked.pointsAtStart[1 - i],
            opponentId: room.ranked.ids[1 - i] } : {}),
          score: room.match.score, timeLeft: +room.match.timeLeft.toFixed(2),
          goldenGoal: room.match.goldenGoal, tick: room.match.tick,
          // v1.98: seqBase = max(ack, lastSeq) — o cliente
          // restaura seq a partir daqui e inputs com seq <=
          // lastSeq sao descartados; com seqBase=ack<lastSeq os
          // primeiros inputs da retomada eram jogados fora.
          seqBase: Math.max(mp.ack || 0, mp.lastSeq || 0),
          kickPresses: mp.kickPresses,
          passPresses: mp.passPresses });
        room.match.broadcastState(true); // reconexao: mesmo tick com ss novo
      }
      touch(room);
      console.log(client.name, 'reconectou na sala', room.code);
      sendRoom(room); broadcastRooms();
      chatMatchSystem(room, 'reconnect', client, client); // v2.29
      sendChatMatchHistory(client, room);
      return;
    }
  }
  if (room.visibility === 'ranked') // v2.02: ranqueada so pela fila
    return roomError(client, 'not_found', 'Esse convite não existe mais.');
  if (room.match)
    return roomError(client, 'playing', 'Essa partida já começou.');
  if (room.players[0] && room.players[1])
    return roomError(client, 'full', 'Essa partida já está cheia (2/2).');
  // vaga: lado 1 normalmente; se o anfitriao saiu e a sala ficou
  // com o convidado, quem entra vira o novo anfitriao (lado 0)
  const side = room.players[0] ? 1 : 0;
  room.players[side] = client;
  client.room = room; client.side = side;
  touch(room);
  console.log(client.name, 'entrou na sala', room.code, '| jogadores:',
              room.players.filter(Boolean).length + '/2');
  chatMatchSystem(room, 'join', client, client); // v2.29
  sendChatMatchHistory(client, room);
  // v3.24 semSalas324 (Lucas): convite aceito = entra DIRETO
  // na partida/contagem, sem tela de sala nem codigo.
  if (room.visibility === 'invite' && room.players[0] &&
      room.players[1] && !room.match &&
      !room.players[0].gone && !room.players[1].gone) {
    startRoomMatch(room);
    return;
  }
  sendRoom(room); broadcastRooms();
}
// v2.55: loadout cosmetico validado p/ o oponente ver a skin
// real (e bola/rastro/emoji equipados) na partida. So IDs do
// catalogo e possuido/equipped; cliente antigo ignora os campos.
// v3.33 bola ranqueada: visivel pros dois = mais rara entre
// os jogadores (mitica>lendaria>epica>rara>comum). Servidor
// decide a partir do equipado validado (posse + 2020+ Mestre).
const BALL_RARITY333 = { ball_arena: 0, ball_classica: 0,
  ball_futurista: 1, ball_tecnologica: 1, ball_flamejante: 0, // v4.21 comum
  ball_eletrica: 2, ball_espacial: 2, ball_dourada: 3,
  ball_lendaria: 3, ball_cosmica: 4, ball_edicao: 4,
  ball_mestre: 4 };
function rankedBall333(a, b) {
  const ba = loadoutOf(a).ball || 'ball_classica'; // v3.81
  const bb = loadoutOf(b).ball || 'ball_classica';
  return (BALL_RARITY333[bb] || 0) > (BALL_RARITY333[ba] || 0) ? bb : ba;
}
function loadoutOf(client) {
  const pl = client && client.accountId
    ? rankedDb.players[client.accountId] : null;
  if (!pl) return { skin: null, ball: null, trail: null, emoji: null, portal: null }; // v3.32 portal332
  normalizeCosmetics(pl);
  const eq = pl.equippedCosmetics || {};
  const valid = (type, id) => (id && COSMETIC_CATALOG[id] &&
    COSMETIC_CATALOG[id].type === type) ? id : null;
  return {
    skin: (pl.equippedSkin && SKIN_CATALOG[pl.equippedSkin] &&
      canEquipSkin378(pl, pl.equippedSkin)) ? pl.equippedSkin : null,
    ball: valid('ball', eq.ball), trail: valid('trail', eq.trail),
    emoji: valid('emoji', eq.emoji),
    portal: valid('portal', eq.portal) }; // v3.32 portal332
}
const MATCH_EMOJIS = ['😂','🔥','👏','😱','❤️','⚽'];
function handleMatchEmoji(client, msg) {
  const room = client.room;
  if (!room || room.closed || room.players.indexOf(client) < 0) return;
  const emoji = String(msg.emoji || '');
  if (!MATCH_EMOJIS.includes(emoji)) return;
  const now = Date.now();
  if (client._emojiAt && now - client._emojiAt < 1500) return;
  client._emojiAt = now;
  const out = { t: 'match_emoji', roomId: room.id,
    side: room.players.indexOf(client), name: client.name, emoji };
  for (const p of room.players)
    if (p && !p.gone) wsSend(p.socket, out);
}
function startRoomMatch(room) {
  // v4.06: lado aleatorio tambem no casual online (ranqueada
  // ja sorteava no pareamento; revanche sorteia de novo)
  if (!room.ranked && crypto.randomInt(2) === 1)
    room.players.reverse();
  const [a, b] = room.players;
  recordRecentOpponents(a.accountId, b.accountId); // v2.66
  const m = new Match(a, b);
  room.match = m;
  m.onEnd = () => { // v1.75: fim autoritativo libera a sala p/ revanche
    const score = m.score.slice(), goalEvents = m.goalEvents.slice();
    const reason = m.endReason || 'time';
    if (room.match === m) room.match = null;
    for (const p of room.players) if (p && p.match === m) p.match = null;
    touch(room); sendRoom(room); broadcastRooms();
    chatMatchSystem(room, 'match_end', null, null, // v2.29
      'Fim de partida: ' + score[0] + ' x ' + score[1] + '.');
    // v2.02: fim validado processa o resultado ranqueado (1x so)
    if (room.ranked) finalizeRankedMatch(room, score, reason, goalEvents, null);
    else recordCasualMatch(room, score, reason); // v2.68 perfil
  };
  a.match = m; a.side = 0; b.match = m; b.side = 1;
  const rankedExtra = side => room.ranked
    ? { ranked: true, matchId: room.ranked.matchId,
        opponentRankName: room.ranked.ranksAtStart[1 - side],
        opponentPoints: room.ranked.pointsAtStart[1 - side],
        opponentId: room.ranked.ids[1 - side] } : {};
  const loadA = loadoutOf(a), loadB = loadoutOf(b);
  // v4.06: dois sem skin = cores padrao diferentes, nunca iguais
  const [skinA406, skinB406] = matchSkins406(loadA.skin, loadB.skin);
  room.matchSkins406 = [skinA406, skinB406];
  if (room.ranked) room.ranked.skinsAtStart = [skinA406, skinB406];
  loadA.skin = skinA406; loadB.skin = skinB406;
  m.ballId = room.ranked ? rankedBall333(a, b) : null; // v3.33
  wsSend(a.socket, { t: 'matched', side: 0, opponent: b.name, roomId: room.id,
    mySkin: skinA406, opponentSkin: skinB406,
    opponentLoadout: loadB, ballId: m.ballId, trailSide: m.trailSide414, // v4.14
    koSide: m.koSide, koMs: KO_COUNTDOWN_MS, ...rankedExtra(0) });
  wsSend(b.socket, { t: 'matched', side: 1, opponent: a.name, roomId: room.id,
    mySkin: skinB406, opponentSkin: skinA406,
    opponentLoadout: loadA, ballId: m.ballId, trailSide: m.trailSide414, // v4.14
    koSide: m.koSide, koMs: KO_COUNTDOWN_MS, ...rankedExtra(1) });
  touch(room);
  console.log('partida iniciada na sala', room.code + ':', a.name, 'vs', b.name);
  sendRoom(room); broadcastRooms();
  chatMatchSystem(room, 'match_start', null, null, // v2.29
    'Partida começou! Boa sorte aos dois!');
}
function destroyRoom(room, message) {
  if (room.closed) return;
  room.closed = true;
  if (room.match) {
    // v2.02: fechar a sala com partida ranqueada ativa = abandono
    // do anfitriao (lado 0); placar como esta
    if (room.ranked && !room.ranked.processed)
      finalizeRankedMatch(room, room.match.score.slice(), 'abandon',
        room.match.goalEvents.slice(), 0);
    room.match.destroy(); room.match = null;
  }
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
// v3.21 desistir321 (Lucas): desistir no online. Servidor
// valida sala + partida ativa + lado de quem pediu; encerra
// p/ os dois com match_end reason=forfeit. Ranqueada: derrota
// -15 de quem desistiu, vitoria +15 do adversario (mesmo
// finalizeRankedMatch do abandono, idempotente). Casual: sem
// pontos, so registro W/L. Pedido fora de partida = ignorado.
function handleForfeit(client) {
  const room = client.room;
  if (!room || room.closed || !room.match || room.match.ended) return false;
  const side = room.players.indexOf(client);
  if (side < 0 || client.match !== room.match) return false;
  const m = room.match, score = m.score.slice();
  const goalEvents = m.goalEvents.slice();
  m.ended = true; m.endReason = 'forfeit'; m.onEnd = null;
  room.match = null;
  for (const p of room.players) if (p && p.match === m) p.match = null;
  m.destroy();
  for (const p of room.players)
    if (p && !p.gone) wsSend(p.socket, { t: 'match_end', score,
      reason: 'forfeit', forfeitSide: side, goldenGoal: false,
      tick: m.tick, st: Date.now() });
  chatMatchSystem(room, 'match_end', null, null,
    'Fim de partida: ' + score[0] + ' x ' + score[1] +
    ' (desistencia).');
  if (room.ranked) finalizeRankedMatch(room, score, 'forfeit',
    goalEvents, side);
  else recordCasualMatch(room, score, 'forfeit', side);
  touch(room); sendRoom(room); broadcastRooms();
  console.log('desistencia na sala', room.code, 'lado', side,
    room.ranked ? '(ranqueada)' : '(casual)');
  return true;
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
    // v2.02: saida voluntaria ou graca expirada em partida
    // ranqueada ativa = abandono de quem saiu (queda dentro da
    // graca nao chega aqui: so o leaveRoom definitivo processa)
    if (room.ranked && !room.ranked.processed && side >= 0)
      finalizeRankedMatch(room, room.match.score.slice(), 'abandon',
        room.match.goalEvents.slice(), side);
    room.match.destroy(); room.match = null;
    if (other && !other.gone) {
      other.match = null;
      wsSend(other.socket, { t: 'opponent_left', message: reason || 'O adversário saiu da partida.' });
    }
  }
  touch(room);
  const remaining = room.players.filter(Boolean);
  if (!remaining.length) { destroyRoom(room); return; }
  // v2.29: quem fica ve a saida no chat da sala (lado original,
  // antes da promocao de anfitriao abaixo trocar os lados).
  chatMatchSystem(room, 'leave', client, client);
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

// ---------- v2.29: chat global (lobby) + chat da partida ----------
// Auditoria: NAO havia handler de chat neste servidor (so a
// moderacao de nomes v2.04, com maskProfanity pronta "p/ uso
// futuro se houver repasse de chat"). Este bloco e esse repasse,
// sem sistema paralelo: reusa maskProfanity, salas (room.players),
// clients, reconexao/graca e o rate-limit geral da conexao.
// Isolamento (invariante central):
//  - global: envia e recebe SOMENTE quem esta no lobby
//    (!client.room); quem entra numa sala para de receber na hora.
//  - partida: envia e recebe SOMENTE os participantes daquela
//    sala (room.players, aguardando/jogando/revanche); nunca
//    vaza p/ outra sala nem p/ o lobby. Historico vive na sala
//    (room.chat) e morre com ela; reconexao recebe o historico.
// Protocolo aditivo (cliente antigo ignora t desconhecido):
//  cliente -> {t:'chat_global', text}      (so lobby)
//  cliente -> {t:'chat_global_sync'}       (historico+presenca)
//  cliente -> {t:'chat_match', text}       (so participante)
//  cliente -> {t:'chat_match_sync'}        (historico da sala)
//  servidor -> {t:'chat_global', id, ts, name, text, fromId,
//               skin, banner, online} (v3.25 skin/banner equipados)
//  servidor -> {t:'chat_global_history', messages, online, total, maxLen}
//  servidor -> {t:'chat_global_presence', online, total}
//  servidor -> {t:'chat_match', id, ts, roomId, name, side, text,
//               system?, event?}  event: join|leave|disconnect|
//               reconnect|match_start|match_end
//  servidor -> {t:'chat_match_history', roomId, messages, maxLen}
//  servidor -> {t:'chat_error', channel, code, message, retryAfterMs?}
// Nickname e sempre o do servidor (client.name do hello/rank_auth);
// msg.name em chat_* e ignorado (anti-spoof). Historico global e
// da sessao do processo (50 msgs, zera no restart, sem persistir).
const CHAT_MAX_LEN = 200;
const CHAT_HISTORY_MAX = 50;
const CHAT_BURST = 5; // rajada legitima (quickchat "boa!"/"gg")
const CHAT_REFILL_MS = Number(process.env.CHAT_REFILL_MS || 1200); // +1 token/1,2s
const CHAT_DUP_WINDOW_MS = 20000, CHAT_DUP_MAX = 3; // 4a igual em 20s = flood
const lobbyChat = []; // historico global da sessao
let lobbyChatSeq = 0;
function chatError(client, channel, code, message, retryAfterMs) {
  const out = { t: 'chat_error', channel, code, message };
  if (retryAfterMs) out.retryAfterMs = retryAfterMs;
  wsSend(client.socket, out);
}
// Validacao comum: string, sem controle/quebra, espacos colapsados,
// 1..200 chars, palavroes mascarados (filtro v2.04 existente).
// Retorna texto limpo ou null (erro ja enviado ao cliente).
function sanitizeChatText(client, channel, raw) {
  if (typeof raw !== 'string') {
    chatError(client, channel, 'invalid', 'Mensagem inválida.');
    return null;
  }
  const text = raw.replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ').trim();
  if (!text) {
    chatError(client, channel, 'empty', 'Mensagem vazia.');
    return null;
  }
  if (text.length > CHAT_MAX_LEN) {
    chatError(client, channel, 'too_long',
      'Mensagem muito longa (máximo ' + CHAT_MAX_LEN + ' caracteres).');
    return null;
  }
  return maskProfanity(text);
}
// Anti-spam por CONEXAO, balde unico p/ os dois canais (alternar
// global/partida nao dobra o limite): rajada de 5, +1 a cada 1,2s,
// e a 4a mensagem identica em 20s e recusada como flood.
function chatRateOk(client, channel, text) {
  const now = Date.now();
  client.chatRecent = (client.chatRecent || [])
    .filter(e => now - e.at < CHAT_DUP_WINDOW_MS);
  const key = text.toLowerCase();
  if (client.chatRecent.filter(e => e.key === key).length >= CHAT_DUP_MAX) {
    chatError(client, channel, 'duplicate',
      'Você já mandou essa mensagem várias vezes. Espera um pouco.');
    return false;
  }
  client.chatTokens = Math.min(CHAT_BURST,
    (client.chatTokens == null ? CHAT_BURST : client.chatTokens) +
    (now - (client.chatTokensAt || now)) / CHAT_REFILL_MS);
  client.chatTokensAt = now;
  if (client.chatTokens < 1) {
    chatError(client, channel, 'rate_limited',
      'Calma! Você está mandando mensagens rápido demais.',
      Math.ceil((1 - client.chatTokens) * CHAT_REFILL_MS));
    return false;
  }
  client.chatTokens -= 1;
  client.chatRecent.push({ key, at: now });
  if (client.chatRecent.length > 20) client.chatRecent.shift();
  return true;
}
function lobbyOnlineCount() {
  let n = 0;
  for (const c of clients) if (!c.gone && !c.room) n++;
  return n;
}
// v3.25 chatSkin325: skin/banner equipados validados p/ o chat
// global (avatar skin sem letra + nome sobre banner no cliente).
function chatSkinBanner325(accountId) {
  const pl = accountId ? rankedDb.players[accountId] : null;
  const skin = (pl && SKIN_CATALOG[pl.equippedSkin] &&
      !isDefaultSkin406(pl.equippedSkin))
    ? pl.equippedSkin
    : (pl ? ensureDefaultSkin406(pl) : STARTER_SKIN); // v4.06
  const b = pl && pl.equippedCosmetics && pl.equippedCosmetics.banner;
  const banner = (b && COSMETIC_CATALOG[b] &&
    COSMETIC_CATALOG[b].type === 'banner') ? b : 'banner_botafogo';
  return { skin, banner };
}
function sendChatGlobalHistory(client) {
  if (client.gone || client.room) return; // global nao entra na sala
  wsSend(client.socket, { t: 'chat_global_history',
    // historico antigo sem skin/banner: enriquece com o equipado atual
    messages: lobbyChat.map(m => (m.skin && m.banner) ? m
      : Object.assign({}, m, chatSkinBanner325(m.fromId))),
    online: lobbyOnlineCount(),
    total: clients.size, maxLen: CHAT_MAX_LEN });
}
// v3.27: coroa solta = emoji Mestre Supremo; so quem tem
// 2.020+ pts pode mandar (anti-spoof do exclusivo).
function canSendMasterEmoji327(client) {
  const pl = client && client.accountId
    ? rankedDb.players[client.accountId] : null;
  return !!pl && canUseMasterEmoji386(pl); // v3.86 teste p/ todos
}
function handleChatGlobal(client, msg) {
  if (!client.helloed)
    return chatError(client, 'global', 'need_hello',
      'Entre no lobby primeiro.');
  if (client.room) // so lobby: em sala/partida o canal e o da partida
    return chatError(client, 'global', 'not_in_lobby',
      'O chat global é só do lobby. Na sala, use o chat da partida.');
  const text = sanitizeChatText(client, 'global', msg.text);
  if (text == null) return;
  if (text === '👑' && !canSendMasterEmoji327(client))
    return chatError(client, 'global', 'master_only',
      'Emoji exclusivo de quem alcança Mestre (2.020 pts).');
  if (!chatRateOk(client, 'global', text)) return;
  const entry = Object.assign({ id: ++lobbyChatSeq, ts: Date.now(),
    name: client.name, text, fromId: client.accountId || null },
    chatSkinBanner325(client.accountId)); // v3.25 skin+banner
  lobbyChat.push(entry);
  if (lobbyChat.length > CHAT_HISTORY_MAX) lobbyChat.shift();
  const frame = wsFrame(Buffer.from(JSON.stringify(
    Object.assign({ t: 'chat_global', online: lobbyOnlineCount() }, entry))));
  for (const c of clients) {
    if (c.gone || c.room) continue; // NUNCA p/ quem esta em sala/partida
    wsSendFrame(c.socket, frame, false);
  }
}
// Presenca do lobby: assinatura (online/total) conferida a cada
// 2s; mudou -> avisa so o lobby. Sem hooks espalhados pelas
// transicoes de sala/fila/desconexao e sem custo por mensagem.
const CHAT_PRESENCE_MS = Number(process.env.CHAT_PRESENCE_MS || 2000);
let lastPresenceSig = '';
function chatPresenceTick() {
  const online = lobbyOnlineCount(), total = clients.size;
  const sig = online + '|' + total;
  if (sig === lastPresenceSig) return;
  lastPresenceSig = sig;
  if (!online) return;
  const frame = wsFrame(Buffer.from(JSON.stringify(
    { t: 'chat_global_presence', online, total })));
  for (const c of clients)
    if (!c.gone && !c.room) wsSendFrame(c.socket, frame, true);
}
setInterval(chatPresenceTick, CHAT_PRESENCE_MS).unref();
// --- chat da sala/partida ---
function roomChat(room) {
  if (!room.chat) { room.chat = []; room.chatSeq = 0; }
  return room.chat;
}
function sendChatMatchHistory(client, room) {
  if (client.gone || !room || room.players.indexOf(client) < 0) return;
  wsSend(client.socket, { t: 'chat_match_history', roomId: room.id,
    messages: roomChat(room).slice(), maxLen: CHAT_MAX_LEN });
}
function broadcastChatMatch(room, entry, exclude) {
  const frame = wsFrame(Buffer.from(JSON.stringify(
    Object.assign({ t: 'chat_match', roomId: room.id }, entry))));
  for (const p of room.players) // SOMENTE os participantes desta sala
    if (p && !p.gone && p !== exclude) wsSendFrame(p.socket, frame, false);
}
// Evento de sistema (entrada/saida/queda/reconexao/inicio/fim):
// entra no historico da sala e e avisado aos outros participantes
// (exclude = quem acabou de entrar/reconectar, que recebe tudo
// pelo historico logo em seguida, sem duplicar).
function chatMatchSystem(room, event, who, exclude, textOverride) {
  if (!room || room.closed) return;
  const texts = {
    join: who ? who.name + ' entrou na sala.' : '',
    leave: who ? who.name + ' saiu da sala.' : '',
    disconnect: who ? who.name + ' desconectou. Aguardando reconexão…' : '',
    reconnect: who ? who.name + ' reconectou.' : '',
  };
  const hist = roomChat(room); // inicializa antes do id (sem repetir id:1)
  const entry = { id: (room.chatSeq = (room.chatSeq || 0) + 1), ts: Date.now(),
    name: who ? who.name : null,
    side: who ? room.players.indexOf(who) : null,
    text: textOverride || texts[event] || '', system: true, event };
  if (entry.side != null && entry.side < 0 && who)
    entry.side = who.side; // saida: lado original, ja fora de players
  hist.push(entry);
  if (hist.length > CHAT_HISTORY_MAX) hist.shift();
  broadcastChatMatch(room, entry, exclude || null);
}
function handleChatMatch(client, msg) {
  const room = client.room;
  // so participante: estar na sala nao basta no papel, tem que
  // ocupar uma vaga dela (anti nao-participante/forjado).
  if (!room || room.closed || room.players.indexOf(client) < 0)
    return chatError(client, 'match', 'not_in_match',
      'O chat da partida é só para quem está na sala.');
  const text = sanitizeChatText(client, 'match', msg.text);
  if (text == null) return;
  if (text === '👑' && !canSendMasterEmoji327(client))
    return chatError(client, 'match', 'master_only',
      'Emoji exclusivo de quem alcança Mestre (2.020 pts).');
  if (!chatRateOk(client, 'match', text)) return;
  const hist = roomChat(room); // inicializa antes do id
  const entry = { id: (room.chatSeq = (room.chatSeq || 0) + 1), ts: Date.now(),
    name: client.name, side: room.players.indexOf(client), text,
    fromId: client.accountId || null };
  hist.push(entry);
  if (hist.length > CHAT_HISTORY_MAX) hist.shift();
  touch(room); // conversar na sala aguardando conta como atividade
  broadcastChatMatch(room, entry, null); // eco autoritativo p/ os dois
}


// ---------- Paginas publicas (branding/consentimento Google) ----------
// GET / = pagina inicial do X1 ARENA; GET /privacidade = politica.
// Leves, sem segredos, sem rastreadores. /health segue JSON.
const PUBLIC_APK_URL = 'https://drive.usercontent.google.com/download?id=' +
  '11miSZD_DdO_xcZlb5nbdj4hXXHBstVIi&export=download&confirm=t';
const SUPPORT_EMAIL = 'achadinhosinteligentes66@gmail.com';
// v2.27: paginas publicas pre-montadas em Buffer 1x no boot
function buildPublicPage(title, bodyHtml) {
  const html = '<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>' + title + ' — X1 ARENA</title>' +
    '<meta name="description" content="X1 ARENA: duelo de futebol 1v1 ' +
    'online e offline, salas públicas e privadas, patentes e ranking.">' +
    '<style>' +
    '*{box-sizing:border-box}body{margin:0;font-family:Arial,Helvetica,sans-serif;' +
    'color:#fff;background:radial-gradient(55% 80% at 0% 20%,rgba(37,99,235,.55),transparent 60%),' +
    'radial-gradient(55% 80% at 100% 20%,rgba(220,38,38,.55),transparent 60%),' +
    'linear-gradient(#020617 0%,#0a1e3a 42%,#14532d 43%,#166534 100%);min-height:100vh}' +
    '.flags{height:10px;background:repeating-linear-gradient(90deg,#2563eb 0 56px,' +
    '#f8fafc 56px 112px,#dc2626 112px 168px,#f5c542 168px 224px)}' +
    'main{max-width:880px;margin:0 auto;padding:34px 20px 54px}' +
    '.logo{text-align:center;font-size:clamp(44px,9vw,84px);font-weight:900;' +
    'letter-spacing:2px;line-height:1;text-shadow:0 4px 18px #000}' +
    '.logo .x{color:#dbe4f5}.logo .a{color:#ffb020}.crown{font-size:.55em}' +
    '.sub{text-align:center;color:#fde68a;font-weight:800;font-size:clamp(16px,3vw,22px)}' +
    '.card{background:rgba(3,6,16,.82);border:1px solid rgba(245,197,66,.65);' +
    'border-radius:20px;padding:24px;margin:24px 0;box-shadow:0 18px 44px rgba(0,0,0,.55)}' +
    'h1{font-size:clamp(26px,5vw,40px);margin:0 0 12px}h2{color:#fde68a;margin:26px 0 8px}' +
    'p,li{color:#e5edff;line-height:1.65;font-size:17px}a{color:#7dd3fc}' +
    '.btn{display:inline-block;background:linear-gradient(180deg,#fde047,#f59e0b);' +
    'color:#111827;font-weight:900;text-decoration:none;padding:16px 24px;' +
    'border-radius:14px;margin:8px 8px 8px 0;box-shadow:0 6px 0 rgba(0,0,0,.45)}' +
    '.btn.alt{background:linear-gradient(180deg,#38bdf8,#0284c7);color:#fff}' +
    '.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:14px}' +
    '.feat{background:rgba(255,255,255,.07);border:1px solid rgba(255,255,255,.18);' +
    'border-radius:16px;padding:16px}.feat b{color:#fde68a}' +
    'footer{text-align:center;color:#cbd5e1;padding:8px 20px 34px;line-height:1.7}' +
    '</style></head><body><div class="flags"></div><main>' +
    '<div class="logo"><span class="crown">👑</span> <span class="x">X1</span> ' +
    '<span class="a">ARENA</span></div>' + bodyHtml + '</main>' +
    '<footer>X1 ARENA • Suporte: <a href="mailto:' + SUPPORT_EMAIL + '">' +
    SUPPORT_EMAIL + '</a><br><a href="/">Página inicial</a> • ' +
    '<a href="/privacidade">Política de Privacidade</a> • ' +
    '<a href="/termos">Termos de Uso</a></footer></body></html>';
  return Buffer.from(html);
}
function sendPublicPage(res, pageBuf) {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': pageBuf.length,
    'Cache-Control': 'public, max-age=300',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; " +
      "img-src data:; base-uri 'none'; frame-ancestors 'none'" });
  res.end(pageBuf);
}
function homePage() {
  return buildPublicPage('Página inicial',
    '<p class="sub">Duelo de futebol 1v1 • Azul × Vermelho • Quem manda na arena?</p>' +
    '<section class="card"><h1>O jogo</h1>' +
    '<p>O <b>X1 ARENA</b> é um jogo de futebol 1 contra 1 em arena: ' +
    'você controla seu jogador, usa CHUTE e PASSE, faz tabela na parede, ' +
    'marca gols e sobe de patente — Bronze, Prata, Ouro, Diamante e Mestre.</p>' +
    '<div class="grid">' +
    '<div class="feat"><b>⚽ Salas online</b><p>Crie sala pública ou privada ' +
    'com código e chame um amigo para o duelo.</p></div>' +
    '<div class="feat"><b>🏆 Ranqueada</b><p>Vitória +15, derrota −15. ' +
    'Ranking mundial, histórico e conquistas.</p></div>' +
    '<div class="feat"><b>🤖 Partida rápida</b><p>Treine contra o bot e ' +
    'domine SINGLE, DB e paradinha.</p></div>' +
     '<div class="feat"><b>🔐 Conta Google</b><p>Vincule o Google na ' +
    'central ranqueada para guardar patente, pontos e histórico em ' +
    'qualquer celular.</p></div></div>' +
    '<p><a class="btn" href="' + PUBLIC_APK_URL + '">⬇️ Baixar o X1 ARENA (Android)</a>' +
    '<a class="btn alt" href="/privacidade">Política de Privacidade</a></p>' +
    '<p>Depois de instalar, abra o jogo e jogue. As atualizações ' +
    'seguintes chegam ' +
    'dentro do próprio jogo, sem baixar o pacote inteiro de novo.</p>' +
    '<p>Suporte: <a href="mailto:' + SUPPORT_EMAIL + '">' + SUPPORT_EMAIL +
    '</a></p></section>');
}
function privacyPage() {
  return buildPublicPage('Política de Privacidade',
    '<section class="card"><h1>Política de Privacidade</h1>' +
    '<p><b>Última atualização:</b> 13 de dezembro de 2026.</p>' +
    '<p>Esta política explica, em linguagem simples, quais dados o ' +
    '<b>X1 ARENA</b> usa, para quê, e quais são os seus direitos ' +
    'conforme a Lei Geral de Proteção de Dados (LGPD).</p>' +
    '<h2>1. Quem é o responsável e como falar conosco</h2>' +
    '<p>Responsável pelo X1 ARENA e canal de suporte/privacidade: ' +
    '<a href="mailto:' + SUPPORT_EMAIL + '">' + SUPPORT_EMAIL + '</a>.</p>' +
    '<h2>2. Dados que coletamos (coleta mínima)</h2><ul>' +
    '<li><b>Conta Google:</b> identificador da conta (sub), nome, ' +
    'e-mail verificado e foto de perfil quando fornecidos pelo Google ' +
    'no login. Nunca pedimos nem recebemos sua senha do Gmail.</li>' +
    '<li><b>Dados do jogo:</b> nome de jogador, patente, pontos, ' +
    'vitórias/empates/derrotas, gols, histórico de partidas ranqueadas, ' +
    'conquistas, denúncias enviadas e registros de auditoria de pontos.</li>' +
    '<li><b>Dados técnicos mínimos:</b> registros necessários para ' +
    'funcionamento, segurança e prevenção de abuso (por exemplo, ' +
    'horários de partidas e tentativas de login). Não coletamos ' +
    'localização, contatos, fotos do aparelho nem dados sensíveis.</li></ul>' +
    '<h2>3. Para que usamos</h2><ul>' +
    '<li>Criar e reconhecer sua conta, inclusive em outro celular ' +
    'ou após reinstalar o jogo;</li>' +
    '<li>Manter patente, pontos, ranking, histórico e conquistas;</li>' +
    '<li>Formar partidas, salas e fila ranqueada;</li>' +
    '<li>Prevenir trapaça, abuso e farm de pontos;</li>' +
    '<li>Responder pedidos de suporte.</li></ul>' +
    '<p>Base legal: execução do serviço que você pede ao jogar e ' +
    'legítimo interesse em segurança/antiabuso, nos termos da LGPD.</p>' +
    '<h2>4. O que aparece para outros jogadores</h2>' +
    '<p>No ranking e nas salas aparecem apenas nome de jogador, ' +
    'patente/emblema, pontos e vitórias. Seu e-mail não é exibido ' +
    'para outros jogadores.</p>' +
    '<h2>5. Compartilhamento</h2>' +
    '<p><b>Não vendemos seus dados.</b> Compartilhamos apenas o ' +
    'necessário com provedores que fazem o jogo funcionar: Google ' +
    '(login) e a hospedagem do servidor. Não usamos seus dados para ' +
    'publicidade de terceiros.</p>' +
    '<h2>6. Armazenamento e segurança</h2>' +
    '<p>Tokens de sessão e código de recuperação são guardados no ' +
    'servidor apenas como hash. O login Google é validado no servidor ' +
    '(assinatura, emissor, audiência e validade do token). Nenhum ' +
    'segredo de servidor fica dentro do jogo.</p>' +
    '<h2>7. Por quanto tempo guardamos</h2>' +
    '<p>Enquanto sua conta existir, para preservar sua progressão ' +
    'permanente. Você pode pedir exclusão da conta e dos dados ' +
    'associados pelo e-mail de suporte; registros mínimos de ' +
    'auditoria/segurança podem ser mantidos pelo prazo necessário ' +
    'para prevenir abuso e cumprir obrigações legais.</p>' +
    '<h2>8. Seus direitos (LGPD)</h2>' +
    '<p>Você pode pedir confirmação de tratamento, acesso, correção, ' +
    'anonimização, portabilidade quando aplicável, eliminação e ' +
    'informações sobre compartilhamento, escrevendo para ' +
    '<a href="mailto:' + SUPPORT_EMAIL + '">' + SUPPORT_EMAIL + '</a>. ' +
    'Responderemos pelo mesmo canal.</p>' +
    '<h2>9. Crianças e adolescentes</h2>' +
    '<p>O jogo não é direcionado à coleta de dados de crianças. ' +
    'Menores devem jogar com conhecimento e acompanhamento do ' +
    'responsável, que pode pedir exclusão de dados pelo suporte.</p>' +
    '<h2>10. Armazenamento no aparelho</h2>' +
    '<p>O jogo guarda no aparelho configurações, layout de controles, ' +
    'sessão e perfil em cache para abrir rápido e manter suas ' +
    'preferências. Sair da conta remove a sessão deste aparelho.</p>' +
    '<h2>11. Mudanças nesta política</h2>' +
    '<p>Se algo mudar, atualizaremos esta página e a data acima. ' +
    'Mudanças relevantes de finalidade serão comunicadas no jogo ' +
    'ou nesta página antes de valerem.</p></section>');
}
function termsPage() { // v3.51 termos completos + termos detalhados v3.54
  const li = t => '<li>' + t + '</li>';
  return buildPublicPage('Termos de Uso',
    '<section class="card"><h1>Termos de Uso — X1 ARENA</h1>' +
    '<p><b>Última atualização:</b> 15 de dezembro de 2026.</p>' +
    '<p>Ao baixar, acessar ou jogar o <b>X1 ARENA</b> você declara ' +
    'que leu e concorda com estes Termos de Uso e com a ' +
    '<a href="/privacidade">Política de Privacidade</a>. Se não ' +
    'concordar, não use o jogo.</p>' +
    '<h2>1. O jogo</h2><ul>' +
    li('O X1 ARENA é um jogo de futebol de botão digital 1 contra 1, com partida rápida, modo offline contra o computador, modo ranqueado online, ranking, clubes, amigos, missões, loja de itens cosméticos e chat.') +
    li('O jogo está em evolução contínua: modos, regras, recompensas, preços de itens virtuais, visual e balanceamento podem mudar a qualquer momento para manter o jogo justo e funcionando.') +
    li('Para jogar online pode ser exigida a versão mais nova do jogo e conexão com a internet. O modo offline pode ficar disponível sem conexão após o primeiro acesso.') +
    '</ul><h2>2. Conta e login</h2><ul>' +
    li('O acesso é feito com conta Google. Você é responsável pela segurança da sua conta Google e por tudo o que acontecer na sua conta do jogo.') +
    li('Cada pessoa deve usar a própria conta. É proibido vender, alugar, emprestar, transferir ou compartilhar conta, bem como criar contas para burlar punições, rankings ou recompensas.') +
    li('O nome de jogador é escolhido na criação da conta e pode ser alterado apenas uma vez depois disso. Nomes ofensivos, enganosos ou que imitem a equipe do jogo podem ser alterados ou punidos.') +
    li('Menores de idade devem jogar com conhecimento e acompanhamento do responsável.') +
    '</ul><h2>3. Regras de jogo e ranqueada</h2><ul>' +
    li('Patentes: Bronze (0–119), Prata (120–419), Ouro (420–1.019), Diamante (1.020–2.019) e Mestre (2.020+). Vitória ranqueada validada vale +15 pontos, derrota −15 (piso 0) e empate 0.') +
    li('Somente o servidor valida resultados, pontos, recompensas e itens. Abandonar ou desistir de partida ranqueada conta como derrota; o adversário recebe a vitória.') +
    li('Partidas casuais, offline e contra o computador não alteram pontos de patente.') +
    li('O pareamento ranqueado pode colocar jogadores de qualquer patente um contra o outro.') +
    li('Itens exclusivos de patente (ex.: Mestre) só ficam disponíveis enquanto você mantiver os pontos exigidos; ao cair de patente, podem ser desequipados.') +
    '</ul><h2>4. Conduta proibida</h2><ul>' +
    li('Trapaça de qualquer tipo: bots, scripts, automação, modificação do jogo, exploração de falhas (bugs), farm combinado de pontos/recompensas, conluio para manipular ranking ou partidas.') +
    li('Assédio, ameaças, discurso de ódio, discriminação, conteúdo sexual envolvendo menores, spam, golpes, divulgação de dados pessoais de terceiros e qualquer conduta ilegal no chat, no nome ou em qualquer parte do jogo.') +
    li('Tentativas de invadir, sobrecarregar, derrubar ou prejudicar o servidor, outros jogadores ou o funcionamento do jogo.') +
    li('Engenharia reversa, cópia, redistribuição ou uso comercial do jogo, da marca, das artes e dos sons sem autorização.') +
    '</ul><h2>5. Punições</h2>' +
    '<p>Violar estes termos pode gerar, conforme a gravidade: ' +
    'aviso, remoção de conteúdo, perda de pontos/recompensas/itens ' +
    'obtidos indevidamente, suspensão temporária ou banimento ' +
    'definitivo da conta, sem direito a compensação pelos itens ' +
    'virtuais perdidos em razão da punição. Você pode denunciar ' +
    'abusos dentro do jogo e recorrer pelo suporte.</p>' +
    '<h2>6. Moedas, diamantes e itens virtuais</h2><ul>' +
    li('Moedas, diamantes, skins, bolas, rastros, emojis, comemorações, portais, banners e demais itens são bens virtuais de uso dentro do jogo, sem valor em dinheiro.') +
    li('Itens virtuais não podem ser sacados, transferidos entre jogadores, vendidos fora do jogo nem convertidos em dinheiro, prêmios ou qualquer bem real.') +
    li('Itens cosméticos não dão vantagem em partida, pontos ou patente. O X1 ARENA não é jogo de azar: não há apostas, prêmios em dinheiro nem saque de valores.') +
    li('Saldos, preços e recompensas gratuitas podem ser ajustados, corrigidos ou removidos em caso de erro, abuso ou balanceamento.') +
    '</ul><h2>7. Compras (quando disponíveis)</h2>' +
    '<p>Se compras forem oferecidas, o preço final será mostrado ' +
    'antes da confirmação. Nosso compromisso: os diamantes ' +
    'comprados são entregues na conta do jogador imediatamente ' +
    'após a confirmação do pagamento pelo meio de pagamento ' +
    'oficial; se a entrega não ocorrer, o jogador pode pedir ' +
    'pelo suporte a entrega ou o reembolso do valor pago. ' +
    'Compras de itens virtuais são para uso ' +
    'no jogo. Pedidos de reembolso podem ser feitos pelo suporte ' +
    'e serão analisados conforme a legislação brasileira, ' +
    'incluindo o direito de arrependimento quando aplicável. ' +
    'Pagamentos devem ser feitos ' +
    'somente pelos canais oficiais indicados no jogo; nunca pague ' +
    'a terceiros prometendo itens, pontos ou contas.</p>' +
    '<h2>8. Disponibilidade, manutenção e atualizações</h2>' +
    '<p>O jogo pode passar por manutenção, instabilidade, ' +
    'interrupções e atualizações. Não garantimos funcionamento ' +
    'ininterrupto nem compatibilidade com todos os aparelhos. ' +
    'Progresso e itens dependem do servidor e podem ser afetados ' +
    'por falhas técnicas, migrações ou encerramento de serviços ' +
    'de terceiros, apesar dos esforços razoáveis de preservação.</p>' +

    '<h2>7.1 Como funciona a compra e a entrega</h2><ul>' +
    li('<b>Preço claro antes de pagar:</b> pacote, quantidade de diamantes e preço final aparecem antes da confirmação. Nenhuma cobrança é feita sem você confirmar no meio de pagamento oficial.') +
    li('<b>Entrega imediata é o compromisso:</b> confirmado o pagamento pelo meio oficial, os diamantes são creditados na conta Google usada no jogo imediatamente. Se houver atraso por instabilidade do meio de pagamento, da hospedagem ou da internet, o crédito é feito assim que a confirmação chegar; se não for entregue, o suporte entrega ou reembolsa o valor pago por aquele pacote.') +
    li('<b>Conta certa:</b> confira o e-mail Google logado antes de comprar. Diamantes entregues na conta escolhida não são transferidos para outra conta, porque itens virtuais são pessoais e intransferíveis.') +
    li('<b>Comprovante:</b> guarde o comprovante do pagamento. Em caso de problema, ele é a prova para o suporte localizar a compra, entregar os diamantes ou reembolsar quando cabível.') +
    li('<b>Estorno e contestação:</b> se um pagamento for estornado, contestado ou cancelado pelo meio de pagamento, os diamantes e itens comprados com ele podem ser removidos da conta, inclusive saldo já usado pode gerar saldo negativo ou suspensão até a regularização, respeitada a legislação aplicável.') +
    li('<b>Canais oficiais apenas:</b> compras só valem pelos canais indicados dentro do jogo (por exemplo Pix oficial na versão do site ou pagamento da loja de aplicativos na versão da loja). Pagamento a terceiros, perfis falsos ou promessas de diamantes baratos fora do jogo não são reconhecidos e podem ser golpe.') +
    '</ul><h2>7.2 Hospedagem e serviços de terceiros</h2><ul>' +
    li('O jogo online depende de serviços de terceiros: hospedagem do servidor, login Google, meio de pagamento, loja de aplicativos, internet do jogador e do adversário. Esses serviços podem falhar, mudar preços, encerrar planos, exigir novas regras ou ficar fora do ar sem aviso.') +
    li('Se a hospedagem acabar, for suspensa ou ficar inviável financeiramente, o modo online, ranking, chat, clubes, amigos e a loja podem parar até uma nova hospedagem ser contratada — ou definitivamente, conforme a seção 9.') +
    li('Faremos esforços razoáveis para manter o servidor no ar, fazer cópias de segurança (backup) e migrar de hospedagem quando necessário, mas não garantimos funcionamento ininterrupto, perda zero de dados em falhas graves de terceiros, nem prazo de retorno em caso de queda.') +
    li('Atraso (lag), desconexão e diferença de desempenho podem ocorrer por causa da internet, do aparelho ou da distância dos jogadores. Resultado de partida interrompida por queda de conexão segue as regras do servidor.') +
    '</ul><h2>8.1 Riscos que você aceita ao jogar</h2><ul>' +
    li('<b>Jogo independente feito com auxílio de IA:</b> o X1 ARENA não é de uma grande empresa. Ele pode ter erros (bugs), mudanças frequentes, limitação de recursos e depende de uma pessoa e de serviços contratados. Ao jogar e ao comprar itens, você sabe disso.') +
    li('<b>Progresso não é bem patrimonial:</b> patente, pontos, ranking, moedas, diamantes e itens são registros virtuais de uso no jogo. Eles não são investimento, não rendem dinheiro e podem perder o uso se o jogo encerrar.') +
    li('<b>Gasto voluntário e consciente:</b> compre apenas se quiser e puder. Diamante entregue e usado no jogo cumpre a finalidade da compra; o encerramento futuro do jogo não transforma item já entregue e utilizado em valor a devolver, ressalvados os direitos legais irrenunciáveis da seção 11.1.') +
    li('<b>Responsabilidade do jogador:</b> proteger sua conta Google, não compartilhar senha/códigos, usar aparelho e internet adequados, respeitar outros jogadores e responder pelos atos feitos na sua conta.') +
    li('<b>Responsabilidade do desenvolvedor:</b> manter o jogo com esforços razoáveis, entregar diamantes comprados ou reembolsar pacote não entregue, corrigir erros graves quando possível, proteger os dados conforme a Política de Privacidade e atender o suporte.') +
    '</ul>' +
    '<h2>9. Encerramento do jogo ou de recursos</h2>' +
    '<p style="font-size:.85em;line-height:1.55">O X1 ARENA foi ' +
    'criado com auxílio de inteligência artificial e é oferecido ' +
    'sem garantia de continuidade. O jogo, seus ' +
    'servidores, modos, rankings, eventos ou qualquer recurso ' +
    'podem ser suspensos, alterados ou encerrados a qualquer ' +
    'momento, com ou sem aviso prévio, por decisão do ' +
    'desenvolvedor ou por motivos técnicos, legais ou ' +
    'financeiros. Nesse caso, contas, patentes, pontos, moedas, ' +
    'diamantes e itens virtuais podem deixar de estar ' +
    'disponíveis, sem indenização ou compensação pela perda de ' +
    'progresso, de itens obtidos gratuitamente ou de valores ' +
    'gastos voluntariamente em itens virtuais já entregues e ' +
    'utilizados no jogo, ressalvados ' +
    'os direitos que a legislação brasileira garante ao ' +
    'consumidor e que não podem ser afastados por estes termos, ' +
    'incluindo, quando aplicável, o tratamento de valores pagos ' +
    'por conteúdo não entregue. Ao jogar, você reconhece e ' +
    'aceita essa possibilidade.</p>' +

    '<p style="font-size:.85em;line-height:1.55"><b>Explicando sem ' +
    'letra miúda escondida:</b> nenhum jogo online é para sempre. ' +
    'O encerramento pode acontecer, por exemplo, se a hospedagem ' +
    'ficar cara ou acabar, se o meio de pagamento ou o login ' +
    'deixarem de aceitar o jogo, se houver ordem legal, ataque, ' +
    'falha grave, falta de jogadores ou decisão do desenvolvedor. ' +
    'Quando for possível, tentaremos avisar dentro do jogo ou ' +
    'pelos canais oficiais antes de encerrar, mas em emergência ' +
    'técnica ou legal o encerramento pode ser imediato. Com o fim ' +
    'do servidor, contas, patentes, rankings, moedas, diamantes ' +
    'não utilizados e itens podem deixar de existir, sem ' +
    'conversão em dinheiro. O que foi comprado, entregue e usado ' +
    'enquanto o jogo funcionou já cumpriu sua finalidade. Se, no ' +
    'encerramento, existir pagamento confirmado de pacote ainda ' +
    'não entregue, vale o compromisso da seção 7.1: entrega se ' +
    'ainda for possível ou reembolso do valor daquele pacote, ' +
    'conforme a legislação brasileira. Guarde comprovantes e não ' +
    'acumule saldo pensando em saque futuro: diamante não é ' +
    'dinheiro guardado.</p>' +
    '<h2>10. Propriedade intelectual</h2>' +
    '<p>O nome X1 ARENA, a identidade visual, artes, sons, código ' +
    'e demais conteúdos do jogo pertencem aos seus respectivos ' +
    'titulares e são protegidos por lei. Estes termos não ' +
    'transferem nenhum direito de propriedade a você, apenas uma ' +
    'licença pessoal, limitada, revogável e intransferível para ' +
    'jogar.</p>' +
    '<h2>11. Limitação de responsabilidade</h2>' +
    '<p>Na máxima extensão permitida pela lei, o jogo é fornecido ' +
    '&quot;como está&quot;, sem garantias de resultado, desempenho ' +
    'ou ausência de erros. Nada nestes termos exclui ou limita ' +
    'responsabilidades que a legislação brasileira não permite ' +
    'excluir ou limitar.</p>' +

    '<h2>11.1 Direitos que estes termos não retiram</h2><ul>' +
    li('Estes termos não retiram direitos garantidos pela legislação brasileira que não podem ser afastados por contrato, incluindo direitos do consumidor, proteção de dados pessoais (LGPD) e reparação por dano causado por falha comprovada do serviço, quando a lei assim determinar.') +
    li('Se alguma regra destes termos for considerada inválida por autoridade competente, as demais continuam valendo.') +
    li('Reembolso, arrependimento e contestação seguem a lei e as regras do meio de pagamento usado. Itens virtuais já entregues e consumidos podem ter tratamento diferente de produto não entregue; cada pedido é analisado com o comprovante.') +
    li('Menores de idade só devem comprar com autorização do responsável. Compra feita por menor sem autorização pode ser analisada pelo suporte com o responsável e o meio de pagamento.') +
    '</ul>' +
    '<h2>12. Privacidade, exclusão e suporte</h2>' +
    '<p>O tratamento dos seus dados está descrito na ' +
    '<a href="/privacidade">Política de Privacidade</a>. Pedidos ' +
    'sobre dados pessoais e exclusão de conta podem ser feitos ' +
    'pelo suporte: <a href="mailto:' + SUPPORT_EMAIL + '">' +
    SUPPORT_EMAIL + '</a>, que orientará o processo e os efeitos ' +
    'sobre patente, pontos, moedas, diamantes e itens.</p>' +
    '<h2>13. Alterações destes termos</h2>' +
    '<p>Estes termos podem ser atualizados. A versão vigente é a ' +
    'publicada nesta página, com a data acima. Continuar jogando ' +
    'após uma alteração significa concordar com a nova versão.</p>' +
    '<h2>14. Lei aplicável</h2>' +
    '<p>Estes termos são regidos pelas leis do Brasil. Fica eleito ' +
    'o foro do domicílio do consumidor para resolver disputas, ' +
    'quando a lei assim determinar.</p></section>');
}


const HOME_PAGE = homePage(); // v2.27 pre-montadas
const PRIVACY_PAGE = privacyPage();
const TERMS_PAGE = termsPage();
// v2.27: /health cacheado por 1s, com assinatura dos contadores:
// se rooms/matches/clients/online/players/queue/integridade
// mudaram, remonta na hora (health nunca mente contador); sem
// mudanca, polling repetido reaproveita o Buffer por ate 1s.
let healthCache = { at: 0, body: null, sig: '' };
let loopLagMs = 0, loopLagMaxMs = 0, _lagAt = Date.now();
setInterval(() => { const n = Date.now();
  loopLagMs = Math.max(0, n - _lagAt - 500);
  if (loopLagMs > loopLagMaxMs) loopLagMaxMs = loopLagMs;
  _lagAt = n; }, 500).unref(); // v2.49 diag de stall
function healthBody() {
  const now = Date.now();
  let playing = 0, snaps = 0, dupSnaps = 0, maxStepMs = 0;
  for (const r of rooms.values()) if (r.match) { playing++;
    const d = r.match.diag || {};
    snaps += d.snaps || 0; dupSnaps += d.dupSnaps || 0;
    if ((d.maxStepMs || 0) > maxStepMs) maxStepMs = d.maxStepMs; }
  const online = onlineCount();
  const sig = rooms.size + '|' + playing + '|' + clients.size + '|' +
    online + '|' + Object.keys(rankedDb.players).length + '|' +
    rankQueue.size + '|' + lastIntegrity.ok;
  if (healthCache.body && healthCache.sig === sig &&
      now - healthCache.at < 1000) return healthCache.body;
  healthCache = { at: now, sig, body: Buffer.from(JSON.stringify({
    ok: true, service: 'futebol-x1-servidor',
    rooms: rooms.size, matches: playing, clients: clients.size,
    online, // v2.04 autenticados conectados
    minClientVersion: MIN_CLIENT_VERSION,
    diag: { snaps, dupSnaps, maxStepMs, loopLagMs, loopLagMaxMs },
    ranked: { players: Object.keys(rankedDb.players).length,
              queue: rankQueue.size, integrityOk: lastIntegrity.ok,
              online,
              minClientVersion: MIN_CLIENT_VERSION,
              googleEnabled: GOOGLE_CONFIGURED } })) };
  return healthCache.body;
}
const server = http.createServer((req, res) => {
  let url;
  try { url = new URL(req.url, 'http://localhost'); }
  catch (e) { res.writeHead(400); res.end(); return; }
  if (url.pathname === '/auth/google/start') // v2.02 login Google
    return handleGoogleStart(req, res, url);
  if (url.pathname === '/auth/google/callback') {
    handleGoogleCallback(req, res, url).catch(e => {
      console.error('google callback:', e.message);
      if (!res.headersSent) { res.writeHead(500); res.end(); }
    });
    return;
  }
  if (url.pathname === '/' || url.pathname === '/privacidade' ||
      url.pathname === '/termos') { // v2.04 /termos
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD' }); res.end(); return;
    }
    if (url.pathname === '/') return sendPublicPage(res, HOME_PAGE);
    if (url.pathname === '/termos') return sendPublicPage(res, TERMS_PAGE);
    return sendPublicPage(res, PRIVACY_PAGE);
  }
  if (url.pathname === '/health') {
    const body = healthBody(); // v2.27 cache 1s
    res.writeHead(200, { 'Content-Type': 'application/json',
      'Content-Length': body.length, 'Cache-Control': 'no-store' });
    res.end(body);
  } else { res.writeHead(404); res.end(); }
});
server.on('upgrade', (req, socket) => {
  if (!wsAccept(req, socket)) return;
  if (clients.size >= 500) { try { socket.destroy(); } catch (e) {} return; }
  const client = { socket, name: 'Jogador', room: null, match: null,
                   side: 0, gone: false, graceTimer: null,
                   lastSeen: Date.now(), lastPingAt: 0, // v2.27 heartbeat
                   tokens: 240, tokensAt: Date.now(), joinTries: [],
                   accountId: null, clientVersion: 0, // v2.04
                   rankTokens: 30, rankTokensAt: Date.now(),
                   googleTries: [], origin: serverOrigin(req) }; // v2.02
  clients.add(client);
  wsAttach(socket, (msg) => {
    if (!msg || typeof msg.t !== 'string') return;
    // v1.75 rate-limit por conexao (input legitimo ~60/s + ping)
    const nowR = Date.now();
    client.tokens = Math.min(240, client.tokens + (nowR - client.tokensAt) * 0.12);
    client.tokensAt = nowR;
    // v2.49: claim/ping nao somem no rate-limit (validacao do
    // claim ja e forte; ping tem limite proprio no wsAttach).
    if (msg.t !== 'kick_fire' && msg.t !== 'ping') {
      if (client.tokens < 1) return;
      client.tokens -= 1;
    }
    // v2.02: nome de rank_* e validado no handler ranqueado.
    // v2.04: nome fora do ranqueado (sala/hello) passa pela
    // moderacao — ofensivo vira *** e fica registrado no log.
    // (Chat/quickchat nao tem handler neste servidor.)
    // v2.29: chat_* tambem nao renomeia (nickname do servidor,
    // anti-spoof: msg.name numa mensagem de chat e ignorado).
    if (msg.name && !msg.t.startsWith('rank_') &&
        !msg.t.startsWith('chat_') &&
        !msg.t.startsWith('club_')) { // v2.50 name = nome do clube
      const rawName = String(msg.name).slice(0, 24);
      const cleanName = maskProfanity(rawName);
      if (cleanName !== rawName)
        console.log('moderacao: nome filtrado:', rawName, '->', cleanName);
      client.name = cleanName || 'Jogador';
    }
    switch (msg.t) {
      case 'hello':
        client.helloed = true; // v2.29: identidade p/ chat global
        sendRooms(client); // v1.75: so p/ quem pediu (era amplificacao p/ todos)
        sendChatGlobalHistory(client); // v2.29: historico+presenca do lobby
        break;
      case 'chat_global': // v2.29
        handleChatGlobal(client, msg);
        break;
      case 'chat_global_sync': // v2.29
        if (!client.helloed)
          chatError(client, 'global', 'need_hello', 'Entre no lobby primeiro.');
        else if (client.room)
          chatError(client, 'global', 'not_in_lobby',
            'O chat global é só do lobby.');
        else sendChatGlobalHistory(client);
        break;
      case 'chat_match': // v2.29
        handleChatMatch(client, msg);
        break;
      case 'match_emoji': // v2.55 emoji da partida p/ os dois
        handleMatchEmoji(client, msg);
        break;
      case 'chat_match_sync': // v2.29
        if (!client.room || client.room.players.indexOf(client) < 0)
          chatError(client, 'match', 'not_in_match',
            'O chat da partida é só para quem está na sala.');
        else sendChatMatchHistory(client, client.room);
        break;
      case 'create_room': // v3.24: salas removidas
      case 'join_room':
        roomError(client, 'rooms_removed',
          'Salas foram removidas. Use a ranqueada ou convide um amigo.');
        break;
      case 'join_code': {
        const nowJ = Date.now();
        client.joinTries = client.joinTries.filter(t => nowJ - t < 60000);
        if (client.joinTries.length >= 12)
          return roomError(client, 'rate', 'Muitas tentativas. Espera um pouco.');
        client.joinTries.push(nowJ);
        const code = String(msg.code || '').trim().toUpperCase();
        let found = null;
        for (const r of rooms.values()) if (r.code === code) { found = r; break; }
        removeFromQueue(client, false); // v2.02
        joinRoom(client, found, true);
        break;
      }
      case 'leave_room':
        leaveRoom(client);
        break;
      case 'forfeit_match': // v3.21 desistir321
        handleForfeit(client);
        break;
      case 'start_match': {
        const room = client.room;
        if (!room) break;
        if (room.ranked) // v2.02: sem revanche ranqueada por convite
          roomError(client, 'ranked_no_rematch',
            'Partida ranqueada não tem revanche manual. Procure pela fila.');
        else if (room.match) // v3.24: revanche direta p/ os dois
          roomError(client, 'playing', 'A partida já começou.');
        else if (!room.players[1] || room.players[0].gone || room.players[1].gone)
          roomError(client, 'waiting_player', 'Aguardando o segundo jogador.');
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
            // salto de seq (inputs descartados no congestionamento
            // do cliente) ressincroniza: antes >+600 ignorava TODO
            // input seguinte e o jogador congelava p/ sempre.
            if (sq <= p.lastSeq) break;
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
          // v2.48: aperto novo (contador) registra o disparo.
          // CHUTE arma somente se kh segurado neste input; soltar
          // (kh=false) desarma na hora. PASSE nao arma nada: so o
          // claim do aperto que disparou na predicao vale. Sem
          // buffer pos-soltar e sem cross-supersede entre botoes.
          if (p.input.kp !== undefined && p.input.kp > p.kickPresses &&
              p.input.kp > p.kickResolved) {
            p.kickPresses = p.input.kp;
            p.kickArmed = p.input.kh === true;
          }
          if (p.input.pp !== undefined && p.input.pp > p.passPresses &&
              p.input.pp > p.passResolved) {
            p.passPresses = p.input.pp;
          }
          if (p.input.kh === false) p.kickArmed = false;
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
      case 'rank_auth': case 'rank_name': case 'rank_queue':
      case 'rank_profile': case 'rank_leaderboard': case 'rank_report':
      case 'rank_google': case 'rank_google_link_start':
      case 'rank_google_code': case 'rank_google_poll_start':
      case 'rank_google_poll': case 'rank_logout': // v2.02/v3.45
      case 'rank_wallet': case 'rank_daily_claim': // v2.04
      case 'rank_instagram_claim400': // v4.00 +30 diamantes 1x
      case 'rank_ads_reward_claim420': // v4.20 AdMob +10 ouros
      case 'rank_mission_claim': case 'rank_buy_skin':
      case 'rank_gift_skin': // v2.11
      case 'rank_equip_skin': case 'rank_buy_item': // v2.12
      case 'rank_equip_item': case 'rank_toggle_favorite':
      case 'rank_friends':
      case 'rank_public_profile': // v2.74
      case 'rank_friend_add': case 'rank_friend_remove':
      case 'rank_friend_accept': case 'rank_friend_reject':
      case 'friend_invite': // v2.66
      case 'rank_delete_account':
      case 'ranking_v250': // v2.50
      case 'club_create': case 'club_join': case 'club_leave':
        Promise.resolve(handleRankMessage(client, msg))
          .catch(e => console.error('rank:', e.message));
        break;
    }
  }, () => {
    // queda de conexao: segurar a vaga por um tempo (reconexao
    // do mesmo aparelho volta p/ a sala/partida pelo codigo);
    // passado o prazo, sai de vez e o outro e avisado.
    client.gone = true;
    clients.delete(client);
    // v2.66: amigos veem offline na hora
    if (client.accountId && rankedDb.players[client.accountId])
      for (const fid of rankedDb.players[client.accountId].friends)
        pushFriends(rankedDb.players[fid]);
    removeFromQueue(client, false); // v2.02: desconexao sai da fila
    // v1.75: sem fantasma — input zerado na queda (antes o
    // desconectado corria/chutava com o ultimo input por 30s)
    if (client.match) {
      const p = client.match.players[client.side];
      if (p) { p.input = { x: 0, y: 0, kick: false, pass: false, kh: false, ph: false,
                         kp: p.kickPresses, pp: p.passPresses };
        p.kickArmed = false; }
    }
    // v2.27: save cosmetico pendente flush ja na desconexao
    // (async, serializado) em vez de esperar a janela de 1s.
    if (saveDirty) flushSaveRankedDbAsync();
    const room = client.room;
    if (!room) return; // v2.27: sem sala, lista nao mudou: sem broadcast
    chatMatchSystem(room, 'disconnect', client, client); // v2.29
    sendRoom(room); broadcastRooms();
    client.graceTimer = setTimeout(() => {
      client.graceTimer = null; // v2.27: varredura nao ve graca fantasma
      leaveRoom(client, 'O adversário desconectou.');
    }, RECONNECT_GRACE_MS);
    if (client.graceTimer.unref) client.graceTimer.unref();
  }, () => { client.lastSeen = Date.now(); }); // v2.27 sinal de vida
});
// v2.27 HEARTBEAT: cliente so manda ping de aplicacao em partida
// (5x/s no onlineStep); no lobby fica mudo. Servidor manda ping
// WS a cada ~20s — WebView/browser responde pong nativamente,
// mesmo em background com a aba viva — e qualquer frame recebido
// (pong, input, ping, rank_*) renova lastSeen. Sem sinal por
// 75s: terminate (socket.destroy) cai no onClose existente,
// que segura a vaga na graca de reconexao de 30s. Nao derruba
// lobby vivo (pong automatico) nem partida (input/ping 5x/s).
const HEARTBEAT_PING_MS = Number(process.env.HEARTBEAT_PING_MS || 20000); // env so p/ teste
const HEARTBEAT_TIMEOUT_MS = Number(process.env.HEARTBEAT_TIMEOUT_MS || 75000);
function heartbeatTick() {
  const now = Date.now();
  for (const client of [...clients]) {
    if (client.gone || !client.socket || client.socket.destroyed) continue;
    if (now - (client.lastSeen || now) > HEARTBEAT_TIMEOUT_MS) {
      try { client.socket.destroy(); } catch (e) {} // -> graca existente
      continue;
    }
    if (now - (client.lastPingAt || 0) >= HEARTBEAT_PING_MS) {
      client.lastPingAt = now;
      if ((client.socket.writableLength || 0) <= 1048576) {
        try { client.socket.write(WS_PING_FRAME); } catch (e) {}
      }
    }
  }
}
setInterval(heartbeatTick,
  Math.max(50, Math.min(HEARTBEAT_PING_MS, 5000))).unref();
recoverPendingRanked(); // v2.02: pending do boot + integridade
if (require.main === module)
  server.listen(PORT, '0.0.0.0', () => console.log('Futebol X1 servidor (salas) na porta', PORT));
// Exportado so p/ teste unitario (node server.js segue igual).
module.exports = { rankIdxFor, rankNameFor, validateRankName,
  queueRangeForWait, verifyIntegrity, applyRankedMatch, RANKS,
  // v2.04 (teste unitario)
  MIN_CLIENT_VERSION, KO_COUNTDOWN_MS, SKIN_CATALOG, STARTER_SKIN,
  canEquipSkin378, migrateLegacySkins, DEFAULT_SKINS406,
  isDefaultSkin406, randomDefaultSkin406,
  ensureDefaultSkin406, matchSkins406, MISSION_DEFS, MISSION_TOTAL_COINS403, ensureMissionDay,
  ADS_REWARD_COINS420, ADS_DAILY_LIMIT420, ADS_COOLDOWN_MS420,
  ensureAdsDay420, adsRewardView420, claimAdsReward420,
  freshMissions, missionsView, dayKey, prevDayKey,
  isOffensiveText, maskProfanity, normalizePlayer, profileOf,
  queueEstimateMs,
  // v2.11 loja (teste unitario)
  ACHIEVEMENT_SKINS, SKIN_SETS, SEASONAL_SKIN, SEASONAL_ENDS_AT,
  OFFER_SKINS, dailyOffer, priceForSkin, seasonalAvailable,
  cashbackCoinsFor, grantAchievementSkins, shopView,
  // v2.12 loja reconstruida
  COSMETIC_CATALOG, COSMETIC_TYPES, COSMETIC_DEFAULTS,
  cosmeticPrice, validFavoriteKey, normalizeCosmetics,
  LEGACY_SKIN_PRICES, STARTER_SKIN, migrateLegacySkins,
  MASTER_SKIN_TRIAL378, canEquipSkin378, // v3.78 (teste)
  MASTER_EMOJI_TRIAL386, canUseMasterEmoji386, // v3.86 (teste)
  WALLET_FLOOR, applyWalletFloor,
  // v2.50 ranking/clubes (teste)
  CLUB_SHIELDS, validateClubName, normalizeClubs, clubView,
  rankingV250Payload, publicProfileOf, syncPlayerXp, // v2.74
  rankedDb: () => rankedDb, Match, ACTION_R, COLLISION_R,
  handleForfeit, createRoom, joinRoom, startRoomMatch, applyRankedMatch, // pontos15v383 (teste) rooms: () => rooms, // v3.21 desistir321/salaPublica321 (teste)
  CLAIM_PENDING_MS, ACTION_HISTORY_MS, ACTION_HISTORY_MAX, // v2.48 fisica = offline
  // v2.27 performance (teste unitario/integracao)
  wsFrame, sortedPlayers, invalidateSortedPlayers, positionOf,
  scheduleSaveRankedDb, flushSaveRankedDbAsync, flushSaveRankedDbSync,
  broadcastRooms, flushRooms, heartbeatTick, healthBody,
  // v2.29 chat (teste)
  CHAT_MAX_LEN, CHAT_HISTORY_MAX, lobbyChat: () => lobbyChat.slice(),
  handleChatGlobal, sendChatGlobalHistory, chatSkinBanner325, // v3.25 (teste)
  canSendMasterEmoji327, handleChatMatch, // v3.27 emoji Mestre (teste)
  BALL_RARITY333, rankedBall333, loadoutOf, // v3.33 (teste)
  chatPresenceTick,
  perfState: () => ({ saveDirty, saveWriting, lastBakAt,
    roomsDirty, roomsLastFlush,
    sortedCached: !!sortedCache }) };
// Deploy/sono da plataforma manda SIGTERM: encerra sem pendurar
process.on('SIGTERM', () => {
  flushSaveRankedDbSync(); // v2.27: cosmetico pendente nao se perde
  for (const room of rooms.values()) if (room.match) room.match.destroy();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
});
