// v3.24: sem bloquear (estado legado limpo, sem rank_block) e
// sem salas publicas/privadas: convite interno aceito = matched
// direto, roomView sem codigo.
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const DB = path.join(__dirname, 'ranked-data.json');
const dbBackup = fs.existsSync(DB) ? fs.readFileSync(DB) : null;
const src = fs.readFileSync(path.join(__dirname, 'server.js'), 'utf8');
const S = require('./server.js');
let n = 0; const ok = (c, m) => { assert(c, m); n++; console.log('OK', m); };
function fakeClient(name) {
  const c = { name, accountId: null, gone: false,
    room: null, match: null, side: 0, msgs: [] };
  c.socket = { writableLength: 0, destroyed: false,
    write(buf) {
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
  ok(!src.includes('rank_block') && !src.includes('rank_unblock'),
     'zero rank_block/rank_unblock no servidor');
  ok(!src.includes("visibility === 'public'") &&
     !src.includes("'private'"),
     'zero sala publica/privada no servidor');
  const legacy = { id: 'legacy324', name: 'Legado', blocked: ['x'],
    friends: [], friendRequests: [] };
  S.normalizePlayer(legacy);
  ok(!('blocked' in legacy), 'blocked legado limpo na normalizacao');

  const a = fakeClient('Ana'), b = fakeClient('Beto');
  S.createRoom(a, 'public'); // pedido antigo vira convite interno
  ok(a.room && a.room.visibility === 'invite' && !has(a, 'matched'),
     'create antigo = convite interno aguardando');
  const roomMsg = a.msgs.find(m => m.t === 'room');
  ok(roomMsg && !('code' in roomMsg.room),
     'room interno sem codigo p/ o cliente');
  S.joinRoom(b, a.room, true); // aceite do convite
  ok(has(a, 'matched') && has(b, 'matched') && a.room.match,
     'convite aceito: matched direto p/ os dois');
  console.log(`\n${n}/${n} OK`);
} finally {
  if (dbBackup) fs.writeFileSync(DB, dbBackup);
}
process.exit(0);
