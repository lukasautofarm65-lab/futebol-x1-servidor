// v2.55 E2E: skin/loadout do oponente + emoji da partida.
// A=Supernova, B=Campo Verde, sala casual; matched traz
// opponentSkin dos dois lados; emoji A->B e B->A; spam barrado;
// emoji invalido barrado. Uso: node test-loadout-emoji-v255.js
'use strict';
const { spawn } = require('child_process');
const http = require('http'); const net = require('net');
const fs = require('fs'); const os = require('os');
const path = require('path'); const crypto = require('crypto');
let passed=0, failed=0;
function check(n,c,x){ if(c){passed++;console.log('  PASS '+n+(x?' — '+x:''));}
 else {failed++;console.log('  FAIL '+n+(x?' — '+x:''));} }
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const sha256=s=>crypto.createHash('sha256').update(String(s)).digest('hex');
const tmpDir=fs.mkdtempSync(path.join(os.tmpdir(),'x1-v255-'));
function freePort(){return new Promise(res=>{const s=net.createServer();
 s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>res(p));});});}
function httpGet(port,p){return new Promise((res,rej)=>{
 http.get({host:'127.0.0.1',port,path:p},r=>{let b='';
  r.on('data',c=>b+=c);r.on('end',()=>res({status:r.statusCode,body:b}));})
  .on('error',rej);});}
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
  waitFor(pred, timeout = 6000) {
    const found = this.msgs.find(pred);
    if (found) return Promise.resolve(found);
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(this.name + ': timeout')), timeout);
      this.waiters.push(m => { if (pred(m)) { clearTimeout(t); resolve(m); return true; } return false; });
    });
  }
  async request(obj, pred) {
    this.msgs = [];
    this.send(obj);
    return this.waitFor(pred);
  }
  close() { try { this.sock.destroy(); } catch (e) {} }
}

