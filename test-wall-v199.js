// Regressao v1.99 fisica da parede (prompt do Lucas, video SINGLE/DB/paradinha):
// deslize grudado, prensa deslizando junto, rebote com forca e angulo
// quase espelhado, paradinha estavel, canto/trave sem prender, consistencia.
// Loop real do cliente em vm (nao e aparelho fisico). Uso: node test-wall-v199.js
// Diagnostico fisica da parede — loop real do cliente em vm.
'use strict';
const fs = require('fs'), vm = require('vm');
const html = fs.readFileSync(process.env.HOME + '/workspace/futebol-x1-apk/assets/index.html', 'utf8');
let script = html.match(/<script>([\s\S]*)<\/script>/)[1];
script += `;globalThis.__fx={P,C,B,step,physicsTick,buildPlayers,resetPositions,
 setJoy(x,y){joyVec.x=x;joyVec.y=y},
 setPlayers(a){players=a}, getPlayers(){return players},
 setCount(v){count=v}, setPlaying(v){playing=v}, setKickoffOff(){kickoff.active=false}};`;
const ctxStub = new Proxy({ canvas: { width: 900, height: 430 },
  measureText: () => ({ width: 50 }),
  createLinearGradient: () => ({ addColorStop() {} }),
  createRadialGradient: () => ({ addColorStop() {} }),
  createPattern: () => ({}), getImageData: () => ({ data: new Uint8ClampedArray(4) }) },
  { get(t, k) { if (k in t) return t[k]; return () => {}; }, set(t, k, v) { t[k] = v; return true; } });
function makeEl(id) {
  return { id, value: '', textContent: '', innerHTML: '', dataset: {}, style: {},
    offsetWidth: 100, offsetHeight: 100, offsetLeft: 0, offsetTop: 0,
    clientWidth: 900, clientHeight: 430, width: 900, height: 430, disabled: false,
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    addEventListener() {}, removeEventListener() {}, setPointerCapture() {},
    getBoundingClientRect() { return { left: 0, top: 0, width: 900, height: 430 }; },
    querySelector() { return makeEl('q'); }, querySelectorAll() { return []; },
    appendChild(c) { return c; }, removeChild() {}, replaceChildren() {},
    children: [], childNodes: [], getContext() { return ctxStub; } };
}
function makeGame() {
  const els = {};
  const sandbox = { console, setTimeout, clearTimeout, setInterval, clearInterval,
    performance, URLSearchParams, Math, JSON,
    innerWidth: 900, innerHeight: 430, devicePixelRatio: 2, location: { search: '' },
    localStorage: { _: {}, getItem(k) { return this._[k] || null; }, setItem(k, v) { this._[k] = v; } },
    document: { hidden: false,
      getElementById(id) { return els[id] || (els[id] = makeEl(id)); },
      querySelectorAll() { return []; }, createElement() { return makeEl('c'); },
      addEventListener() {} },
    addEventListener() {}, Image: class { constructor() { this.width = 100; this.height = 100; } },
    requestAnimationFrame() { return 0; }, cancelAnimationFrame() {},
    WebSocket: class { constructor() { this.readyState = 3; } send() {} close() {} } };
  sandbox.window = sandbox; sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(script, sandbox, { filename: 'index.html.js' });
  const fx = sandbox.__fx;
  fx.buildPlayers(); fx.resetPositions(0);
  fx.setPlaying(true); fx.setCount(0); fx.setKickoffOff(); fx.setJoy(0, 0);
  fx.setPlayers([fx.P]); // isola: sem bot
  fx.P.x = 80; fx.P.y = 520; fx.P.vx = fx.P.vy = 0;
  return fx;
}

