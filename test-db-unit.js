// Unidade DB/DOUBLE KICK + claims/latch/disputa (Match direto).
// Uso: node test-db-unit.js
'use strict';
process.env.RANKED_DATA_FILE = '/tmp/x1audit-ranked.json';
const { Match } = require('./server.js');
let passed = 0, failed = 0;
function check(name, cond, extra) {
  if (cond) { passed++; console.log('  OK  ' + name + (extra ? ' — ' + extra : '')); }
  else { failed++; console.log('  FALHA ' + name + (extra ? ' — ' + extra : '')); }
}
function mkMatch() {
  const rejects = [[], []];
  const mkClient = side => ({ gone: false, socket: { destroyed: false, writableLength: 0,
    write(buf) { // frame WS texto sem mascara
      let len = buf[1] & 0x7f, off = 2;
      if (len === 126) { len = buf.readUInt16BE(2); off = 4; }
      try { const m = JSON.parse(buf.subarray(off, off + len).toString('utf8'));
        if (m.t === 'kick_reject') rejects[side].push(m); } catch (e) {}
    } } });
  const m = new Match(mkClient(0), mkClient(1));
  clearInterval(m.timer);
  m.msgs = []; m.broadcast = o => m.msgs.push(o);
  m.koActive = false;
  m.players[0].x = 475; m.players[0].y = 290;
  m.players[1].x = 800; m.players[1].y = 290;
  m.ball = { x: 530, y: 290, vx: 0, vy: 0 };
  m.rejects = rejects;
  return m;
}
const kicks = m => m.msgs.filter(o => o.t === 'kick');
const passClaim = id => ({ power: 350, eff: 350, tr: 0, id,
  bx: 530, by: 290, bvx: 300, bvy: -100, px: 475, py: 290, ax: 0.2, ay: -0.98 });
const kickClaim = id => ({ power: 640, eff: 640, tr: 0, id,
  bx: 530, by: 290, bvx: 620, bvy: 0, px: 475, py: 290, ax: 1, ay: 0 });

// 1) DB passe->chute imediato: cooldowns independentes, sem disputa consigo
{
  const m = mkMatch();
  m.applyKickClaim(0, passClaim(1));
  m.ball = { x: 560, y: 260, vx: 300, vy: -100 };
  m.players[0].x = 505; m.players[0].y = 260;
  m.applyKickClaim(0, { power: 640, eff: 640, tr: 0, id: 1,
    bx: 560, by: 260, bvx: 620, bvy: -60, px: 505, py: 260, ax: 1, ay: -0.1 });
  check('DB passe->chute imediato: 2 kicks, 0 rejects',
    kicks(m).length === 2 && m.rejects[0].length === 0,
    'kicks=' + kicks(m).map(k => k.power).join(',') + ' rejects=' + m.rejects[0].length);
  m.destroy();
}
// 2) DOUBLE SINGLE chute->chute: cooldown 45ms barra o 2o claim;
//    id nao resolvido no reject de cooldown (latch pode resgatar)
{
  const m = mkMatch();
  m.applyKickClaim(0, kickClaim(1));
  m.applyKickClaim(0, kickClaim(2));
  check('chute->chute <45ms: 2o claim recusado (cooldown)',
    kicks(m).length === 1 && m.rejects[0].length === 1 &&
    m.players[0].kickResolved === 1,
    'kicks=' + kicks(m).length + ' rejects=' + m.rejects[0].length +
    ' resolved=' + m.players[0].kickResolved);
  m.players[0].kickCd = 0; // 45ms passaram
  m.ball = { x: 530, y: 290, vx: 0, vy: 0 };
  m.applyKickClaim(0, kickClaim(2));
  check('chute->chute apos cooldown: 2o claim aceito',
    kicks(m).length === 2, 'kicks=' + kicks(m).length);
  m.destroy();
}
// 3) disputa 70ms: outro lado recusado E resolvido; apos janela aceito
{
  const m = mkMatch();
  m.applyKickClaim(0, kickClaim(1));
  m.players[1].x = 585; m.players[1].y = 290;
  m.applyKickClaim(1, { power: 640, eff: 640, tr: 0, id: 1,
    bx: 530, by: 290, bvx: -620, bvy: 0, px: 585, py: 290, ax: -1, ay: 0 });
  check('disputa <70ms: rival recusado e resolvido',
    kicks(m).length === 1 && m.rejects[1].length === 1 &&
    m.players[1].kickResolved === 1,
    'kicks=' + kicks(m).length + ' rejectsB=' + m.rejects[1].length);
  m.lastKickAt -= 100; // janela passou
  m.ball = { x: 530, y: 290, vx: 0, vy: 0 };
  m.applyKickClaim(1, { power: 640, eff: 640, tr: 0, id: 2,
    bx: 530, by: 290, bvx: -620, bvy: 0, px: 585, py: 290, ax: -1, ay: 0 });
  check('interceptacao apos 70ms: aceita', kicks(m).length === 2,
    'kicks=' + kicks(m).length);
  m.destroy();
}
// 4) latch dispara primeiro; claim do MESMO aperto chega depois:
//    nao pode gerar kick_reject (desfazia a bola prevista do chutador)
{
  const m = mkMatch();
  const p = m.players[0];
  p.input = { x: 1, y: 0, kick: true, pass: false, kh: true, ph: false, kp: 1, pp: 0 };
  p.kickPresses = 1; p.kickLatch = Date.now() + 500; p.kickAim = { x: 1, y: 0 };
  m.step(1 / 60);
  const firedByLatch = kicks(m).length === 1;
  m.applyKickClaim(0, kickClaim(1)); // mesmo aperto, claim atrasado
  check('latch primeiro + claim do mesmo aperto: sem kick_reject',
    firedByLatch && kicks(m).length === 1 && m.rejects[0].length === 0,
    'latch=' + firedByLatch + ' kicks=' + kicks(m).length +
    ' rejects=' + m.rejects[0].length);
  m.destroy();
}
// 5) muitos apertos registrados (kp) fora de alcance e depois claim:
//    id registrado nao pode ser recusado so pela janela +5
{
  const m = mkMatch();
  m.players[0].kickPresses = 10; // inputs registraram 10 apertos
  m.applyKickClaim(0, kickClaim(10));
  check('claim id registrado (salto >5): aceito',
    kicks(m).length === 1 && m.rejects[0].length === 0,
    'kicks=' + kicks(m).length + ' rejects=' + m.rejects[0].length);
  m.destroy();
}
// 6) claim duplicado exato (reenvio) nao duplica chute
{
  const m = mkMatch();
  m.applyKickClaim(0, kickClaim(1));
  m.players[0].kickCd = 0;
  m.ball = { x: 530, y: 290, vx: 0, vy: 0 };
  m.applyKickClaim(0, kickClaim(1));
  check('claim duplicado: 1 kick so', kicks(m).length === 1,
    'kicks=' + kicks(m).length + ' rejects=' + m.rejects[0].length);
  m.destroy();
}
// 7) evento kick carrega id do aperto (cliente desarma o armado certo)
{
  const m = mkMatch();
  m.applyKickClaim(0, kickClaim(3));
  const k = kicks(m)[0];
  check('evento kick com id do aperto', !!k && k.id === 3,
    'id=' + (k && k.id));
  m.destroy();
}
console.log(failed ? `\n${failed} FALHA(S), ${passed} OK` : `\nTODOS OK (${passed})`);
process.exit(failed ? 1 : 0);
