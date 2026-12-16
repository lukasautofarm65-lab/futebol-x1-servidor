// Teste missoesDia403 (Lucas): 6 missoes ranqueadas = 200
// ouro/dia (ganhe20=70, jogue20=50, demais 20), reset todo
// dia 00:00 America/Sao_Paulo, resgate idempotente no dia.
// Uso: node test-missoes-dia-v403.js
'use strict';
process.env.RANKED_DATA_FILE = require('path').join(
  require('fs').mkdtempSync(require('os').tmpdir() + '/x1-m403-'),
  'ranked.json');
const srv = require('./server.js');
let passed = 0, failed = 0;
function check(n, c, x) {
  if (c) { passed++; console.log('  PASS ' + n + (x ? ' — ' + x : '')); }
  else { failed++; console.log('  FAIL ' + n + (x ? ' — ' + x : '')); }
}
const defs = srv.MISSION_DEFS;
check('6 missoes', defs.length === 6, defs.map(d => d.id).join(','));
const byId = Object.fromEntries(defs.map(d => [d.id, d]));
check('ganhe20 = 70 ouro', byId.win20.reward.coins === 70);
check('jogue20 = 50 ouro', byId.play20.reward.coins === 50);
check('demais = 20 ouro',
  ['play10', 'win10', 'goals10', 'goals20']
    .every(id => byId[id].reward.coins === 20));
check('total 200 ouro/dia', srv.MISSION_TOTAL_COINS403 === 200 &&
  defs.reduce((a, d) => a + d.reward.coins, 0) === 200);
check('so ouro (sem diamante)',
  defs.every(d => d.reward.diamonds === 0));
check('metas 10/10/10/20/20/20',
  defs.map(d => d.target).join('/') === '10/10/10/20/20/20');
// reset 00:00 America/Sao_Paulo: 02:59Z = 23:59 SP (dia anterior),
// 03:00Z = 00:00 SP (dia novo)
check('dayKey 02:59Z ainda dia anterior SP',
  srv.dayKey(Date.UTC(2026, 11, 17, 2, 59)) === '2026-12-16',
  srv.dayKey(Date.UTC(2026, 11, 17, 2, 59)));
check('dayKey 03:00Z vira o dia SP',
  srv.dayKey(Date.UTC(2026, 11, 17, 3, 0)) === '2026-12-17',
  srv.dayKey(Date.UTC(2026, 11, 17, 3, 0)));
// progresso/resgate zeram quando o dia SP muda
const p = { missions: { day: '2026-12-16', play: 20, win: 20,
  goals: 20, claimed: defs.map(d => d.id) } };
const same = srv.ensureMissionDay(p, Date.UTC(2026, 11, 17, 2, 59));
check('antes da meia-noite SP mantem progresso/resgate',
  same.play === 20 && same.claimed.length === 6);
const novo = srv.ensureMissionDay(p, Date.UTC(2026, 11, 17, 3, 0));
check('00:00 SP zera progresso e resgates',
  novo.day === '2026-12-17' && novo.play === 0 && novo.win === 0 &&
  novo.goals === 0 && novo.claimed.length === 0);
const view = srv.missionsView({ missions: { day: srv.dayKey(),
  play: 12, win: 20, goals: 3, claimed: ['play10'] } });
check('missionsView totalCoins=200 e lista 6',
  view.totalCoins === 200 && view.list.length === 6);
check('missionsView progresso limitado a meta',
  view.list.find(x => x.id === 'play10').progress === 10 &&
  view.list.find(x => x.id === 'win20').done === true &&
  view.list.find(x => x.id === 'goals10').progress === 3);
check('normalizePlayer limpa resgate de missao antiga',
  srv.normalizePlayer({ missions: { day: '2026-12-16', play: 1,
    win: 1, goals: 3, claimed: ['play1', 'win1', 'goals3', 'win20'] } })
    .missions.claimed.join(',') === 'win20');
console.log(passed + '/' + (passed + failed));
process.exit(failed ? 1 : 0);
