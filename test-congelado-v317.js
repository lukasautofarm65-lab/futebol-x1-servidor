// v3.17 congelado317: contagem 3-2-1 os DOIS congelados no
// servidor; so mexem/chutam apos o VAI (timeout). Ordem Lucas.
'use strict';
const assert = require('assert');
const { Match } = require('./server.js');
let n = 0; const ok = (c, m) => { assert(c, m); n++; console.log('OK', m); };
function mk() {
  const m = new Match({ gone: true }, { gone: true });
  clearInterval(m.timer);
  m.msgs = []; m.broadcast = o => m.msgs.push(o);
  m.sendKickReject = (side, id, power, reason) =>
    m.msgs.push({ t: 'kick_reject', side, id, power, reason });
  return m;
}
const m = mk();
m.timeLeft = 100;
const p0 = { x: m.players[0].x, y: m.players[0].y };
const p1 = { x: m.players[1].x, y: m.players[1].y };
ok(m.koActive, 'contagem ativa no inicio');
// os dois com analogico total um contra o outro + CHUTE segurado
for (const [i, p] of m.players.entries()) {
  p.input = { x: i === 0 ? 1 : -1, y: 0.6, kick: true, pass: true,
              kh: true, ph: true, kp: 1, pp: 1 };
  p.kickPresses = 1; p.passPresses = 1; p.kickArmed = true;
  p.vx = 200; p.vy = 120; // velocidade herdada tambem congela
}
m.ball.vx = 300; m.ball.vy = 100;
for (let i = 0; i < 170; i++) m.step(1 / 60); // ~2,83s de contagem
ok(m.players[0].x === p0.x && m.players[0].y === p0.y,
   'jogador 0 nao saiu do lugar na contagem');
ok(m.players[1].x === p1.x && m.players[1].y === p1.y,
   'jogador 1 nao saiu do lugar na contagem');
ok(m.players.every(p => p.vx === 0 && p.vy === 0),
   'velocidades zeradas dos dois');
ok(m.ball.x === 530 && m.ball.y === 290 && m.ball.vx === 0,
   'bola parada no centro');
ok(m.koActive && m.timeLeft === 100, 'relogio pausado, sem VAI ainda');
ok(!m.msgs.some(o => o.t === 'kick'), 'nenhum chute disparou');
// claim de chute durante a contagem: rejeitado e resolvido
m.players[0].x = 500; m.players[0].y = 290; // dentro do alcance
m.applyKickClaim(0, { id: 7, power: 640, aim: { x: 1, y: 0 } });
ok(m.msgs.some(o => o.t === 'kick_reject' && o.reason === 'kickoff'),
   'claim na contagem rejeitado (kickoff)');
ok(m.ball.vx === 0 && m.players[0].kickResolved >= 7,
   'claim resolvido, bola nao mexeu');
m.players[0].x = p0.x; m.players[0].y = p0.y;
// VAI: timeout libera, evento 1x, movimento volta
m.koUntil = Date.now() - 1;
m.step(1 / 60);
ok(!m.koActive && m.msgs.filter(o => o.t === 'kickoff_release').length === 1,
   'VAI libera 1x');
for (let i = 0; i < 30; i++) m.step(1 / 60);
ok(m.players[0].x > p0.x + 5 && m.players[1].x < p1.x - 5,
   'apos o VAI os dois voltam a andar');
ok(m.timeLeft < 100, 'relogio volta apos o VAI');
// pos-gol: reset arma contagem e congela de novo
const m2 = mk();
m2.koActive = false;
m2.players[0].x = 530; m2.players[0].y = 80;
m2.players[1].x = 530; m2.players[1].y = 500;
m2.ball = { x: 1000, y: 290, vx: 700, vy: 0 };
for (let i = 0; i < 90 && !m2.goalSeq; i++) m2.step(1 / 60);
for (let i = 0; i < 125; i++) m2.step(1 / 60);
ok(m2.koActive && m2.msgs.some(o => o.t === 'kickoff_reset'),
   'pos-gol arma contagem');
const q0 = { x: m2.players[0].x, y: m2.players[0].y };
const q1 = { x: m2.players[1].x, y: m2.players[1].y };
for (const [i, p] of m2.players.entries())
  p.input = { x: i === 0 ? 1 : -1, y: -0.5, kh: true, ph: false,
              kp: p.kickPresses, pp: p.passPresses };
for (let i = 0; i < 120; i++) m2.step(1 / 60);
ok(m2.players[0].x === q0.x && m2.players[1].x === q1.x && m2.koActive,
   'pos-gol: os dois congelados na contagem');
console.log('congelado v3.17 servidor:', n, 'OK');
