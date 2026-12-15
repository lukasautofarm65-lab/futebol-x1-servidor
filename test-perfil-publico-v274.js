// Teste do sistema ranqueado X1 ARENA v2.02 + login Google.
// Sobe o server.js real em porta livre com RANKED_DATA_FILE
// temporario; Google e testado com JWKS/token mock locais
// (chave RSA de teste) — login real com Gmail NAO e testado aqui,
// pois exige a credencial do Lucas no Google Cloud.
// Uso: node test-ranked-v202.js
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
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'x1-ranked-v202-'));

function freePort() {
  return new Promise(resolve => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
  });
}
function httpGet(port, p) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: p }, res => {
      let body = '';
      res.on('data', c => body += c);
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    }).on('error', reject);
  });
}

// ---------- cliente WebSocket minimo (padrao do test-rooms.js) ----------
class Client {
  constructor(port, name) { this.port = port; this.name = name; this.msgs = []; this.waiters = []; this.seq = 0; }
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
    // v2.04: fila ranqueada exige clientVersion>=211 no auth;
    // o cliente deste teste se declara atual (o bloqueio de
    // versao antiga e coberto pelo test-v204.js)
    if (obj.t === 'rank_auth' && obj.clientVersion === undefined)
      obj = { ...obj, clientVersion: 212 };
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
  clear() { this.msgs = []; }
  states() { return this.msgs.filter(m => m.t === 'state'); }
  close() { try { this.sock.destroy(); } catch (e) {} }
}
function drive(client, x, y) {
  const iv = setInterval(() =>
    client.send({ t: 'input', seq: ++client.seq, x, y, kick: false, pass: false }), 33);
  return () => clearInterval(iv);
}

