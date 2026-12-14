// Teste da loja v2.12 do X1 ARENA (so servidor): skins de
// conquista + limitada de temporada, oferta do dia (-30%),
// cashback de 1a compra/dia, presente p/ amigo idempotente,
// conjuntos/titulos, profile.shop, MIN_CLIENT_VERSION=211.
// Unitario importa server.js com RANKED_DATA_FILE temporario
// (pending no boot concede conquista); integracao sobe o
// servidor real (2 instancias: prazo vigente e prazo vencido
// via SHOP_SEASONAL_ENDS_AT, env so de teste/ops).
// Uso: node test-shop-v211.js
'use strict';
const { spawn } = require('child_process');
const http = require('http');
const net = require('net');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

let passed = 0, failed = 0;
function check(name, cond, extra) {
  if (cond) { passed++; console.log('  PASS ' + name + (extra ? ' — ' + extra : '')); }
  else { failed++; console.log('  FAIL ' + name + (extra ? ' — ' + extra : '')); }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
const sha256 = s => crypto.createHash('sha256').update(String(s)).digest('hex');
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'x1-v212-'));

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

function makePlayer(o){const now=Date.now();return Object.assign({
 id:o.id,name:o.name,points:o.points||0,pointsReachedAt:now-86400000,
 createdAt:now-86400000,tokenHash:sha256(o.token),tokenIssuedAt:now,
 recoveryHash:sha256('recovery-'+o.id),googleSub:null,
 emailVerified:false,email:null,
 stats:{w:0,d:0,l:0,gf:0,ga:0,streak:0,bestStreak:0,peakPoints:0},
 achievements:{},history:[],evolution:[{at:now-86400000,points:0}],
 coins:o.coins==null?5000:o.coins,diamonds:o.diamonds==null?500:o.diamonds,
 skinsOwned:o.skinsOwned||['arena_azul'],equippedSkin:o.equippedSkin||'arena_azul',
 friends:[],blocked:[],missions:null,daily:{lastDay:'',streak:0},
 shopState:{lastFirstPurchaseDay:'',giftReqs:{}}},o.extra||{});}
