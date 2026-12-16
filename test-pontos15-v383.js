'use strict';
// v3.83 pontos15: vitoria +15, derrota -15 (piso 0), empate 0.
process.env.RANKED_DATA_FILE = require('os').tmpdir() + '/x1-pontos15-' + process.pid + '.json';
process.env.PORT = '0';
const S = require('./server.js');
let ok = 0, fail = 0;
const t = (c, m) => { c ? ok++ : (fail++, console.log('FAIL', m)); };
const db = S.rankedDb();
function player(id, points) {
  db.players[id] = { id, name: id, points, coins: 0, diamonds: 0,
    skinsOwned: [], equippedSkin: null, cosmeticsOwned: [],
    equippedCosmetics: {}, history: [], evolution: [], achievements: {},
    friends: [], blocked: [], friendRequests: [], recentMatches: [],
    stats: { w: 0, l: 0, d: 0, gf: 0, ga: 0, streak: 0, bestStreak: 0, peakPoints: points } };
  return db.players[id];
}
function match(id, a, b, score, abandonSide) {
  db.matches[id] = { matchId: id, status: 'pending', ids: [a, b],
    score, reason: abandonSide != null ? 'forfeit' : 'time',
    at: Date.now(), abandonSide: abandonSide == null ? null : abandonSide };
  return S.applyRankedMatch(id);
}
// vitoria +15 / derrota -15
player('__p383a', 100); player('__p383b', 100);
t(match('__m383a', '__p383a', '__p383b', [2, 1]) === true, 'aplica');
t(db.players.__p383a.points === 115, 'vitoria +15 -> 115');
t(db.players.__p383b.points === 85, 'derrota -15 -> 85');
// piso 0
player('__p383c', 10); player('__p383d', 0);
match('__m383b', '__p383d', '__p383c', [1, 0]);
t(db.players.__p383c.points === 0, 'piso 0 (10-15)');
t(db.players.__p383d.points === 15, 'vitoria do zero +15');
// empate 0
player('__p383e', 50); player('__p383f', 50);
match('__m383c', '__p383e', '__p383f', [1, 1]);
t(db.players.__p383e.points === 50 && db.players.__p383f.points === 50, 'empate 0');
// desistencia: quem desiste -15, adversario +15
player('__p383g', 200); player('__p383h', 200);
match('__m383d', '__p383g', '__p383h', [0, 0], 0);
t(db.players.__p383g.points === 185, 'desistiu -15');
t(db.players.__p383h.points === 215, 'adversario +15');
// idempotente
t(S.applyRankedMatch('__m383a') === false, 'reprocessar = no-op');
t(db.players.__p383a.points === 115, 'sem dobro');
console.log(`pontos15 v383: ${ok}/${ok + fail}`);
process.exit(fail ? 1 : 0);