const R=17, spd=b=>Math.hypot(b.vx,b.vy);
let fails=0;
function check(name,ok,extra){console.log((ok?'OK  ':'FAIL')+' '+name+(extra?' — '+extra:''));if(!ok)fails++;}
function run(fx,secs,per){const n=Math.round(secs*60);for(let i=0;i<n;i++){if(per)per(i);fx.step(1/60);}}
// 1 deslize puro igual meio de campo
{
  const a=makeGame();a.B.x=200;a.B.y=R;a.B.vx=400;a.B.vy=0;run(a,1);
  const b=makeGame();b.B.x=200;b.B.y=290;b.B.vx=400;b.B.vy=0;run(b,1);
  check('deslize grudado na parede = meio de campo',Math.abs(a.B.x-b.B.x)<0.01&&a.B.y===R,`dx parede=${(a.B.x-200).toFixed(1)} meio=${(b.B.x-200).toFixed(1)}`);
}
// 2 prensa diagonal e ao longo: bola acompanha
for(const [label,jx,jy,minDx] of [['diagonal',0.707,-0.707,200],['ao longo',0.958,-0.287,300]]){
  const fx=makeGame();fx.B.x=500;fx.B.y=R;fx.B.vx=fx.B.vy=0;
  fx.P.x=500;fx.P.y=R+53;fx.P.vx=fx.P.vy=0;fx.setJoy(jx,jy);
  let maxY=R,minDist=1e9;
  run(fx,2,()=>{maxY=Math.max(maxY,fx.B.y);minDist=Math.min(minDist,Math.hypot(fx.B.x-fx.P.x,fx.B.y-fx.P.y));});
  check(`prensa ${label} desliza junto`,fx.B.x-500>minDx&&maxY-R<2&&minDist>=52.9,
    `bola dx=${(fx.B.x-500).toFixed(0)}px/2s afastMax=${(maxY-R).toFixed(1)} distMin=${minDist.toFixed(1)}`);
}
// 3 rebote chute 45 e perpendicular: angulo/forca
{
  const fx=makeGame();fx.B.x=300;fx.B.y=90;fx.B.vx=452;fx.B.vy=-452;
  let out=null;
  for(let i=0;i<180&&!out;i++){const pvx=fx.B.vx,pvy=fx.B.vy;fx.step(1/60);
    if(pvy<0&&fx.B.vy>0)out={pvx,pvy,vx:fx.B.vx,vy:fx.B.vy};}
  const outDeg=Math.atan2(out.vy,out.vx)*180/Math.PI;
  const ret=Math.hypot(out.vx,out.vy)/Math.hypot(out.pvx,out.pvy);
  check('rebote chute 45deg quase espelhado e forte',outDeg>38&&outDeg<48&&ret>0.85,
    `saida=${outDeg.toFixed(1)}deg retencao=${(ret*100).toFixed(0)}%`);
}
{
  const fx=makeGame();fx.B.x=500;fx.B.y=90;fx.B.vx=0;fx.B.vy=-640;
  let out=null;
  for(let i=0;i<180&&!out;i++){const pvy=fx.B.vy;fx.step(1/60);
    if(pvy<0&&fx.B.vy>0)out={pvy,vy:fx.B.vy};}
  check('tabela perpendicular volta com forca',out&&out.vy/-out.pvy>0.8,
    `retNormal=${out?(out.vy/-out.pvy*100).toFixed(0):'-'}%`);
}
// 4 tabela passe perto volta perto do espelho
{
  const fx=makeGame();fx.B.x=400;fx.B.y=75;fx.B.vx=247;fx.B.vy=-247;
  let bounced=false,cross=null;
  for(let i=0;i<300;i++){const py=fx.B.y,pvy=fx.B.vy;fx.step(1/60);
    if(pvy<0&&fx.B.vy>0)bounced=true;
    if(bounced&&py<75&&fx.B.y>=75){cross=fx.B.x;break;}}
  check('tabela de passe perto retorna',cross!==null&&Math.abs(cross-516)<60,`volta x=${cross?cross.toFixed(0):'NUNCA'} espelho=516`);
}
// 5 paradinha
{
  const fx=makeGame();fx.B.x=500;fx.B.y=R;fx.B.vx=fx.B.vy=0;
  fx.P.x=500;fx.P.y=R+80;fx.P.vx=fx.P.vy=0;
  let maxDisp=0;
  run(fx,3,()=>{const ang=Math.atan2(fx.P.y-fx.B.y,fx.P.x-fx.B.x)+0.035;
    const tx=fx.B.x+Math.cos(ang)*70,ty=fx.B.y+Math.sin(ang)*70;
    const dx=tx-fx.P.x,dy=ty-fx.P.y,m=Math.hypot(dx,dy)||1;
    fx.setJoy(dx/m,dy/m);
    maxDisp=Math.max(maxDisp,Math.hypot(fx.B.x-500,fx.B.y-R));});
  check('paradinha estavel girando em volta',maxDisp<1,`deslocMax=${maxDisp.toFixed(2)}px`);
}
// 6 canto + trave + prensa no canto
{
  const fx=makeGame();fx.B.x=300;fx.B.y=300;fx.B.vx=-452;fx.B.vy=-452;
  let minX=1e9,minY=1e9,nan=false;
  run(fx,3,()=>{minX=Math.min(minX,fx.B.x);minY=Math.min(minY,fx.B.y);
    if(!isFinite(fx.B.x+fx.B.y))nan=true;});
  check('canto nao prende nem atravessa',!nan&&minX>=R-0.01&&minY>=R-0.01&&Math.hypot(fx.B.x-17,fx.B.y-17)>50,
    `min=(${minX.toFixed(1)},${minY.toFixed(1)}) final=(${fx.B.x.toFixed(0)},${fx.B.y.toFixed(0)})`);
}
{
  const fx=makeGame();fx.B.x=R;fx.B.y=R;fx.B.vx=fx.B.vy=0;
  fx.P.x=R+60;fx.P.y=R+60;fx.P.vx=fx.P.vy=0;fx.setJoy(-0.707,-0.707);
  let nan=false,minDist=1e9;
  run(fx,2,()=>{if(!isFinite(fx.B.x+fx.B.y+fx.P.x+fx.P.y))nan=true;
    minDist=Math.min(minDist,Math.hypot(fx.B.x-fx.P.x,fx.B.y-fx.P.y));});
  check('prensa no canto sem NaN/penetration',!nan&&minDist>=52.9&&fx.B.x>=R-0.01&&fx.B.y>=R-0.01,
    `bola=(${fx.B.x.toFixed(1)},${fx.B.y.toFixed(1)}) distMin=${minDist.toFixed(1)}`);
}
// 7 consistencia 10x
{
  const outs=new Set();
  for(let k=0;k<10;k++){const fx=makeGame();fx.B.x=300;fx.B.y=90;fx.B.vx=452;fx.B.vy=-452;
    for(let i=0;i<180;i++){const pvy=fx.B.vy;fx.step(1/60);
      if(pvy<0&&fx.B.vy>0){outs.add(fx.B.vx.toFixed(4)+'/'+fx.B.vy.toFixed(4));break;}}}
  check('consistencia rebote 10x identico',outs.size===1,[...outs].join(' '));
}
// 8 paridade cliente x servidor (constantes/formula da parede)
{
  const fs2=require('fs');
  const cli=fs2.readFileSync(process.env.HOME+'/workspace/futebol-x1-apk/assets/index.html','utf8');
  const srv=fs2.readFileSync(process.env.HOME+'/workspace/proactivity/futebol-x1-servidor/server.js','utf8');
  const ok=cli.includes('WALL_REST=0.88')&&srv.includes('WALL_REST = 0.88')&&
    (cli.match(/restByImpact\(imp,0\.45,WALL_REST,300\)/g)||[]).length===12&&
    (srv.match(/restByImpact\(imp, 0\.45, WALL_REST, 300\)/g)||[]).length===4&&
    cli.includes('function wallPinDrag')&&srv.includes('wallPinDrag(p)');
  check('paridade parede cliente/servidor/extrapolacao',ok);
}
console.log(fails?`\n${fails} FALHA(S)`:'\nTODOS OK');
process.exit(fails?1:0);
