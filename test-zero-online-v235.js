// v2.35 ZERO ONLINE: camada visual continua, validacao de
// estado, tick duplicado sem re-reconciliar, st do snapshot.
// Uso: node test-zero-online-v235.js
'use strict';
process.env.RANKED_DATA_FILE = '/tmp/x1-zero-ranked.json';
const fs = require('fs'), vm = require('vm');
let ok = 0, fail = 0;
const chk = (n, c) => { if (c) { ok++; console.log('OK', n); } else { fail++; console.log('FALHA', n); } };

// --- cliente: extrai onlineVis do HTML real e executa ---
const html = fs.readFileSync(process.env.HOME +
  '/workspace/futebol-x1-apk/assets/index.html', 'utf8');
const m = html.match(/function onlineVis\(o,vx,vy,dt,reset\)\{[\s\S]*?\n\}/);
chk('onlineVis existe no cliente', !!m);
const sandbox = { len: (x, y) => Math.hypot(x, y), clamp: (v, a, b) => v < a ? a : v > b ? b : v, Math };
vm.createContext(sandbox);
vm.runInContext(m[0] + ';globalThis.onlineVis=onlineVis;', sandbox);
const onlineVis = sandbox.onlineVis;
// bola a 640px/s, fisica salta +40px num frame (correcao de rede)
let o = { x: 100, y: 100, _vx: 100, _vy: 100 };
let maxJump = 0, prev = { x: 100, y: 100 };
for (let i = 0; i < 60; i++) {
  o.x += 640 / 60; if (i === 10) o.x += 40; // snap de correcao
  onlineVis(o, 640, 0, 1 / 60, false);
  maxJump = Math.max(maxJump, Math.hypot(o._vx - prev.x, o._vy - prev.y));
  prev = { x: o._vx, y: o._vy };
}
console.log('salto visual max/frame com correcao de 40px:', maxJump.toFixed(1),
  'px (sem camada seria ~50.7px)');
chk('salto visual limitado (<20px/frame)', maxJump < 20);
chk('visual converge p/ fisica', Math.abs(o.x - o._vx) < 5);
// desvio maximo limitado
o = { x: 500, y: 100, _vx: 100, _vy: 100 };
onlineVis(o, 0, 0, 1 / 60, false);
chk('salto >90px = reset limpo', o._vx === 500);
o = { x: 160, y: 100, _vx: 100, _vy: 100 };
for (let i = 0; i < 30; i++) onlineVis(o, 0, 0, 1 / 60, false);
chk('desvio visual <=34px sempre', Math.abs(o.x - o._vx) <= 34.01);
// validacao/guards presentes no codigo
chk('validacao NaN jogadores+bola', html.includes('online.diag.invalid++'));
chk('buffer de snapshots (8)', html.includes('online.stateBuf.push(m)'));
chk('tick duplicado nao re-reconcilia bola', html.includes('m.tick!==online._ballTick'));
chk('tick duplicado nao reseta rival', html.includes('m.tick!==online._opTick'));
chk('diag exposto', html.includes('visJumpMax'));

// --- servidor: st = fronteira do tick, diag ---
const srv = require('./server.js');
chk('servidor exporta Match', !!srv.Match || !!srv.__test);
const src = fs.readFileSync(__dirname + '/server.js', 'utf8');
chk('st usa _tickAt', src.includes('st: Math.round(this._tickAt'));
chk('diag snaps/dupSnaps', src.includes('dupSnaps'));
console.log(`RESULTADO: ${ok} OK, ${fail} falhas`);
process.exit(fail ? 1 : 0);
