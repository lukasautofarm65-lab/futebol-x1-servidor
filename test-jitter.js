// Sim online: script REAL do jogo + servidor real, proxy com
// atraso+jitter nos dois sentidos. Uso:
//   DELAY=125 JITTER=40 node /tmp/sim.js           (RTT ~250+-80)
//   HTML_PATH=/tmp/index-v162.html DELAY=125 JITTER=40 node /tmp/sim.js
'use strict';
const fs = require('fs'); const path = require('path');
const vm = require('vm'); const net = require('net');
const { spawn } = require('child_process');
const SRV = '/home/hatch/workspace/proactivity/futebol-x1-servidor';
const PORT = 18093, PROXY_PORT = 18094;
const DELAY = Number(process.env.DELAY || 125);
const JITTER = Number(process.env.JITTER || 40);
const htmlPath = process.env.HTML_PATH ||
  '/home/hatch/workspace/futebol-x1-apk/assets/index.html';
const html = fs.readFileSync(htmlPath, 'utf8');
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
function ctxStub(){const b={canvas:null};return new Proxy(b,{
 get(t,k){if(k in t)return t[k];return(...a)=>({addColorStop(){},width:10});},
 set(t,k,v){t[k]=v;return true;}});}
function elStub(id){return{id:id||'',style:{},dataset:{},children:[],
 textContent:'',innerHTML:'',value:'',width:300,height:150,
 offsetWidth:120,offsetHeight:120,offsetLeft:0,offsetTop:0,
 clientWidth:800,clientHeight:400,
 classList:{_s:new Set(),add(c){this._s.add(c);},remove(c){this._s.delete(c);},
  toggle(c,f){if(f)this._s.add(c);else this._s.delete(c);},
  contains(c){return this._s.has(c);}},
 addEventListener(){},setPointerCapture(){},
 getBoundingClientRect:()=>({left:0,top:0,width:800,height:400}),
 querySelector:()=>elStub(),querySelectorAll:()=>[],closest:()=>null,
 getContext:()=>ctxStub()};}
const els=new Map(),store=new Map();
const sandbox={console,setTimeout,clearTimeout,setInterval,clearInterval,
 performance,URLSearchParams,WebSocket,innerWidth:800,innerHeight:400,
 devicePixelRatio:1,location:{search:''},
 localStorage:{getItem:k=>store.has(k)?store.get(k):null,
  setItem:(k,v)=>store.set(k,String(v))},
 document:{getElementById:id=>{if(!els.has(id))els.set(id,elStub(id));
   return els.get(id);},querySelectorAll:()=>[],createElement:()=>elStub()},
 addEventListener(){},requestAnimationFrame:()=>1,
 Image:class{constructor(){this.width=0;this.height=0;}}};
sandbox.window=sandbox;sandbox.globalThis=sandbox;
vm.createContext(sandbox);
vm.runInContext(script,sandbox,{filename:'index.html<script>'});
const evl=c=>vm.runInContext(c,sandbox);
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
let seed=42; const rnd=()=>{seed=(seed*1103515245+12345)%2147483648;return seed/2147483648;};
function delayProxy(){return net.createServer(client=>{
 const up=net.connect(PORT,'127.0.0.1');
 // fila ordenada com jitter: entrega nao passa na frente (TCP)
 const mkFwd=dst=>{let nextAt=0;return d=>{
   const copy=Buffer.from(d);
   const wait=Math.max(0,DELAY+(rnd()*2-1)*JITTER);
   const at=Math.max(Date.now()+wait,nextAt);nextAt=at;
   setTimeout(()=>{if(!dst.destroyed)dst.write(copy);},
     Math.max(0,at-Date.now()));};};
 const f1=mkFwd(up),f2=mkFwd(client);
 client.on('data',f1);up.on('data',f2);
 const kill=()=>{client.destroy();up.destroy();};
 client.on('error',kill);up.on('error',kill);
 client.on('close',kill);up.on('close',kill);});}
