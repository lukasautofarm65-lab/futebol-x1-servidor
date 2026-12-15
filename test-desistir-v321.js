// v3.21 desistir321 + salaPublica321 (Lucas): desistir online
// validado no servidor (ranqueada -30/+30, casual sem pontos) e
// sala publica cheia entra direto na partida; privada mantem tela.
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const DB = path.join(__dirname, 'ranked-data.json');
const dbBackup = fs.existsSync(DB) ? fs.readFileSync(DB) : null;
const S = require('./server.js');
let n = 0; const ok = (c, m) => { assert(c, m); n++; console.log('OK', m); };
function fakeClient(name, accountId) {
  const c = { name, accountId: accountId || null, gone: false,
    room: null, match: null, side: 0, msgs: [] };
  c.socket = { writableLength: 0, destroyed: false,
    write(buf) { // frame texto servidor->cliente (sem mascara)
      let len = buf[1] & 0x7f, off = 2;
      if (len === 126) { len = buf.readUInt16BE(2); off = 4; }
      else if (len === 127) { len = Number(buf.readBigUInt64BE(2)); off = 10; }
      try { c.msgs.push(JSON.parse(buf.subarray(off, off + len).toString())); }
      catch (e) {}
    } };
  return c;
}
const has = (c, t) => c.msgs.some(m => m.t === t);
try {
  // sala publica: encheu -> matched direto (sem tela/codigo)
  const a = fakeClient('Ana'), b = fakeClient('Beto');
  S.createRoom(a, 'public');
  ok(a.room && !has(a, 'matched'), 'publica aguardando: sem partida ainda');
  S.joinRoom(b, a.room, false);
  ok(has(a, 'matched') && has(b, 'matched') && a.room.match,
     'publica cheia: matched direto p/ os dois');
  // desistir casual: match_end forfeit p/ os dois, sem pontos
  ok(S.handleForfeit(a) === true, 'forfeit casual aceito');
  const endA = a.msgs.find(m => m.t === 'match_end');
  const endB = b.msgs.find(m => m.t === 'match_end');
  ok(endA && endB && endA.reason === 'forfeit' && endA.forfeitSide === 0,
     'match_end forfeitSide=0 p/ os dois');
  ok(!a.room.match && S.handleForfeit(a) === false,
     'segundo forfeit ignorado (sem partida)');
  ok(S.handleForfeit(fakeClient('Fora')) === false,
     'forfeit fora de sala ignorado');

  // privada: encheu NAO comeca sozinha (codigo/tela mantidos)
  const c = fakeClient('Cris'), d = fakeClient('Duda');
  S.createRoom(c, 'private');
  S.joinRoom(d, c.room, true);
  ok(!has(c, 'matched') && !c.room.match && has(d, 'room'),
     'privada cheia: aguarda iniciar manual');

  // ranqueada: desistir = -30 quem desistiu, +30 adversario
  const db = S.rankedDb();
  const base = Object.values(db.players)[0];
  assert(base, 'precisa de jogador base no db p/ clonar');
  const mk = (id, name) => {
    const p = JSON.parse(JSON.stringify(base));
    p.id = id; p.name = name; p.points = 100;
    p.history = []; p.recentMatches = []; p.evolution = [];
    db.players[id] = p; return p;
  };
  const pa = mk('test321a', 'TestA'), pb = mk('test321b', 'TestB');
  const e = fakeClient('TestA', 'test321a');
  const f = fakeClient('TestB', 'test321b');
  S.createRoom(e, 'private');
  S.joinRoom(f, e.room, true);
  e.room.ranked = { matchId: 'm_test321', ids: ['test321a', 'test321b'],
    processed: false, ranksAtStart: ['Bronze', 'Bronze'],
    skinsAtStart: [null, null], namesAtStart: ['TestA', 'TestB'],
    pointsAtStart: [100, 100] };
  S.startRoomMatch(e.room);
  ok(has(e, 'matched') && has(f, 'matched'), 'ranqueada comecou');
  ok(S.handleForfeit(f) === true, 'forfeit ranqueada aceito (lado 1)');
  ok(pb.points === 70 && pa.points === 130,
     `pontos -30/+30 (${pb.points}/${pa.points})`);
  const rr = f.msgs.find(m => m.t === 'ranked_result') ||
    (db.pendingNotices.test321b || [])[0]; // cliente fake fora do set global
  ok(rr && rr.result === 'loss' && rr.delta === -30,
     'ranked_result derrota -30 p/ quem desistiu');
  ok(S.handleForfeit(f) === false && pb.points === 70,
     'forfeit repetido nao cobra de novo');
  console.log(`\n${n}/${n} OK`);
} finally {
  if (dbBackup) fs.writeFileSync(DB, dbBackup);
}
process.exit(0);
