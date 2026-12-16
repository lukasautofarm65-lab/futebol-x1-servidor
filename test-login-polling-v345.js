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

async function googleTests() {
  console.log('GOOGLE: JWKS mock local, vinculo, codigo unico, logout');
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const other = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = publicKey.export({ format: 'jwk' });
  jwk.kid = 'test-key-1'; jwk.alg = 'RS256'; jwk.use = 'sig';
  const CLIENT_ID = 'test-client-id';
  const PUBLIC_ORIGIN = 'https://futebol-x1-servidor-55cd03-meu-projeto-c060.guaracloud.com';
  const b64 = obj => Buffer.from(JSON.stringify(obj)).toString('base64url');
  function signJwt(claims, key, kid) {
    const head = b64({ alg: 'RS256', typ: 'JWT', kid: kid || 'test-key-1' });
    const body = b64(claims);
    const signer = crypto.createSign('RSA-SHA256');
    signer.update(head + '.' + body);
    return head + '.' + body + '.' + signer.sign(key || privateKey).toString('base64url');
  }
  const baseClaims = sub => ({
    iss: 'https://accounts.google.com', aud: CLIENT_ID, sub,
    exp: Math.floor(Date.now() / 1000) + 3600,
    iat: Math.floor(Date.now() / 1000),
    email: sub + '@example.com', email_verified: true,
    name: 'Nome ' + sub,
  });
  let jwksHits = 0, lastTokenBody = null;
  const mock = http.createServer((req, res) => {
    if (req.url === '/certs') {
      jwksHits++;
      res.writeHead(200, { 'Content-Type': 'application/json',
        'Cache-Control': 'public, max-age=3600' });
      res.end(JSON.stringify({ keys: [jwk] }));
      return;
    }
    if (req.url === '/token' && req.method === 'POST') {
      let body = '';
      req.on('data', c => body += c);
      req.on('end', () => {
        lastTokenBody = new URLSearchParams(body);
        const code = lastTokenBody.get('code');
        const sub = code === 'mock-link' ? 'sub-google-link'
          : 'sub-google-callback'; // mock-callback e mock-conflict
        const claims = baseClaims(sub);
        claims.name = 'Callback User';
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ id_token: signJwt(claims),
          access_token: 'mock', token_type: 'Bearer', expires_in: 3600 }));
      });
      return;
    }
    res.writeHead(404); res.end();
  });
  const mockPort = await freePort();
  await new Promise(r => mock.listen(mockPort, '127.0.0.1', r));
  const port = await freePort();
  const dataFile = path.join(tmpDir, 'google.json');
  const srv = await startServer(port, dataFile, {
    GOOGLE_CLIENT_ID: CLIENT_ID, GOOGLE_CLIENT_SECRET: 'test-secret',
    GOOGLE_JWKS_URL: 'http://127.0.0.1:' + mockPort + '/certs',
    GOOGLE_TOKEN_URL: 'http://127.0.0.1:' + mockPort + '/token',
    PUBLIC_ORIGIN,
  });
  try {
    const h = await health(port);
    check('googleEnabled:true com GOOGLE_CLIENT_ID', h.ranked.googleEnabled === true);
    // cadastro automatico pelo sub
    const g1 = new Client(port, 'G1'); await g1.connect();
    g1.send({ t: 'rank_google', idToken: signJwt(baseClaims('sub-google-1')) });
    const g1Ok = await g1.waitFor(m => m.t === 'rank_auth_ok' || m.t === 'rank_error');
    check('id_token valido cadastra (Bronze 0, vinculado, token de sessao)',
      g1Ok.t === 'rank_auth_ok' && g1Ok.profile.points === 0 &&
      g1Ok.profile.googleLinked === true && !!g1Ok.token &&
      g1Ok.profile.email === 'sub-google-1@example.com');
    const g2 = new Client(port, 'G2'); await g2.connect();
    g2.send({ t: 'rank_google', idToken: signJwt(baseClaims('sub-google-1')) });
    const g2Ok = await g2.waitFor(m => m.t === 'rank_auth_ok');
    const h2 = await health(port);
    check('segundo login mesmo sub nao duplica conta',
      g2Ok.playerId === g1Ok.playerId && h2.ranked.players === 1);
    // v3.50: e-mail ja vinculado entra direto na conta dele
    const other1 = new Client(port, 'Other'); await other1.connect();
    other1.send({ t: 'rank_auth', name: 'OtherGame' });
    await other1.waitFor(m => m.t === 'rank_auth_ok');
    other1.clear();
    other1.send({ t: 'rank_google', idToken: signJwt(baseClaims('sub-google-1')) });
    const switched = await other1.waitFor(m => m.t === 'rank_auth_ok' || m.t === 'rank_error');
    check('e-mail ja vinculado entra direto na conta dele (sem mesclar)',
      switched.t === 'rank_auth_ok' && switched.playerId === g1Ok.playerId &&
      switched.profile.googleLinked === true);
    // vinculo legitimo + login posterior cai na mesma conta
    const carolG = new Client(port, 'CarolG'); await carolG.connect();
    carolG.send({ t: 'rank_auth', name: 'CarolGame' });
    const carolOk = await carolG.waitFor(m => m.t === 'rank_auth_ok');
    carolG.clear();
    carolG.send({ t: 'rank_google', idToken: signJwt(baseClaims('sub-google-2')) });
    const carolLinked = await carolG.waitFor(m => m.t === 'rank_auth_ok');
    const g3 = new Client(port, 'G3'); await g3.connect();
    g3.send({ t: 'rank_google', idToken: signJwt(baseClaims('sub-google-2')) });
    const g3Ok = await g3.waitFor(m => m.t === 'rank_auth_ok');
    check('vinculo conta atual + Google; login Google volta p/ ela',
      carolLinked.playerId === carolOk.playerId &&
      carolLinked.profile.googleLinked === true && g3Ok.playerId === carolOk.playerId);
    // tokens invalidos
    const bad = new Client(port, 'Bad'); await bad.connect();
    const badCases = [
      ['expirado', signJwt({ ...baseClaims('sub-x'),
        exp: Math.floor(Date.now() / 1000) - 60 })],
      ['aud errada', signJwt({ ...baseClaims('sub-x'), aud: 'outro-app' })],
      ['iss errado', signJwt({ ...baseClaims('sub-x'), iss: 'https://evil.example' })],
      ['assinatura invalida', signJwt(baseClaims('sub-x'), other.privateKey)],
    ];
    for (const [label, token] of badCases) {
      bad.clear();
      bad.send({ t: 'rank_google', idToken: token });
      const err = await bad.waitFor(m => m.t === 'rank_error');
      check('id_token ' + label + ' recusado', err.code === 'google_invalid_token');
    }
    check('JWKS em cache (poucas buscas)', jwksHits >= 1 && jwksHits <= 2,
      'hits=' + jwksHits);
    // rota start: redirect exato
    const start = await httpGet(port, '/auth/google/start');
    const loc = new URL(start.headers.location);
    check('GET /auth/google/start redireciona p/ Google com redirect_uri exato',
      start.status === 302 && loc.hostname === 'accounts.google.com' &&
      loc.searchParams.get('client_id') === CLIENT_ID &&
      loc.searchParams.get('redirect_uri') === PUBLIC_ORIGIN + '/auth/google/callback' &&
      loc.searchParams.get('scope') === 'openid email profile' &&
      loc.searchParams.get('prompt') === 'select_account' &&
      !!loc.searchParams.get('state'));
    // callback -> codigo de uso unico
    const cb = await httpGet(port, '/auth/google/callback?code=mock-callback&state=' +
      encodeURIComponent(loc.searchParams.get('state')));
    const codeMatch = cb.body.match(/([A-Z2-9]{4}-[A-Z2-9]{4})/);
    check('callback troca code (secret so no servidor) e mostra codigo',
      cb.status === 200 && !!codeMatch &&
      lastTokenBody.get('grant_type') === 'authorization_code' &&
      lastTokenBody.get('client_secret') === 'test-secret' &&
      lastTokenBody.get('redirect_uri') === PUBLIC_ORIGIN + '/auth/google/callback');
    const codeClient = new Client(port, 'Code'); await codeClient.connect();
    codeClient.send({ t: 'rank_google_code', code: codeMatch[1] });
    const codeOk = await codeClient.waitFor(m => m.t === 'rank_auth_ok' || m.t === 'rank_error');
    check('codigo de uso unico autentica no jogo',
      codeOk.t === 'rank_auth_ok' && codeOk.profile.name === 'Callback User' &&
      !!codeOk.token);
    codeClient.clear();
    codeClient.send({ t: 'rank_google_code', code: codeMatch[1] });
    const codeAgain = await codeClient.waitFor(m => m.t === 'rank_error');
    check('codigo nao funciona 2x', codeAgain.code === 'google_code_invalid');
    codeClient.clear();
    codeClient.send({ t: 'rank_google_code', code: 'ZZZZ-ZZZZ' });
    const codeBogus = await codeClient.waitFor(m => m.t === 'rank_error');
    check('codigo invalido recusado', codeBogus.code === 'google_code_invalid');
    // vinculo pelo navegador (link_start -> start?link= -> callback)
    const daveG = new Client(port, 'DaveG'); await daveG.connect();
    daveG.send({ t: 'rank_auth', name: 'DaveGame' });
    const daveOk = await daveG.waitFor(m => m.t === 'rank_auth_ok');
    daveG.clear();
    daveG.send({ t: 'rank_google_link_start' });
    const linkMsg = await daveG.waitFor(m => m.t === 'rank_google_link');
    check('rank_google_link_start devolve URL publica de vinculo',
      linkMsg.url.startsWith(PUBLIC_ORIGIN + '/auth/google/start?link='));
    const linkUrl = new URL(linkMsg.url);
    const start2 = await httpGet(port, linkUrl.pathname + linkUrl.search);
    const state2 = new URL(start2.headers.location).searchParams.get('state');
    const cb2 = await httpGet(port, '/auth/google/callback?code=mock-link&state=' +
      encodeURIComponent(state2));
    const code2 = cb2.body.match(/([A-Z2-9]{4}-[A-Z2-9]{4})/)[1];
    const daveCode = new Client(port, 'DaveCode'); await daveCode.connect();
    daveCode.send({ t: 'rank_google_code', code: code2 });
    const daveCodeOk = await daveCode.waitFor(m => m.t === 'rank_auth_ok');
    check('vinculo pelo navegador cai na conta existente',
      daveCodeOk.playerId === daveOk.playerId &&
      daveCodeOk.profile.googleLinked === true);
    // v3.50: pelo navegador tambem entra na conta do e-mail
    const erinG = new Client(port, 'ErinG'); await erinG.connect();
    erinG.send({ t: 'rank_auth', name: 'ErinGame' });
    await erinG.waitFor(m => m.t === 'rank_auth_ok');
    erinG.clear();
    erinG.send({ t: 'rank_google_link_start' });
    const link3 = await erinG.waitFor(m => m.t === 'rank_google_link');
    const linkUrl3 = new URL(link3.url);
    const start3 = await httpGet(port, linkUrl3.pathname + linkUrl3.search);
    const state3 = new URL(start3.headers.location).searchParams.get('state');
    const cb3 = await httpGet(port, '/auth/google/callback?code=mock-conflict&state=' +
      encodeURIComponent(state3));
    erinG.clear();
    erinG.send({ t: 'rank_profile' });
    const erinProf = await erinG.waitFor(m => m.t === 'rank_profile');
    check('navegador: e-mail ja vinculado gera codigo p/ conta dele, sem mesclar',
      cb3.status === 200 && /[A-Z2-9]{4}-[A-Z2-9]{4}/.test(cb3.body) &&
      erinProf.profile.googleLinked === false);
    // state invalido
    const cbBad = await httpGet(port, '/auth/google/callback?code=mock-link&state=lixo');
    check('callback com state invalido recusado', cbBad.status === 400);
    // v3.45 polling sem codigo manual
    const pollC = new Client(port,'Poll'); await pollC.connect();
    pollC.send({t:'rank_google_poll_start',link:false});
    const pollMsg = await pollC.waitFor(m=>m.t==='rank_google_poll');
    check('poll_start devolve URL seletor Google', pollMsg.url.includes('/auth/google/start?poll=') && !!pollMsg.poll);
    pollC.clear(); pollC.send({t:'rank_google_poll',poll:pollMsg.poll});
    const waiting = await pollC.waitFor(m=>m.t==='rank_google_poll_state');
    check('poll antes login = waiting', waiting.state==='waiting');
    const purl=new URL(pollMsg.url);
    const pstart=await httpGet(port,purl.pathname+purl.search);
    const ploc=new URL(pstart.headers.location);
    check('seletor contas Google', ploc.searchParams.get('prompt')==='select_account');
    const pcb=await httpGet(port,'/auth/google/callback?code=mock-callback&state='+encodeURIComponent(ploc.searchParams.get('state')));
    check('callback polling sem codigo manual', pcb.status===200 && pcb.body.includes('VOLTAR AO JOGO') && !/([A-Z2-9]{4}-[A-Z2-9]{4})/.test(pcb.body));
    pollC.clear(); pollC.send({t:'rank_google_poll',poll:pollMsg.poll});
    const pollOk=await pollC.waitFor(m=>m.t==='rank_auth_ok');
    check('poll autentica automatico', !!pollOk.token && pollOk.profile.googleLinked===true);
    pollC.clear(); pollC.send({t:'rank_google_poll',poll:pollMsg.poll});
    const pollAgain=await pollC.waitFor(m=>m.t==='rank_google_poll_state');
    check('poll uso unico', pollAgain.state==='expired');
    // logout invalida token antigo
    const frank = new Client(port, 'Frank'); await frank.connect();
    frank.send({ t: 'rank_auth', name: 'FrankGame' });
    const frankOk = await frank.waitFor(m => m.t === 'rank_auth_ok');
    frank.clear();
    frank.send({ t: 'rank_logout' });
    const loggedOut = await frank.waitFor(m => m.t === 'rank_logged_out');
    frank.clear();
    frank.send({ t: 'rank_profile' });
    const afterLogout = await frank.waitFor(m => m.t === 'rank_error');
    const frankOld = new Client(port, 'FrankOld'); await frankOld.connect();
    frankOld.send({ t: 'rank_auth', name: 'FrankNew',
      playerId: frankOk.playerId, token: frankOk.token });
    const frankOldOk = await frankOld.waitFor(m => m.t === 'rank_auth_ok');
    check('logout desautentica e mata o token antigo',
      !!loggedOut && afterLogout.code === 'not_authenticated' &&
      frankOldOk.playerId !== frankOk.playerId);
    // rate-limit Google 10/min
    const gSpam = new Client(port, 'GSpam'); await gSpam.connect();
    for (let i = 0; i < 11; i++) gSpam.send({ t: 'rank_google', idToken: 'x.y.z' });
    await sleep(900);
    check('rate-limit Google/codigo (10/min/conexao)',
      gSpam.msgs.some(m => m.t === 'rank_error' && m.code === 'google_rate'));
  } finally {
    srv.kill('SIGTERM');
    mock.close();
    await sleep(300);
  }
}

(async()=>{try{await googleTests();}catch(e){failed++;console.error(e.stack||e.message);}console.log('\nRESULTADO GOOGLE: '+passed+' PASS, '+failed+' FAIL');process.exit(failed?1:0);})();
