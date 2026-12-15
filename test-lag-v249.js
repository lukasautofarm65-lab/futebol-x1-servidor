// v2.49 lag da bola online: relogio/horizonte, estado duplicado,
// camada visual em hitch e snapshot do servidor sem duplicar tick.
'use strict';
const fs = require('fs'), vm = require('vm');
process.env.RANKED_DATA_FILE = '/tmp/x1-lag-v249-ranked.json';
const html = fs.readFileSync(process.env.HOME + '/workspace/futebol-x1-apk/assets/index.html', 'utf8');
let script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
script += `;globalThis.__fx={online,B,P,C,onlineClockSample,onlineHorizon,onlineStateStale,onlineVis,onlineFwdBall};`;
const ctxStub = new Proxy({ canvas: { width: 900, height: 430 },
  measureText: () => ({ width: 50 }), createLinearGradient: () => ({ addColorStop() {} }),
  createRadialGradient: () => ({ addColorStop() {} }), createPattern: () => ({}),
  getImageData: () => ({ data: new Uint8ClampedArray(4) }) },
  { get(t,k){ if(k in t) return t[k]; return () => {}; }, set(t,k,v){ t[k]=v; return true; } });
function makeEl(id){ const el={id,value:'',textContent:'',innerHTML:'',dataset:{},style:{},offsetWidth:100,offsetHeight:100,clientWidth:900,clientHeight:430,width:900,height:430,disabled:false,
 classList:{add(){},remove(){},toggle(){},contains(){return false;}},addEventListener(){},setPointerCapture(){},setAttribute(){},getAttribute(){return null;},
 getBoundingClientRect(){return{left:0,top:0,width:900,height:430};},querySelector(){return makeEl('q');},querySelectorAll(){return[];},
 appendChild(c){return c;},prepend(c){return c;},removeChild(){},replaceChildren(){},remove(){},click(){},focus(){},blur(){},children:[],childNodes:[],getContext(){return ctxStub;}};
 return new Proxy(el,{get(t,k){if(k in t)return t[k];return()=>makeEl(String(k));},set(t,k,v){t[k]=v;return true;}}); }
const els={};
const sandbox={console,setTimeout,clearTimeout,setInterval,clearInterval,performance,URLSearchParams,Math,JSON,
 innerWidth:900,innerHeight:430,devicePixelRatio:2,location:{search:''},
 localStorage:{_:{},getItem(k){return this._[k]||null;},setItem(k,v){this._[k]=v;}},
 document:{hidden:false,getElementById:id=>els[id]||(els[id]=makeEl(id)),querySelector:()=>makeEl('q'),querySelectorAll:()=>[],createElement:()=>makeEl('c'),body:makeEl('body'),documentElement:makeEl('html'),addEventListener(){}},
 addEventListener(){},Image:class{constructor(){this.width=100;this.height=100;}},
 requestAnimationFrame(){return 0;},cancelAnimationFrame(){},WebSocket:class{}};
sandbox.window=sandbox;sandbox.globalThis=sandbox;
vm.createContext(sandbox);vm.runInContext(script,sandbox,{filename:'index.html.js'});
const fx=sandbox.__fx;
let passed=0,failed=0;
const check=(name,cond,extra)=>{ if(cond){passed++;console.log('  OK  '+name+(extra?' — '+extra:''));}
 else{failed++;console.log('  FALHA '+name+(extra?' — '+extra:''));} };
const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));

