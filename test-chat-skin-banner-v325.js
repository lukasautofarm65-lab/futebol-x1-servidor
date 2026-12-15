// v3.25: chat global transmite skin/banner equipados (avatar skin
// sem letra + nome sobre banner no cliente) e ranking global
// (players/goals) traz skin+banner de cada jogador.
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
  const db = S.rankedDb();
  db.players.t325a = { id: 't325a', name: 'Hanzo', points: 500,
    stats: { gf: 7, w: 3 }, clubId: null,
    equippedSkin: 'time_flamengo',
    equippedCosmetics: { banner: 'banner_flamengo' } };
  db.players.t325b = { id: 't325b', name: 'Quebrado', points: 10,
    stats: { gf: 0, w: 0 }, clubId: null,
    equippedSkin: 'skin_inexistente',
    equippedCosmetics: { banner: 'banner_inexistente' } };

  const sb = S.chatSkinBanner325('t325a');
  ok(sb.skin === 'time_flamengo' && sb.banner === 'banner_flamengo',
     'skin/banner equipados validados');
  const fb = S.chatSkinBanner325('t325b');
  ok(fb.skin === 'time_botafogo' && fb.banner === 'banner_botafogo',
     'skin/banner invalidos caem no padrao Botafogo');
  ok(S.chatSkinBanner325(null).skin === 'time_botafogo',
     'sem conta = padrao');

  const a = fakeClient('Hanzo', 't325a');
  S.handleChatGlobal(a, { text: 'Oi' });
  const entry = S.lobbyChat().slice(-1)[0];
  ok(entry && entry.skin === 'time_flamengo' &&
     entry.banner === 'banner_flamengo',
     'mensagem do chat global carrega skin+banner');

  const b = fakeClient('Beto', 't325b');
  S.sendChatGlobalHistory(b);
  const hist = b.msgs.find(m => m.t === 'chat_global_history');
  const last = hist && hist.messages.slice(-1)[0];
  ok(last && last.skin === 'time_flamengo' &&
     last.banner === 'banner_flamengo',
     'historico do chat global traz skin+banner');

  for (const cat of ['players', 'goals']) {
    const p = S.rankingV250Payload(cat, 0, 50, db.players.t325a);
    const e = p.entries.find(x => x.id === 't325a');
    ok(e && e.skin === 'time_flamengo' &&
       e.banner === 'banner_flamengo',
       'ranking ' + cat + ' traz skin+banner');
    ok(p.me && p.me.skin === 'time_flamengo' &&
       p.me.banner === 'banner_flamengo',
       'ranking ' + cat + ' (minha linha) traz skin+banner');
  }
  console.log(`\n${n}/${n} OK`);
} finally {
  if (dbBackup) fs.writeFileSync(DB, dbBackup);
}
process.exit(0);
