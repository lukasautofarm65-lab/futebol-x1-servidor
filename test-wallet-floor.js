// Teste piso de carteira 10k/10k (ordem de Lucas 2026-12-14):
// conta nova nasce 10000/10000; existente abaixo do piso e
// completada na entrada; acima nao reduz; reentrada idempotente
// (nunca alem do piso); compra debita e reentrada recompleta.
// Uso: node test-wallet-floor.js
'use strict';
const http=require('http'),net=require('net'),fs=require('fs'),os=require('os'),
 path=require('path'),crypto=require('crypto');
let passed=0,failed=0;
function check(n,c,x){if(c){passed++;console.log('  PASS '+n+(x?' — '+x:''));}
 else{failed++;console.log('  FAIL '+n+(x?' — '+x:''));}}
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const sha256=s=>crypto.createHash('sha256').update(String(s)).digest('hex');
const tmpDir=fs.mkdtempSync(path.join(os.tmpdir(),'x1-piso-'));
// ---------- cliente WebSocket minimo (padrao test-v204) ----------
class Client {
  constructor(port, name) { this.port = port; this.name = name; this.msgs = []; this.waiters = []; }
  connect() {
    return new Promise((resolve, reject) => {
      const key = crypto.randomBytes(16).toString('base64');
      const sock = net.connect(this.port, '127.0.0.1', () => {
        sock.write('GET / HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\n' +
          'Connection: Upgrade\r\nSec-WebSocket-Key: ' + key +
          '\r\nSec-WebSocket-Version: 13\r\n\r\n');
      });
      this.sock = sock;
      let buf = Buffer.alloc(0), upgraded = false;
      sock.on('data', chunk => {
        buf = Buffer.concat([buf, chunk]);
        if (!upgraded) {
          const idx = buf.indexOf('\r\n\r\n');
          if (idx < 0) return;
          upgraded = true; buf = buf.subarray(idx + 4); resolve();
        }
        for (;;) {
          if (buf.length < 2) return;
          let len = buf[1] & 0x7f, off = 2;
          if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
          else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); off = 10; }
          if (buf.length < off + len) return;
          const payload = buf.subarray(off, off + len).toString('utf8');
          buf = buf.subarray(off + len);
          let m; try { m = JSON.parse(payload); } catch (e) { continue; }
          this.msgs.push(m);
          this.waiters = this.waiters.filter(w => !w(m));
        }
      });
      sock.on('error', reject);
    });
  }
  send(obj) {
    const payload = Buffer.from(JSON.stringify(obj));
    const mask = crypto.randomBytes(4);
    let head;
    if (payload.length < 126) { head = Buffer.alloc(2); head[1] = 0x80 | payload.length; }
    else { head = Buffer.alloc(4); head[1] = 0x80 | 126; head.writeUInt16BE(payload.length, 2); }
    head[0] = 0x81;
    const masked = Buffer.from(payload);
    for (let i = 0; i < masked.length; i++) masked[i] ^= mask[i & 3];
    this.sock.write(Buffer.concat([head, mask, masked]));
  }
  waitFor(pred, timeout = 8000) {
    const found = this.msgs.find(pred);
    if (found) return Promise.resolve(found);
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(this.name + ': timeout')), timeout);
      this.waiters.push(m => { if (pred(m)) { clearTimeout(t); resolve(m); return true; } return false; });
    });
  }
  clear() { this.msgs = []; }
  close() { try { this.sock.destroy(); } catch (e) {} }
}
async function ask(client, msg, pred) {
  client.clear();
  client.send(msg);
  return client.waitFor(pred || (m => m.t.startsWith('rank_')));
}
const isWalletOrError = m => m.t === 'rank_wallet' || m.t === 'rank_error';
const isGiftOrError = m => m.t === 'rank_gift_ok' || m.t === 'rank_error';

function freePort() {
  return new Promise(resolve => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
}
function httpGet(port, p) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: p }, res => {
      let body = '';
      res.on('data', c => body += c);
      res.on('end', () => resolve({ status: res.statusCode, body }));
    }).on('error', reject);
  });
}


function makePlayer(o){const now=Date.now();return{id:o.id,name:o.name,points:0,
 pointsReachedAt:now,createdAt:now,tokenHash:sha256(o.token),tokenIssuedAt:now,
 recoveryHash:sha256('rec-'+o.id),googleSub:null,emailVerified:false,email:null,
 stats:{w:0,d:0,l:0,gf:0,ga:0,streak:0,bestStreak:0,peakPoints:0},
 achievements:{},history:[],evolution:[{at:now,points:0}],
 coins:o.coins,diamonds:o.diamonds,skinsOwned:['arena_azul'],
 equippedSkin:'arena_azul',friends:[],blocked:[],missions:null,
 daily:{lastDay:'',streak:0},shopState:{lastFirstPurchaseDay:'',giftReqs:{}}};}
