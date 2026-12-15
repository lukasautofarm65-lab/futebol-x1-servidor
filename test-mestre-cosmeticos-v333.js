// v3.33: bola/rastro/celebracao/portal Mestre Supremo (2020+)
// + bola ranqueada = mais rara entre os jogadores (servidor).
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const DB = path.join(__dirname, 'ranked-data.json');
const dbBackup = fs.existsSync(DB) ? fs.readFileSync(DB) : null;
const S = require('./server.js');
let n = 0; const ok = (c, m) => { assert(c, m); n++; console.log('OK', m); };
const MASTER = ['ball_mestre', 'trail_mestre', 'celeb_mestre', 'portal_mestre'];
try {
  for (const id of MASTER) {
    ok(S.COSMETIC_CATALOG[id] && S.COSMETIC_CATALOG[id].master === true,
       'catalogo master: ' + id);
    ok(S.cosmeticPrice(id) === null, 'nao comprável: ' + id);
  }
  const master = { points: 2020, cosmeticsOwned: [],
    equippedCosmetics: { ball: 'ball_mestre', trail: 'trail_mestre',
      celebration: 'celeb_mestre', portal: 'portal_mestre' } };
  S.normalizeCosmetics(master);
  ok(MASTER.every(id => master.cosmeticsOwned.includes(id)),
     '2020 pts: 4 exclusivos concedidos');
  ok(master.equippedCosmetics.ball === 'ball_mestre' &&
     master.equippedCosmetics.trail === 'trail_mestre' &&
     master.equippedCosmetics.celebration === 'celeb_mestre' &&
     master.equippedCosmetics.portal === 'portal_mestre',
     '2020 pts: equipados mantidos');

  const quase = { points: 2019, cosmeticsOwned: [...MASTER],
    equippedCosmetics: { ball: 'ball_mestre', trail: 'trail_mestre',
      celebration: 'celeb_mestre', portal: 'portal_mestre' } };
  S.normalizeCosmetics(quase);
  ok(quase.equippedCosmetics.ball === 'ball_arena' &&
     quase.equippedCosmetics.trail === null &&
     quase.equippedCosmetics.celebration === 'celeb_confetes' &&
     quase.equippedCosmetics.portal === null,
     '2019 pts: exclusivos desequipa p/ padrao');

  // bola ranqueada: mais rara vence (mitica>lendaria>epica>rara>comum)
  const db = S.rankedDb();
  const mk = (id, points, ball) => {
    db.players[id] = { id, name: id, points, stats: { gf: 0, w: 0 },
      clubId: null, skinsOwned: [], equippedSkin: null,
      cosmeticsOwned: [ball], equippedCosmetics: { ball } };
    return { accountId: id, name: id };
  };
  ok(S.rankedBall333(mk('t333a', 0, 'ball_arena'),
                     mk('t333b', 0, 'ball_classica')) === 'ball_arena',
     'comum x comum: mantem primeira');
  ok(S.rankedBall333(mk('t333a', 0, 'ball_arena'),
                     mk('t333b', 0, 'ball_futurista')) === 'ball_futurista',
     'rara vence comum');
  ok(S.rankedBall333(mk('t333a', 0, 'ball_flamejante'),
                     mk('t333b', 0, 'ball_tecnologica')) === 'ball_flamejante',
     'epica vence rara');
  ok(S.rankedBall333(mk('t333a', 0, 'ball_dourada'),
                     mk('t333b', 0, 'ball_eletrica')) === 'ball_dourada',
     'lendaria vence epica');
  ok(S.rankedBall333(mk('t333a', 0, 'ball_lendaria'),
                     mk('t333b', 0, 'ball_cosmica')) === 'ball_cosmica',
     'mitica vence lendaria');
  ok(S.rankedBall333(mk('t333a', 2500, 'ball_mestre'),
                     mk('t333b', 0, 'ball_arena')) === 'ball_mestre',
     'Mestre 2500: bola Mestre vence');
  ok(S.rankedBall333(mk('t333a', 2019, 'ball_mestre'),
                     mk('t333b', 0, 'ball_arena')) === 'ball_arena',
     '2019 forjando bola Mestre: servidor barra (normalize)');
  const src = fs.readFileSync(path.join(__dirname, 'server.js'), 'utf8');
  ok(src.includes('m.ballId = room.ranked ? rankedBall333(a, b) : null'),
     'startRoomMatch: servidor decide ballId ranqueada');
  ok((src.match(/ballId: m\.ballId/g) || []).length === 2,
     'matched pros dois leva o mesmo ballId');
  ok((src.match(/ballId: room\.match\.ballId/g) || []).length === 2,
     'retomada leva a mesma bola');
  console.log(`\n${n}/${n} OK`);
} finally {
  if (dbBackup) fs.writeFileSync(DB, dbBackup);
}
process.exit(0);
