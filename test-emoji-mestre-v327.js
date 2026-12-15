// v3.27: emoji exclusivo Mestre Supremo (emoji_mestre).
// So 2.020+ pts: catalogo master, normalizacao concede/desequipa,
// coroa solta no chat global/partida recusada p/ quem nao e Mestre.
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const DB = path.join(__dirname, 'ranked-data.json');
const dbBackup = fs.existsSync(DB) ? fs.readFileSync(DB) : null;
const S = require('./server.js');
let n = 0; const ok = (c, m) => { assert(c, m); n++; console.log('OK', m); };
function fakeClient(name, accountId) {
  const c = { name, accountId, gone: false, room: null,
    helloed: true, msgs: [] };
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
try {
  ok(S.COSMETIC_CATALOG.emoji_mestre &&
     S.COSMETIC_CATALOG.emoji_mestre.type === 'emoji' &&
     S.COSMETIC_CATALOG.emoji_mestre.master === true,
     'catalogo: emoji_mestre master');

  const master = { points: 2500, cosmeticsOwned: [],
    equippedCosmetics: { emoji: 'emoji_mestre' } };
  S.normalizeCosmetics(master);
  ok(master.cosmeticsOwned.includes('emoji_mestre') &&
     master.cosmeticsOwned.includes('banner_mestre'),
     '2500 pts: emoji+banner Mestre concedidos');
  ok(master.equippedCosmetics.emoji === 'emoji_mestre',
     '2500 pts: emoji Mestre equipado mantido');

  const quase = { points: 2019, cosmeticsOwned: [],
    equippedCosmetics: { emoji: 'emoji_mestre' } };
  S.normalizeCosmetics(quase);
  ok(!quase.cosmeticsOwned.includes('emoji_mestre'),
     '2019 pts: emoji Mestre nao concedido');
  ok(quase.equippedCosmetics.emoji !== 'emoji_mestre',
     '2019 pts: emoji Mestre desequipa');

  const caiu = { points: 1500,
    cosmeticsOwned: ['emoji_mestre', 'banner_mestre'],
    equippedCosmetics: { emoji: 'emoji_mestre',
      banner: 'banner_mestre' } };
  S.normalizeCosmetics(caiu);
  ok(caiu.equippedCosmetics.emoji !== 'emoji_mestre' &&
     caiu.equippedCosmetics.banner === 'banner_botafogo',
     'caiu de Mestre: emoji/banner exclusivos desequipa');

  const db = S.rankedDb();
  db.players.t327low = { id: 't327low', name: 'Quase', points: 2019,
    stats: { gf: 0, w: 0 }, clubId: null, equippedCosmetics: {} };
  db.players.t327high = { id: 't327high', name: 'Mestre', points: 2020,
    stats: { gf: 0, w: 0 }, clubId: null, equippedCosmetics: {} };

  ok(S.canSendMasterEmoji327(fakeClient('Quase', 't327low')) === false,
     'canSend: 2019 nao pode');
  ok(S.canSendMasterEmoji327(fakeClient('Mestre', 't327high')) === true,
     'canSend: 2020 pode');
  ok(S.canSendMasterEmoji327(fakeClient('SemConta', null)) === false,
     'canSend: sem conta nao pode');

  const low = fakeClient('Quase', 't327low');
  const before = S.lobbyChat().length;
  S.handleChatGlobal(low, { text: '👑' });
  ok(low.msgs.some(m => m.t === 'chat_error' &&
       m.code === 'master_only'),
     'chat global: coroa de nao-Mestre recusada');
  ok(S.lobbyChat().length === before,
     'chat global: coroa recusada nao entra no historico');

  const high = fakeClient('Mestre', 't327high');
  S.handleChatGlobal(high, { text: '👑' });
  const last = S.lobbyChat().slice(-1)[0];
  ok(last && last.text === '👑' && last.name === 'Mestre',
     'chat global: coroa de Mestre passa');

  const room = { id: 't327room', closed: false, players: [low, high],
    chat: [], chatSeq: 0 };
  low.room = room; high.room = room;
  S.handleChatMatch(low, { text: '👑' });
  ok(room.chat.length === 0 &&
     low.msgs.some(m => m.t === 'chat_error' &&
       m.code === 'master_only' && m.channel === 'match'),
     'chat partida: coroa de nao-Mestre recusada');
  S.handleChatMatch(high, { text: '👑' });
  ok(room.chat.length === 1 && room.chat[0].text === '👑',
     'chat partida: coroa de Mestre passa p/ os dois');
  ok(low.msgs.some(m => m.t === 'chat_match' && m.text === '👑'),
     'chat partida: oponente recebe o emoji Mestre');

  console.log(`\n${n}/${n} OK`);
} finally {
  if (dbBackup) fs.writeFileSync(DB, dbBackup);
}
process.exit(0);
