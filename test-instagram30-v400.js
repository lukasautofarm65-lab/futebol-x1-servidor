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
// v4.00 evento Instagram +30 diamantes 1x por conta
function makePlayer(o){const now=Date.now();return{id:o.id,name:o.name,points:0,
 pointsReachedAt:now,createdAt:now,tokenHash:sha256(o.token),tokenIssuedAt:now,
 recoveryHash:sha256('rec-'+o.id),googleSub:null,emailVerified:false,email:null,
 stats:{w:0,d:0,l:0,gf:0,ga:0,streak:0,bestStreak:0,peakPoints:0},
 achievements:{},history:[],evolution:[{at:now,points:0}],
 coins:0,diamonds:o.diamonds,skinsOwned:['arena_azul'],
 equippedSkin:'arena_azul',friends:[],blocked:[],missions:null,
 daily:{lastDay:'',streak:0},shopState:{lastFirstPurchaseDay:'',giftReqs:{}}};}
(async()=>{
 const port=await freePort();
 const dataFile=path.join(tmpDir,'ranked.json');
 const db={players:{},matches:{},pendingNotices:{},shopAudit:[]};
 db.players.p_old=makePlayer({id:'p_old',name:'Antigo',token:'tok-old',diamonds:6000});
 fs.writeFileSync(dataFile,JSON.stringify(db));
 const srv=require('child_process').spawn('node',['server.js'],{cwd:__dirname,
  env:Object.assign({},process.env,{PORT:String(port),RANKED_DATA_FILE:dataFile}),
  stdio:['ignore','pipe','pipe']});
 let srvErr='';srv.stderr.on('data',d=>srvErr+=d);
 try{
  for(let i=0;i<50;i++){try{const h=await httpGet(port,'/health');
   if(h.status===200)break;}catch(e){}await sleep(150);}
  const auth=(c,msg)=>ask(c,Object.assign({t:'rank_auth',clientVersion:400},msg),
   x=>x.t==='rank_auth_ok'||x.t==='rank_error');
  const c=new Client(port,'C');await c.connect();
  let m=await auth(c,{playerId:'p_old',token:'tok-old'});
  check('auth conta antiga (sem campo) ok',m.t==='rank_auth_ok');
  check('profile instagramEventClaimed=false',m.profile.instagramEventClaimed===false);
  const antes=m.profile.diamonds;
  m=await ask(c,{t:'rank_instagram_claim400'},isWalletOrError);
  check('1o resgate +30',m.t==='rank_wallet'&&m.instagramEvent400==='claimed'&&
   m.reward&&m.reward.diamonds===30&&m.profile.diamonds===antes+30,
   antes+'->'+(m.profile&&m.profile.diamonds));
  check('profile claimed=true apos resgate',m.profile.instagramEventClaimed===true);
  m=await ask(c,{t:'rank_instagram_claim400'},isWalletOrError);
  check('2o resgate NAO credita',m.instagramEvent400==='already'&&
   !m.reward&&m.profile.diamonds===antes+30);
  m=await ask(c,{t:'rank_instagram_claim400'},isWalletOrError);
  check('3o resgate NAO credita',m.profile.diamonds===antes+30);
  // outra conta resgata normal
  const n=new Client(port,'N');await n.connect();
  m=await auth(n,{name:'NovoInsta'});
  const antesN=m.profile.diamonds;
  m=await ask(n,{t:'rank_instagram_claim400'},isWalletOrError);
  check('outra conta credita +30',m.instagramEvent400==='claimed'&&
   m.profile.diamonds===antesN+30,antesN+'->'+m.profile.diamonds);
  c.close();n.close();
 }catch(e){check('excecao',false,e.message+' '+srvErr.slice(-300));}
 srv.kill();
 console.log('instagram30-v400: '+passed+'/'+(passed+failed));
 process.exit(failed?1:0);
})();
