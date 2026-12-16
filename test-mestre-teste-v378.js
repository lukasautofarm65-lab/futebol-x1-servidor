const fs = require('fs');
const h = fs.readFileSync(process.env.HOME +
  '/workspace/futebol-x1-apk/assets/index.html', 'utf8');
const srv = require(process.env.HOME +
  '/workspace/proactivity/futebol-x1-servidor/server.js');
let fail = 0, ok = 0;
const t = (c, m) => { c ? ok++ : (fail++, console.log('FAIL', m)); };

t(srv.MASTER_SKIN_TRIAL378 === true, 'trial ligado no servidor');
t(h.includes('const MASTER_SKIN_TRIAL378=true'), 'trial ligado no cliente');
t(h.includes('<div id="ver">v3.78</div>'), 'rotulo v3.78');
t(h.includes('TESTE LIBERADO'), 'cliente mostra TESTE LIBERADO');
t(h.includes('.s93Card[data-cat="skins"] .msDisc336'),
  'moeda com respiro na loja');

// jogador Bronze sem posse: pode equipar a Mestre no teste,
// mas nao ganha posse permanente nem outras skins
const p = { points: 0, skinsOwned: ['time_botafogo'],
  equippedSkin: 'time_botafogo' };
t(srv.canEquipSkin378(p, 'mestre') === true, 'Bronze equipa Mestre (teste)');
t(srv.canEquipSkin378(p, 'time_flamengo') === false,
  'outra skin sem posse segue bloqueada');
t(srv.canEquipSkin378(p, 'time_botafogo') === true, 'padrao segue ok');

// migracao nao reverte a Mestre equipada no teste
p.equippedSkin = 'mestre';
srv.migrateLegacySkins(p, []);
t(p.equippedSkin === 'mestre', 'migracao mantem Mestre equipada');
t(!p.skinsOwned.includes('mestre'), 'sem posse permanente');

// loadout online: oponente ve a Mestre equipada no teste
const db = srv.rankedDb();
db.players['trial378'] = Object.assign({
  id: 'trial378', name: 'Teste', points: 0, coins: 0, diamonds: 0,
  skinsOwned: ['time_botafogo'], equippedSkin: 'mestre',
  cosmeticsOwned: [], equippedCosmetics: {}, favorites: [],
  friends: [], history: [], achievements: {}, stats: {},
  daily: { streak: 0, lastDay: '' }, shopState: {},
}, {});
const lo = srv.loadoutOf({ accountId: 'trial378' });
t(lo.skin === 'mestre', 'loadout online mostra Mestre ' + JSON.stringify(lo));
delete db.players['trial378'];

// compra segue proibida (master nao comprável)
t(srv.SKIN_CATALOG.mestre.master === true, 'Mestre segue fora de venda');

console.log(`mestre-teste v378 ${ok}/${ok + fail}`);
process.exit(fail ? 1 : 0);
