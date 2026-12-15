// v3.20 golLateral320: jogador nao atravessa lateral/fundo do
// gol (2 gols, fora->dentro e dentro->fora), boca livre, gol
// valido da bola pela frente continua. Ordem Lucas (video).
'use strict';
const assert = require('assert');
const { Match } = require('./server.js');
let n = 0; const ok = (c, m) => { assert(c, m); n++; console.log('OK', m); };
function mk() {
  const m = new Match({ gone: true }, { gone: true });
  clearInterval(m.timer);
  m.msgs = []; m.broadcast = o => m.msgs.push(o);
  m.sendKickReject = () => {};
  m.koActive = false; m.timeLeft = 100;
  m.ball.x = 530; m.ball.y = 80; m.ball.vx = 0; m.ball.vy = 0;
  m.players[1].x = 530; m.players[1].y = 500;
  m.players[1].input = { x: 0, y: 0 };
  return m;
}
function push(m, x, y, ix, iy, secs, fora) {
  const p = m.players[0];
  if (fora) { p.inGoal320 = [false, false]; p._gx320 = x; p._gy320 = y; }
  p.x = x; p.y = y; p.vx = 0; p.vy = 0;
  p.input = { x: ix, y: iy };
  let minSeg = 1e9;
  const segs = [];
  for (const side of [0, 1]) {
    const dir = side ? 1 : -1, mx = side ? 1060 : 0, bx = mx + dir * 82;
    segs.push([mx, 192, bx, 206], [mx, 388, bx, 374], [bx, 206, bx, 374]);
  }
  for (let i = 0; i < secs * 60; i++) {
    m.step(1 / 60);
    for (const sg of segs) {
      const ex = sg[2] - sg[0], ey = sg[3] - sg[1];
      let t = ((p.x - sg[0]) * ex + (p.y - sg[1]) * ey) / (ex * ex + ey * ey);
      t = Math.max(0, Math.min(1, t));
      const d = Math.hypot(p.x - (sg[0] + ex * t), p.y - (sg[1] + ey * t));
      if (d < minSeg) minSeg = d;
    }
  }
  return { p, minSeg };
}
// fora -> dentro pela lateral superior/inferior, gol esquerdo
let r = push(mk(), -40, 140, 0, 1, 2);
ok(r.p.y < 175 && r.minSeg > 35.5, `lateral sup. esq. segura fora (y=${r.p.y.toFixed(1)})`);
r = push(mk(), -40, 440, 0, -1, 2);
ok(r.p.y > 405 && r.minSeg > 35.5, `lateral inf. esq. segura fora (y=${r.p.y.toFixed(1)})`);
// fora -> dentro pelas costas (fundo), gol esquerdo
// corredor atras do gol: centro maximo atras = mureta (-69);
// empurrando p/ dentro nao avanca nem teleporta p/ a rede
r = push(mk(), -69, 290, 1, 0, 2, true); // chegou contornando o poste
ok(r.p.x <= -68, `fundo esq. segura atras (x=${r.p.x.toFixed(1)})`);
// dentro -> fora pela lateral e pelo fundo, gol esquerdo
r = push(mk(), -40, 290, 0, -1, 2);
ok(r.p.y > 225 && r.minSeg > 35.5, `dentro nao sai pela lateral sup. (y=${r.p.y.toFixed(1)})`);
r = push(mk(), -40, 290, -1, 0, 2);
ok(r.p.x > -47 && r.minSeg > 35.5, `dentro nao sai pelo fundo (x=${r.p.x.toFixed(1)})`);
// diagonal no cruzamento poste/lateral (video do Lucas)
r = push(mk(), 30, 140, -0.7, 0.7, 2);
ok(!(r.p.x < 0 && r.p.y > 200 && r.p.y < 380) && r.minSeg > 35,
   `diagonal no cruzamento nao entra (x=${r.p.x.toFixed(1)},y=${r.p.y.toFixed(1)})`);
// gol direito espelhado: lateral + fundo + dentro
r = push(mk(), 1100, 140, 0, 1, 2);
ok(r.p.y < 175 && r.minSeg > 35.5, `lateral sup. dir. segura fora (y=${r.p.y.toFixed(1)})`);
r = push(mk(), 1129, 290, -1, 0, 2, true);
ok(r.p.x >= 1128, `fundo dir. segura atras (x=${r.p.x.toFixed(1)})`);
r = push(mk(), 1100, 290, 0, 1, 2);
ok(r.p.y < 355 && r.minSeg > 35.5, `dentro dir. nao sai pela lateral inf. (y=${r.p.y.toFixed(1)})`);
{
  const m = mk(); const p = m.players[0];
  p.x = -30; p.y = 110; p.vx = 0; p.vy = 0;
  p.input = { x: -0.25, y: 1 };
  for (let i = 0; i < 180; i++) m.step(1 / 60); // desce pelo canto
  const yAtras = p.y;
  p.input = { x: 1, y: 0 };
  for (let i = 0; i < 120; i++) m.step(1 / 60); // empurra p/ dentro
  // rede solida r36 + corredor atras de 23u: nao contorna p/
  // tras nem entra; empurrando p/ o campo volta (sem prender)
  ok(yAtras < 200 && p.x > 0,
     `canto nao entra nem prende (y=${yAtras.toFixed(0)},x=${p.x.toFixed(1)})`);
}
// boca livre: entra pela frente e para no fundo
r = push(mk(), 90, 290, -1, 0, 2);
ok(r.p.x < -20 && r.p.x > -47, `entra pela boca esq. e para no fundo (x=${r.p.x.toFixed(1)})`);
r = push(mk(), 970, 290, 1, 0, 2);
ok(r.p.x > 1080 && r.p.x < 1107, `entra pela boca dir. e para no fundo (x=${r.p.x.toFixed(1)})`);
// gol valido da bola pela frente (2 lados)
for (const [bx, vx, side] of [[40, -700, 1], [1020, 700, 0]]) {
  const m = mk();
  m.players[0].x = 530; m.players[0].y = 500;
  m.ball.x = bx; m.ball.y = 290; m.ball.vx = vx; m.ball.vy = 0;
  for (let i = 0; i < 90 && !m.score[side]; i++) m.step(1 / 60);
  ok(m.score[side] === 1, `gol valido pela frente lado ${side} (placar ${m.score})`);
}
// bola pela lateral nao entra na rede (regressao)
{
  const m = mk();
  m.players[0].x = 530; m.players[0].y = 500;
  m.ball.x = -40; m.ball.y = 150; m.ball.vx = 0; m.ball.vy = 500;
  let entered = false;
  for (let i = 0; i < 120; i++) {
    m.step(1 / 60);
    if (m.ball.x < 0 && m.ball.y > 215 && m.ball.y < 365) entered = true;
  }
  ok(!entered && m.score[0] === 0 && m.score[1] === 0,
     'bola nao entra pela lateral nem marca');
}
console.log(`\n${n}/${n} gol-lateral v3.20 servidor OK`);