(async()=>{
 const srv=spawn(process.execPath,['server.js'],
  {env:{...process.env,PORT:String(PORT),BOT_FILL_MS:'60000',RANKED_DATA_FILE:'/tmp/x1-ranked-test.json'},
   cwd:SRV,stdio:['ignore','pipe','pipe']});
 const proxy=delayProxy();
 await new Promise(r=>proxy.listen(PROXY_PORT,'127.0.0.1',r));
 try{
  await sleep(2500);
  store.set('fx1server','ws://127.0.0.1:'+PROXY_PORT);
  sandbox.startOnlineQueue();
  await sleep(400);
  const rival=new WebSocket('ws://127.0.0.1:'+PORT);
  let rivalState=null;
  rival.onopen=()=>rival.send(JSON.stringify({t:'queue',name:'Rival'}));
  rival.onmessage=ev=>{const m=JSON.parse(ev.data);
    if(m.t==='state')rivalState=m;};
  const t0=Date.now();
  while(!evl('online.active')){
    if(Date.now()-t0>10000)throw new Error('nao pareou');
    await sleep(50);}
  console.log('pareado lado',evl('online.side'),
    '| RTT simulado ~'+(DELAY*2)+'ms jitter +-'+(JITTER*2)+'ms',
    '| html',path.basename(htmlPath));
  await sleep(1200); // ping estabiliza
  const frames=[];let phase=0,phaseAt=0,y0=0,respMs=null,dist1s=null,
    peakVy=0,revVyMs=null,revDistMs=null,yPeak=1e9,stopMs=null,
    yAtStop=null,pullAfter=0,maxJump=0,prevY=null;
  const runStart=Date.now();
  while(Date.now()-runStart<8000){
    const now=Date.now()-runStart;
    const y=evl('P.y'),vy=evl('P.vy');
    if(phase===0&&now>300){phase=1;phaseAt=now;y0=y;
      evl('joyVec.x=0;joyVec.y=-1');} // corre p/ cima
    else if(phase===1){
      if(respMs===null&&y0-y>5)respMs=now-phaseAt;
      peakVy=Math.min(peakVy,vy);
      if(dist1s===null&&now-phaseAt>=1000)dist1s=y0-y;
      if(now-phaseAt>1400){phase=2;phaseAt=now;yPeak=y;
        evl('joyVec.x=0;joyVec.y=1');} // inverte p/ baixo
    }else if(phase===2){
      yPeak=Math.min(yPeak,y);
      if(revVyMs===null&&vy>100)revVyMs=now-phaseAt;
      if(revDistMs===null&&y-yPeak>30)revDistMs=now-phaseAt;
      if(now-phaseAt>1400){phase=3;phaseAt=now;
        evl('joyVec.x=0;joyVec.y=0');sandbox.onlineSendInput(true);}
    }else if(phase===3){
      if(stopMs===null&&Math.abs(vy)<30){stopMs=now-phaseAt;yAtStop=y;}
      if(yAtStop!==null)pullAfter=Math.max(pullAfter,Math.abs(y-yAtStop));
    }
    sandbox.onlineStep(1/60);
    const ny=evl('P.y');
    if(prevY!==null&&now>500)maxJump=Math.max(maxJump,Math.abs(ny-prevY));
    prevY=ny;
    frames.push({t:now,y:ny,vy:evl('P.vy')});
    await sleep(16);
  }
  const ping=evl('online.ping');
  const srvMe=rivalState?rivalState.players[evl('online.side')]:null;
  console.log('resposta input->andar 5px:',respMs,'ms');
  console.log('distancia em 1s correndo:',dist1s&&Math.round(dist1s),
    'px (ideal ~245px c/ arranque k=11, teto 278)');
  console.log('velocidade pico:',Math.round(-peakVy),'px/s (teto 278)');
  console.log('inverter: vy>+100 em',revVyMs,'ms | voltar 30px em',revDistMs,'ms');
  console.log('soltar: frear |vy|<30 em',stopMs,'ms | puxao elastico apos parar:',
    pullAfter.toFixed(1),'px');
  console.log('maior salto/frame jogador:',maxJump.toFixed(1),'px');
  console.log('ping exibido:',ping?Math.round(ping)+'ms':'--');
  console.log('y final cliente',evl('P.y').toFixed(0),
    '| servidor',srvMe?srvMe.y:'?');
  rival.close();sandbox.onlineStop();srv.kill();proxy.close();
  process.exit(0);
 }catch(e){srv.kill();proxy.close();console.error('ERRO',e.message);process.exit(1);}
})();