(async()=>{
 // unitario: catalogo + migracao
 process.env.RANKED_DATA_FILE=path.join(tmpDir,'unit.json');
 delete require.cache[require.resolve('./server.js')];
 const S=require('./server.js');
 const ids=Object.keys(S.SKIN_CATALOG);
 check('catalogo 26 skins',ids.length===26,ids.length+'');
 check('MIN_CLIENT 212',S.MIN_CLIENT_VERSION===212);
 const cos=Object.values(S.COSMETIC_CATALOG);
 check('cosmeticos 45 (11+10+10+8+6)',cos.length===45,cos.length+'');
 check('sem preco BRL/diamante real',!JSON.stringify(S.COSMETIC_CATALOG).includes('BRL'));
 const audit=[{type:'purchase',playerId:'p_old',skin:'fogo',currency:'diamonds',pricePaid:84,at:1}];
 const old=makePlayer({id:'p_old',name:'Old',token:'t1',coins:100,diamonds:10,
  skinsOwned:['neon','classicoazul','fogo','brasil','conq_gols','mestre'],
  equippedSkin:'fogo',points:2100});
 const mig=S.migrateLegacySkins(old,audit);
 check('migracao remove antigas',!old.skinsOwned.includes('fogo')&&!old.skinsOwned.includes('neon'));
 check('reembolso audit 84d + tabela 300c',mig.refundDiamonds===84&&mig.refundCoins===800,
  mig.refundDiamonds+'d/'+mig.refundCoins+'c');
 check('saldo reembolsado',old.diamonds===94&&old.coins===900);
 check('equipada antiga -> arena_azul',old.equippedSkin==='arena_azul');
 check('mestre preservada',old.skinsOwned.includes('mestre'));
 const mig2=S.migrateLegacySkins(old,audit);
 check('migracao idempotente',mig2.refundCoins===0&&mig2.refundDiamonds===0&&old.diamonds===94);
 const norm=S.normalizePlayer(makePlayer({id:'p_n',name:'N',token:'t2',
  skinsOwned:['eclipse'],equippedSkin:'eclipse',coins:0,diamonds:0}),[]);
 check('normalize reembolsa tabela 150d',norm.diamonds===150&&norm.equippedSkin==='arena_azul');
 check('favorito valido/invalido',S.validFavoriteKey('skin:mestre')&&
  S.validFavoriteKey('ball_dourada')&&!S.validFavoriteKey('skin:fogo')&&
  !S.validFavoriteKey('hack'));
 // integracao servidor real
 const port=await freePort();
 const dataFile=path.join(tmpDir,'ranked.json');
 const db={players:{},matches:{},pendingNotices:{},shopAudit:[]};
 db.players.p_a=makePlayer({id:'p_a',name:'Ana212',token:'tok-a'});
 db.players.p_b=makePlayer({id:'p_b',name:'Beto212',token:'tok-b',coins:10,diamonds:0});
 fs.writeFileSync(dataFile,JSON.stringify(db));
 const srv=require('child_process').spawn('node',['server.js'],{
  cwd:__dirname,env:Object.assign({},process.env,{PORT:String(port),
   RANKED_DATA_FILE:dataFile}),stdio:['ignore','pipe','pipe']});
 let srvErr='';srv.stderr.on('data',d=>srvErr+=d);
 try{
  for(let i=0;i<50;i++){try{const h=await httpGet(port,'/health');
   if(h.status===200)break;}catch(e){}await sleep(150);}
  const health=JSON.parse((await httpGet(port,'/health')).body);
  check('health minClient 212',health.minClientVersion===212);
  const a=new Client(port,'A');await a.connect();
  let m=await ask(a,{t:'rank_auth',name:'Ana212',playerId:'p_a',token:'tok-a',clientVersion:212},
   x=>x.t==='rank_auth_ok'||x.t==='rank_error');
  check('auth ok',m.t==='rank_auth_ok');
  check('perfil cosmeticos padrao',m.profile.equippedCosmetics.ball==='ball_arena'&&
   m.profile.cosmeticsOwned.includes('celeb_confetes'));
  const coins0=m.profile.coins,dia0=m.profile.diamonds;
  m=await ask(a,{t:'rank_buy_item',item:'ball_dourada'},isWalletOrError);
  check('compra bola debita 70d e equipa',m.t==='rank_wallet'&&
   m.profile.diamonds===dia0-70&&m.profile.equippedCosmetics.ball==='ball_dourada',
   JSON.stringify(m.profile&&m.profile.diamonds));
  const dia1=m.profile.diamonds;
  m=await ask(a,{t:'rank_buy_item',item:'ball_dourada'},isWalletOrError);
  check('compra repetida idempotente',m.duplicate===true&&m.profile.diamonds===dia1);
  m=await ask(a,{t:'rank_buy_item',item:'trail_fogo'},isWalletOrError);
  check('compra rastro equipa',m.profile.equippedCosmetics.trail==='trail_fogo');
  m=await ask(a,{t:'rank_equip_item',type:'trail',item:null},isWalletOrError);
  check('desequipar rastro',m.profile.equippedCosmetics.trail===null);
  m=await ask(a,{t:'rank_equip_item',type:'emoji',item:'emoji_troll'},isWalletOrError);
  check('equipar nao possuido recusado',m.t==='rank_error');
  m=await ask(a,{t:'rank_buy_item',item:'emoji_troll'},isWalletOrError);
  check('compra emoji equipa',m.profile.equippedCosmetics.emoji==='emoji_troll');
  m=await ask(a,{t:'rank_buy_item',item:'portal_dourado'},isWalletOrError);
  check('compra portal equipa',m.profile.equippedCosmetics.portal==='portal_dourado');
  m=await ask(a,{t:'rank_buy_item',item:'celeb_fogos'},isWalletOrError);
  check('compra comemoracao equipa',m.profile.equippedCosmetics.celebration==='celeb_fogos');
  m=await ask(a,{t:'rank_toggle_favorite',item:'skin:mestre'},isWalletOrError);
  check('favorito skin persiste no perfil',m.profile.favorites.includes('skin:mestre'));
  m=await ask(a,{t:'rank_toggle_favorite',item:'ball_dourada'},isWalletOrError);
  check('favorito item persiste',m.profile.favorites.includes('ball_dourada'));
  m=await ask(a,{t:'rank_toggle_favorite',item:'ball_dourada'},isWalletOrError);
  check('desfavoritar',!m.profile.favorites.includes('ball_dourada'));
  m=await ask(a,{t:'rank_buy_item',item:'diamantes_950'},isWalletOrError);
  check('pacote diamantes nao existe p/ compra',m.t==='rank_error');
  m=await ask(a,{t:'rank_buy_skin',skin:'fogo'},isWalletOrError);
  check('skin antiga nao compravel',m.t==='rank_error');
  const b=new Client(port,'B');await b.connect();
  m=await ask(b,{t:'rank_auth',name:'Beto212',playerId:'p_b',token:'tok-b',clientVersion:212},
   x=>x.t==='rank_auth_ok'||x.t==='rank_error');
  // piso 10k/10k (2026-12-14): conta pobre entra completada,
  // entao a compra que antes era 'insufficient' agora debita.
  check('piso 10k na entrada da conta pobre',m.profile.coins===10000&&m.profile.diamonds===10000,
   m.profile.coins+'/'+m.profile.diamonds);
  m=await ask(b,{t:'rank_buy_item',item:'ball_classica'},isWalletOrError);
  check('compra com piso debita (250-cashback50)',m.t==='rank_wallet'&&m.profile.coins===9800,
   m.profile&&String(m.profile.coins));
  a.close();b.close();
 }finally{srv.kill('SIGTERM');}
 if(srvErr)console.log('srv stderr:',srvErr.slice(0,400));
 console.log('\n'+passed+' PASS, '+failed+' FAIL');
 process.exit(failed?1:0);
})().catch(e=>{console.error(e);process.exit(1);});