function makePlayer(o) {
  const now = Date.now();
  // historico coerente com stats (integridade do boot nao reclama)
  const st = o.stats || {};
  const history = [];
  for (let i = 0; i < (st.w || 0); i++)
    history.push({ matchId: 'seed-' + o.id + '-' + i, oppId: 'p_seed',
      oppName: 'Seed', oppRankName: 'Bronze',
      score: [1 + (i === 0 ? (st.gf || 0) - (st.w || 0) : 0), 0],
      result: 'win', at: now - 86400000, before: 0, delta: 0,
      after: o.points, reason: 'time' });
  return {
    id: o.id, name: o.name, points: o.points,
    pointsReachedAt: now - 86400000, createdAt: now - 86400000,
    tokenHash: sha256(o.token), tokenIssuedAt: now,
    recoveryHash: sha256('recovery-' + o.id),
    googleSub: null, emailVerified: false, email: null,
    stats: Object.assign({ w: 0, d: 0, l: 0, gf: 0, ga: 0, streak: 0,
      bestStreak: 0, peakPoints: o.points }, o.stats || {}),
    achievements: {}, history,
    evolution: [{ at: now - 86400000, points: o.points }],
    skinsOwned: ['arena_azul', o.skin || 'arena_azul'],
    equippedSkin: o.skin || 'arena_azul',
    ...(o.clubId !== undefined ? { clubId: o.clubId } : {}),
  };
}
function writeDb(file, players, extra) {
  const db = Object.assign({ players: {}, matches: {}, audit: [],
    reports: [], flags: [], pendingNotices: {} }, extra || {});
  for (const p of players) {
    db.players[p.id] = p;
    if (p.points) db.audit.push({ playerId: p.id, matchId: 'seed-' + p.id,
      before: 0, after: p.points, delta: p.points, reason: 'time',
      at: p.createdAt, origin: 'match' });
  }
  fs.writeFileSync(file, JSON.stringify(db));
}
async function startServer(port, dataFile) {
  const srv = spawn('node', ['server.js'], {
    cwd: __dirname,
    env: { ...process.env, PORT: String(port), RANKED_DATA_FILE: dataFile,
      GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '', PUBLIC_ORIGIN: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  srv.stderr.on('data', d => process.stdout.write('[srv!] ' + d));
  for (let i = 0; i < 50; i++) {
    try {
      const h = await httpGet(port, '/health');
      if (h.status === 200) return srv;
    } catch (e) { /* subindo */ }
    await sleep(150);
  }
  throw new Error('servidor nao subiu na porta ' + port);
}
async function auth(port, id, token, name) {
  const c = new Client(port, name);
  await c.connect();
  const ok = await c.request(
    { t: 'rank_auth', name, playerId: id, token, clientVersion: 250 },
    m => m.t === 'rank_auth_ok' || m.t === 'rank_error');
  if (ok.t !== 'rank_auth_ok') throw new Error('auth falhou p/ ' + name);
  c.auth = ok;
  return c;
}

async function main(){
  const players=[
    makePlayer({id:'p_vini',name:'Vini',points:60,token:'t-vini',skin:'supernova'}),
    makePlayer({id:'p_rival',name:'Rival',points:30,token:'t-rival',skin:'campo_verde'}),
  ];
  const file=path.join(tmpDir,'ranked.json'); writeDb(file,players);
  const port=await freePort();
  const srv=await startServer(port,file);
  try{
    const a=await auth(port,'p_vini','t-vini','Vini');
    const b=await auth(port,'p_rival','t-rival','Rival');
    a.send({t:'hello',name:'Vini'}); b.send({t:'hello',name:'Rival'});
    await sleep(200);
    a.msgs=[]; a.send({t:'create_room',visibility:'private'});
    const room=await a.waitFor(m=>m.t==='room');
    const code=room.room&&room.room.code;
    check('sala criada com codigo',!!code,code);
    b.send({t:'join_code',code});
    await sleep(400);
    a.msgs=[];b.msgs=[];
    a.send({t:'start_match'});
    const ma=await a.waitFor(m=>m.t==='matched');
    const mb=await b.waitFor(m=>m.t==='matched');
    check('A ve skin do oponente (campo_verde)',ma.opponentSkin==='campo_verde',ma.opponentSkin);
    check('B ve skin do oponente (supernova)',mb.opponentSkin==='supernova',mb.opponentSkin);
    check('loadout completo A',!!(ma.opponentLoadout&&ma.opponentLoadout.skin==='campo_verde'));
    check('loadout completo B',!!(mb.opponentLoadout&&mb.opponentLoadout.skin==='supernova'));
    a.msgs=[];b.msgs=[];
    a.send({t:'match_emoji',emoji:'🔥'});
    const ea=await a.waitFor(m=>m.t==='match_emoji');
    const eb=await b.waitFor(m=>m.t==='match_emoji');
    check('emoji A ecoa p/ A',ea.emoji==='🔥'&&ea.side===0);
    check('emoji A chega em B',eb.emoji==='🔥'&&eb.side===0);
    a.send({t:'match_emoji',emoji:'😂'}); // spam imediato
    await sleep(400);
    check('spam de emoji barrado (1,5s)',
      b.msgs.filter(m=>m.t==='match_emoji').length===1);
    await sleep(1300);
    a.msgs=[];b.msgs=[];
    b.send({t:'match_emoji',emoji:'😱'});
    const eb2=await b.waitFor(m=>m.t==='match_emoji');
    const ea2=await a.waitFor(m=>m.t==='match_emoji');
    check('emoji B ecoa p/ B',eb2.emoji==='😱'&&eb2.side===1);
    check('emoji B chega em A',ea2.emoji==='😱'&&ea2.side===1);
    await sleep(1600);
    a.msgs=[];b.msgs=[];
    a.send({t:'match_emoji',emoji:'💩'});
    await sleep(400);
    check('emoji fora da lista barrado',
      !b.msgs.some(m=>m.t==='match_emoji'));
    a.close();b.close();
  } finally { srv.kill(); }
  console.log(passed+'/'+(passed+failed));
  process.exit(failed?1:0);
}
main().catch(e=>{console.error(e);process.exit(1);});
