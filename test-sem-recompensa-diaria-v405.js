// Teste semRecompensaDiaria405 (Lucas): recompensa diaria
// removida do jogo + textos formais nas 6 Missoes do dia.
// Uso: node test-sem-recompensa-diaria-v405.js
'use strict';
const fs = require('fs');
process.env.RANKED_DATA_FILE = require('path').join(
  fs.mkdtempSync(require('os').tmpdir() + '/x1-v405-'),
  'ranked.json');
const srv = require('./server.js');
const src = fs.readFileSync(__dirname + '/server.js', 'utf8');
let passed = 0, failed = 0;
function check(n, c, x) {
  if (c) { passed++; console.log('  PASS ' + n + (x ? ' — ' + x : '')); }
  else { failed++; console.log('  FAIL ' + n + (x ? ' — ' + x : '')); }
}
const byId = Object.fromEntries(srv.MISSION_DEFS.map(d => [d.id, d]));
check('desc formal play10',
  byId.play10.desc === 'Jogue 10 partidas ranqueadas', byId.play10.desc);
check('desc formal win10',
  byId.win10.desc === 'Vença 10 partidas ranqueadas', byId.win10.desc);
check('desc formal goals10',
  byId.goals10.desc === 'Marque 10 gols em partidas ranqueadas',
  byId.goals10.desc);
check('desc formal play20',
  byId.play20.desc === 'Jogue 20 partidas ranqueadas', byId.play20.desc);
check('desc formal win20',
  byId.win20.desc === 'Vença 20 partidas ranqueadas', byId.win20.desc);
check('desc formal goals20',
  byId.goals20.desc === 'Marque 20 gols em partidas ranqueadas',
  byId.goals20.desc);
check('total segue 200 ouro/dia',
  srv.MISSION_TOTAL_COINS403 === 200);
// sem credito diario no codigo do claim
check('rank_daily_claim nao credita moedas/diamantes',
  !/case 'rank_daily_claim'[\s\S]{0,600}player\.(coins|diamonds) \+=/
    .test(src));
check('rank_daily_claim responde daily_removed',
  src.includes("'daily_removed'"));
// normalize descarta daily legado
const p = srv.normalizePlayer({ daily: { lastDay: '2026-12-16',
  streak: 5 }, missions: { day: '2026-12-16', play: 1, win: 0,
  goals: 0, claimed: [] } });
check('normalizePlayer descarta campo daily', p.daily === undefined);
// perfil sem daily
const prof = srv.profileOf(Object.assign(p, {
  id: 'teste405', name: 'Teste', coins: 0, diamonds: 5000,
  points: 0, skinsOwned: [], equippedSkin: 'skin_padrao_branca',
  cosmeticsOwned: [], equippedCosmetics: {}, friends: [],
  stats: { w: 0, d: 0, l: 0, gf: 0, ga: 0, streak: 0,
    bestStreak: 0, peakPoints: 0 },
  casualStats: { w: 0, d: 0, l: 0, gf: 0, ga: 0, streak: 0,
    bestStreak: 0 },
  missions: { day: srv.dayKey(), play: 0, win: 0, goals: 0,
    claimed: [] },
}));
check('profileOf sem campo daily', prof.daily === undefined);
check('profileOf mantem missoes', !!prof.missions &&
  prof.missions.totalCoins === 200);
console.log(passed + '/' + (passed + failed));
process.exit(failed ? 1 : 0);