(async()=>{
 // unitario
 process.env.RANKED_DATA_FILE=path.join(tmpDir,'unit.json');
 delete require.cache[require.resolve('./server.js')];
 const S=require('./server.js');
 check('WALLET_FLOOR=10000',S.WALLET_FLOOR===10000);
 const p1={coins:340,diamonds:20};
 check('abaixo do piso completa',S.applyWalletFloor(p1)===true&&p1.coins===10000&&p1.diamonds===10000);
 check('idempotente no piso',S.applyWalletFloor(p1)===false&&p1.coins===10000&&p1.diamonds===10000);
 const p2={coins:15000,diamonds:12345};
 check('acima do piso nao reduz',S.applyWalletFloor(p2)===false&&p2.coins===15000&&p2.diamonds===12345);
 const p3={coins:9999,diamonds:10001};
 S.applyWalletFloor(p3);
 check('misto: completa so o que falta',p3.coins===10000&&p3.diamonds===10001);
 // integracao servidor real
 const port=await freePort();
 const dataFile=path.join(tmpDir,'ranked.json');
 const db={players:{},matches:{},pendingNotices:{},shopAudit:[]};
 db.players.p_low=makePlayer({id:'p_low',name:'Baixo',token:'tok-low',coins:340,diamonds:20});
 db.players.p_high=makePlayer({id:'p_high',name:'Alto',token:'tok-high',coins:20000,diamonds:15000});
 fs.writeFileSync(dataFile,JSON.stringify(db));
 const srv=require('child_process').spawn('node',['server.js'],{cwd:__dirname,
  env:Object.assign({},process.env,{PORT:String(port),RANKED_DATA_FILE:dataFile}),
  stdio:['ignore','pipe','pipe']});
 let srvErr='';srv.stderr.on('data',d=>srvErr+=d);
 try{
  for(let i=0;i<50;i++){try{const h=await httpGet(port,'/health');
   if(h.status===200)break;}catch(e){}await sleep(150);}
  const auth=(c,msg)=>ask(c,Object.assign({t:'rank_auth',clientVersion:212},msg),
   x=>x.t==='rank_auth_ok'||x.t==='rank_error');
  // conta nova
  const n=new Client(port,'N');await n.connect();
  let m=await auth(n,{name:'NovoPiso'});
  check('conta nova nasce 10000/10000',m.t==='rank_auth_ok'&&
   m.profile.coins===10000&&m.profile.diamonds===10000,
   m.profile&&m.profile.coins+'/'+m.profile.diamonds);
  const newId=m.playerId,newToken=m.token;
  // compra debita normalmente (bola classica 250 coins)
  m=await ask(n,{t:'rank_buy_item',item:'ball_classica'},isWalletOrError);
  check('compra debita 250 (cashback 1a compra +50 = 9800)',m.t==='rank_wallet'&&m.profile.coins===9800,
   m.profile&&String(m.profile.coins));
  n.close();
  // reentrada recompleta ate o piso, sem passar dele
  const n2=new Client(port,'N2');await n2.connect();
  m=await auth(n2,{name:'NovoPiso',playerId:newId,token:newToken});
  check('reentrada recompleta 9800->10000',m.profile.coins===10000&&m.profile.diamonds===10000,
   m.profile.coins+'/'+m.profile.diamonds);
  n2.close();
  const n3=new Client(port,'N3');await n3.connect();
  m=await auth(n3,{name:'NovoPiso',playerId:newId,token:newToken});
  check('reentrada de novo nao passa do piso',m.profile.coins===10000&&m.profile.diamonds===10000);
  n3.close();
  // existente abaixo do piso
  const a=new Client(port,'A');await a.connect();
  m=await auth(a,{name:'Baixo',playerId:'p_low',token:'tok-low'});
  check('existente 340/20 -> 10000/10000 na entrada',
   m.profile.coins===10000&&m.profile.diamonds===10000);
  a.close();
  // existente acima do piso
  const b=new Client(port,'B');await b.connect();
  m=await auth(b,{name:'Alto',playerId:'p_high',token:'tok-high'});
  check('existente acima mantem 20000/15000',
   m.profile.coins===20000&&m.profile.diamonds===15000,
   m.profile.coins+'/'+m.profile.diamonds);
  b.close();
  // persistiu no arquivo
  await sleep(200);
  const saved=JSON.parse(fs.readFileSync(dataFile,'utf8'));
  check('saldos persistem no arquivo',saved.players.p_low.coins===10000&&
   saved.players.p_low.diamonds===10000&&saved.players[newId].coins===10000);
 }finally{srv.kill('SIGTERM');}
 if(srvErr)console.log('srv stderr:',srvErr.slice(0,400));
 console.log('\n'+passed+' PASS, '+failed+' FAIL');
 process.exit(failed?1:0);
})().catch(e=>{console.error(e);process.exit(1);});