// Baseline v2.48 reproduzido: wallOff=null + passo de 3ms nunca
// alcanca epoch-performance; horizonte fica 0.
for(const rtt of [60,120,200]){
  let wallOff=null,bestRtt=null;const epoch=1765760000000,perf0=10000;
  for(let i=0;i<50;i++){const ts=perf0+i*200,nowP=ts+rtt,st=epoch+i*200+rtt/2;
    const sampleOff=st-(ts+nowP)/2;
    if(wallOff===null||bestRtt===null||rtt<bestRtt){wallOff+=clamp(sampleOff-wallOff,-3,3);bestRtt=rtt;}
    else{bestRtt+=(rtt-bestRtt)*0.01;wallOff+=(sampleOff-wallOff)*0.02;}}
  const hz=clamp(((perf0+10000+rtt/2)-(epoch+10000-wallOff))/1000,0,.25);
  check(`baseline v2.48 horizonte zerado RTT${rtt}`,hz===0,`alvo atrasado ${(640*rtt/2000).toFixed(1)}px a 640px/s`);
}
// v2.49: primeira amostra inicializa; horizonte = transito.
for(const rtt of [0,60,120,200]){
  fx.online.wallOff=null;fx.online.bestRtt=null;fx.online.diag.horizonMaxMs=0;
  const epoch=1765760000000,perf0=10000;
  for(let i=0;i<10;i++){const ts=perf0+i*200;fx.onlineClockSample(epoch+i*200+rtt/2,ts,ts+rtt,rtt);}
  const hz=fx.onlineHorizon({st:epoch+10000},perf0+10000+rtt/2);
  check(`v2.49 horizonte RTT${rtt}`,Math.abs(hz-rtt/2000)<0.002,`hz=${(hz*1000).toFixed(1)}ms esperado=${rtt/2}ms`);
}
// Jitter: amostras alternadas nao saltam o offset de uma vez.
{
  fx.online.wallOff=null;fx.online.bestRtt=null;
  const epoch=1765760000000;let maxStep=0,prev=null;
  for(let i=0;i<60;i++){const rtt=i%2?160:50,ts=20000+i*200;
    fx.onlineClockSample(epoch+i*200+rtt/2+(i%2?25:-10),ts,ts+rtt,rtt);
    if(prev!==null)maxStep=Math.max(maxStep,Math.abs(fx.online.wallOff-prev));prev=fx.online.wallOff;}
  check('jitter offset sem salto >3ms apos init',maxStep<=3.001,`maxStep=${maxStep.toFixed(2)}ms`);
}
// Estado duplicado/fora de ordem/reconexao.
{
  fx.online.lastTick=100;fx.online.lastSnapSeq=50;fx.online.stateAt=10000;
  check('state tick antigo descartado',fx.onlineStateStale({tick:99,ss:51},10100)===true);
  check('state mesmo tick duplicado descartado',fx.onlineStateStale({tick:100,ss:50},10100)===true);
  check('state mesmo tick ss maior aceito',fx.onlineStateStale({tick:100,ss:51},10100)===false);
  check('state mesmo tick apos silencio aceito (reconexao)',fx.onlineStateStale({tick:100,ss:50},10600)===false);
  check('state tick novo aceito',fx.onlineStateStale({tick:101,ss:51},10100)===false);
}
// Camada visual: hitch 100ms anda o tempo todo, sem clamp 34px.
{
  const o={x:64,y:0,_vx:0,_vy:0};fx.onlineVis(o,640,0,0.1,false);
  check('onlineVis hitch100ms acompanha alvo',Math.abs(o.x-o._vx)<12,`visual=${o._vx.toFixed(1)} alvo=64`);
  const o2={x:40,y:0,_vx:0,_vy:0};fx.onlineVis(o2,0,0,1/60,false);
  check('onlineVis correcao40px sem teleporte 1 frame',o2._vx>0&&o2._vx<20,`visual=${o2._vx.toFixed(1)}px/frame`);
  const o3={x:200,y:0,_vx:0,_vy:0};fx.onlineVis(o3,0,0,1/60,false);
  check('onlineVis teleporte real cola',o3._vx===200);
}
// Servidor: snapshot ss crescente, mesmo tick nao duplica,
// kick/reject com st da fronteira do tick.
{
  const {Match}=require('./server.js');
  const sent=[[],[]];
  const mk=side=>({gone:false,socket:{destroyed:false,writableLength:0,write(buf){
    let len=buf[1]&0x7f,off=2;if(len===126){len=buf.readUInt16BE(2);off=4;}
    try{sent[side].push(JSON.parse(buf.subarray(off,off+len).toString('utf8')));}catch(e){}}}});
  const m=new Match(mk(0),mk(1));clearInterval(m.timer);
  m.tick=10;m._tickAt=1765760000000;m.broadcastState();m.broadcastState();
  m.tick=11;m._tickAt+=16;m.broadcastState();
  const states=sent[0].filter(x=>x.t==='state');
  check('servidor snapshot sem duplicar tick',states.length===2&&states[0].ss===1&&states[1].ss===2,
    `states=${states.length} ss=${states.map(x=>x.ss).join(',')} dupDiag=${m.diag.dupSnaps}`);
  m.ball.x=500;m.ball.y=290;m.ball.vx=640;m.ball.vy=0;m.broadcastKick(0,640,7);
  const kick=sent[0].find(x=>x.t==='kick');
  check('kick st=fronteira do tick',kick&&kick.st===m._tickAt,`st=${kick&&kick.st}`);
  m.sendKickReject(0,8,640,'no_contact');
  const rej=sent[0].find(x=>x.t==='kick_reject');
  check('kick_reject st=fronteira do tick',rej&&rej.st===m._tickAt,`st=${rej&&rej.st}`);
  // reject dentro do step nao rouba o tick do state pos-integracao
  m.tick=12;m._tickAt+=16;m._inPhysics=true;m._lastRejectSnap=0;
  const before=sent[0].filter(x=>x.t==='state').length;
  m.sendKickReject(0,9,640,'no_contact');
  check('reject no step sem state pre-integracao',
    sent[0].filter(x=>x.t==='state').length===before);
  m._inPhysics=false;
}
// Guardas de fonte das correcoes v2.49
{
 const cs=require('fs').readFileSync(require('path').join(__dirname,'../../futebol-x1-apk/assets/index.html'),'utf8');
 const ss=require('fs').readFileSync(require('path').join(__dirname,'server.js'),'utf8');
 check('cliente watchdog estado velho',cs.includes('performance.now()-online.stateAt>500'));
 check('cliente horizonte logico catch-up',cs.includes('nowMs+_k*TICK*1000'));
 check('servidor claim fora do rate-limit',ss.includes("msg.t !== 'kick_fire'"));
 check('servidor backpressure 1024',ss.includes('queued > 1024'));
}
console.log(failed?`\n${failed} FALHA(S)`:`\nTODOS OK (${passed})`);
process.exit(failed?1:0);