// ---------- seed de contas (token conhecido, auditoria coerente) ----------
function makePlayer(o) {
  const now = Date.now();
  const p = {
    id: o.id, name: o.name, points: o.points,
    pointsReachedAt: o.pointsReachedAt || now - 86400000,
    createdAt: now - 86400000,
    tokenHash: sha256(o.token), tokenIssuedAt: o.tokenIssuedAt || now,
    recoveryHash: sha256('recovery-' + o.id),
    googleSub: null, emailVerified: false, email: null,
    stats: Object.assign({ w: 0, d: 0, l: 0, gf: 0, ga: 0, streak: 0,
      bestStreak: 0, peakPoints: o.points }, o.stats || {}),
    achievements: o.achievements || {},
    history: o.history || [],
    evolution: [{ at: now - 86400000, points: o.points }],
  };
  return p;
}
function seedAuditFor(p) {
  if (!p.points) return [];
  return [{ playerId: p.id, matchId: 'seed-' + p.id, before: 0,
    after: p.points, delta: p.points, reason: 'time',
    at: p.createdAt, origin: 'match' }];
}
function writeDb(file, players, extra) {
  const db = Object.assign({ players: {}, matches: {}, audit: [],
    reports: [], flags: [], pendingNotices: {} }, extra || {});
  for (const p of players) {
    db.players[p.id] = p;
    if (!extra || !extra.audit) db.audit.push(...seedAuditFor(p));
  }
  fs.writeFileSync(file, JSON.stringify(db));
  return db;
}
async function startServer(port, dataFile, env) {
  const srv = spawn('node', ['server.js'], {
    cwd: __dirname,
    env: { ...process.env, PORT: String(port), RANKED_DATA_FILE: dataFile,
      MATCH_SECONDS: '8', RECONNECT_GRACE_MS: '1200', SWEEP_MS: '500',
      GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '', PUBLIC_ORIGIN: '',
      ...(env || {}) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  srv.stdout.on('data', d => process.stdout.write('[srv] ' + d));
  srv.stderr.on('data', d => process.stderr.write('[srv!] ' + d));
  for (let i = 0; i < 50; i++) {
    try {
      const h = await httpGet(port, '/health');
      if (h.status === 200) return srv;
    } catch (e) { /* subindo */ }
    await sleep(150);
  }
  throw new Error('servidor nao subiu na porta ' + port);
}
async function health(port) {
  return JSON.parse((await httpGet(port, '/health')).body);
}
async function authSeeded(port, id, token, name) {
  const c = new Client(port, name);
  await c.connect();
  c.send({ t: 'rank_auth', name, playerId: id, token });
  const ok = await c.waitFor(m => m.t === 'rank_auth_ok' || m.t === 'rank_error');
  if (ok.t !== 'rank_auth_ok') throw new Error('auth falhou p/ ' + name + ': ' + JSON.stringify(ok));
  c.auth = ok;
  return c;
}
async function queuePair(a, b) {
  a.clear(); b.clear();
  a.send({ t: 'rank_queue', action: 'join' });
  await sleep(150);
  b.send({ t: 'rank_queue', action: 'join' });
  const ma = await a.waitFor(m => m.t === 'matched');
  const mb = await b.waitFor(m => m.t === 'matched');
  a.seq = 0; b.seq = 0;
  return [ma, mb];
}



(async()=>{
 const port=await freePort();
 const now=Date.now();
 const hist=[{oppId:'p_bronze',oppName:'BronzeZero',oppSkin:'arena_azul',result:'win',score:[3,1],delta:30,before:2470,after:2500,at:now-3600000,mode:'ranked'}];
 const bronze=makePlayer({id:'p_bronze',name:'BronzeZero',points:0,token:'t-bronze'});
 const mestre=makePlayer({id:'p_mestre',name:'MestreTop',points:2500,token:'t-mestre',
   stats:{w:1,d:0,l:0,gf:3,ga:1,streak:1,bestStreak:1,peakPoints:2500},history:hist});
 mestre.xp=450; mestre.equippedSkin='supernova'; mestre.skinsOwned=['arena_azul','supernova'];
 mestre.recentMatches=[{mode:'ranked',at:now-3600000,result:'win',score:[3,1],oppId:'p_bronze',oppName:'BronzeZero',oppSkin:'arena_azul',delta:30}];
 mestre.casualStats={w:2,d:1,l:1,gf:5,ga:4,streak:0,bestStreak:2};
 const file=path.join(tmpDir,'pub.json');writeDb(file,[bronze,mestre]);
 const srv=await startServer(port,file);
 try{
  const a=await authSeeded(port,'p_bronze','t-bronze','BronzeZero');
  const b=await authSeeded(port,'p_mestre','t-mestre','MestreTop');
  // ranking traz id clicavel
  a.send({t:'ranking_v250',category:'players',offset:0,limit:50});
  const rk=await a.waitFor(m=>m.t==='ranking_v250'&&m.category==='players');
  check('ranking com id do top', rk.entries[0].id==='p_mestre');
  a.send({t:'ranking_v250',category:'goals',offset:0,limit:50});
  const rg=await a.waitFor(m=>m.t==='ranking_v250'&&m.category==='goals');
  check('rei do gol com id', rg.entries[0].id==='p_mestre'&&rg.entries[0].goals===3);
  // perfil publico por id
  a.clear();
  a.send({t:'rank_public_profile',id:'p_mestre',xp:120});
  const pp=(await a.waitFor(m=>m.t==='rank_public_profile')).profile;
  check('perfil nome/patente/pontos', pp.name==='MestreTop'&&pp.rankName==='Mestre'&&pp.points===2500, JSON.stringify(pp.rankName));
  check('perfil posicao/skin/xp', pp.position===1&&pp.equippedSkin==='supernova'&&pp.xp===450);
  check('perfil online/isMe/isFriend', pp.online===true&&pp.isMe===false&&pp.isFriend===false&&pp.requestedOut===false);
  check('perfil stats somadas', pp.stats.played===1&&pp.casualStats.played===4&&pp.stats.gf===3&&pp.casualStats.gf===5);
  check('perfil historico', pp.recentMatches.length===1&&pp.recentMatches[0].oppName==='BronzeZero'&&pp.recentMatches[0].score[0]===3);
  check('perfil sem dados privados', !('email' in pp)&&!('coins' in pp)&&!('diamonds' in pp)&&!('skinsOwned' in pp)&&!('missions' in pp));
  // por nome + inexistente
  a.clear(); a.send({t:'rank_public_profile',name:'mestreTop'});
  const pn=(await a.waitFor(m=>m.t==='rank_public_profile')).profile;
  check('perfil por nome', pn.id==='p_mestre');
  a.clear(); a.send({t:'rank_public_profile',id:'p_ninguem'});
  const err=await a.waitFor(m=>m.t==='rank_error');
  check('perfil inexistente erro', err.code==='not_found');
  // XP sincronizado no auth do bronze (120) aparece p/ o mestre; nao regride
  b.clear(); b.send({t:'rank_public_profile',id:'p_bronze'});
  const pb=(await b.waitFor(m=>m.t==='rank_public_profile')).profile;
  check('xp sincronizado', pb.xp===120, String(pb.xp));
  a.clear(); a.send({t:'rank_public_profile',id:'p_mestre',xp:10});
  await a.waitFor(m=>m.t==='rank_public_profile');
  b.clear(); b.send({t:'rank_public_profile',id:'p_bronze'});
  const pb2=(await b.waitFor(m=>m.t==='rank_public_profile')).profile;
  check('xp nao regride', pb2.xp===120, String(pb2.xp));
  // adicionar amigo a partir do perfil -> requestedOut
  a.send({t:'rank_friend_add',code:'p_mestre'});
  await a.waitFor(m=>m.t==='rank_friends');
  a.clear(); a.send({t:'rank_public_profile',id:'p_mestre'});
  const pp2=(await a.waitFor(m=>m.t==='rank_public_profile')).profile;
  check('requestedOut apos adicionar', pp2.requestedOut===true);
  b.clear(); b.send({t:'rank_public_profile',id:'p_bronze'});
  const pb3=(await b.waitFor(m=>m.t==='rank_public_profile')).profile;
  check('requestedIn p/ quem recebeu', pb3.requestedIn===true);
  // invite online sem ser amigo/recente (perfil do ranking)
  a.clear(); b.clear();
  a.send({t:'friend_invite',id:'p_mestre'});
  const sent=await a.waitFor(m=>m.t==='friend_invite_sent'||m.t==='rank_error');
  check('invite online nao-amigo', sent.t==='friend_invite_sent'&&!!sent.code, JSON.stringify(sent));
  const inv=await b.waitFor(m=>m.t==='friend_invite');
  check('convite chegou com codigo', inv.code===sent.code&&inv.fromName==='BronzeZero');
  a.close(); b.close();
 } finally { srv.kill(); }
 console.log(`\n${passed} passed, ${failed} failed`);
 process.exit(failed?1:0);
})().catch(e=>{console.error(e);process.exit(1);});
