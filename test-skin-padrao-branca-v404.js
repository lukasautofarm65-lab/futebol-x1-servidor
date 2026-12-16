'use strict';
// v4.04: conta nova comeca com skin padrao branca lisa
// (skin_padrao_branca, defaultOnly, fora de loja/inventario);
// Botafogo vira comum compravel 1500; quem ja jogava mantem.
const S = require('./server.js');
let ok = 0, fail = 0;
const t = (c, m) => { c ? ok++ : (fail++, console.log('FAIL', m)); };

t(S.STARTER_SKIN === 'skin_padrao_branca', 'starter = branca');
const cat = S.SKIN_CATALOG.skin_padrao_branca;
t(!!cat && cat.free && cat.defaultOnly && !cat.coins && !cat.diamonds,
  'catalogo branca defaultOnly sem preco');
t(S.SKIN_CATALOG.time_botafogo.coins === 1500, 'botafogo comum 1500');

// equipar branca liberado mesmo sem posse registrada
t(S.canEquipSkin378({ skinsOwned: [] }, 'skin_padrao_branca'),
  'equipar branca sem posse');
t(!S.canEquipSkin378({ skinsOwned: [] }, 'time_botafogo'),
  'botafogo exige posse agora');
t(S.canEquipSkin378({ skinsOwned: ['time_botafogo'] }, 'time_botafogo'),
  'dono antigo equipa botafogo');

// conta nova (migracao/normalizacao): branca equipada
const novo = { id: '__t404n', points: 0, coins: 0, diamonds: 0,
  skinsOwned: [], equippedSkin: null };
S.migrateLegacySkins(novo, []);
t(novo.equippedSkin === 'skin_padrao_branca', 'novo equipa branca');
t(novo.skinsOwned.includes('skin_padrao_branca'), 'novo possui branca');
t(!novo.skinsOwned.includes('time_botafogo'), 'novo sem botafogo');

// quem ja jogava com Botafogo equipada nao muda
const antigo = { id: '__t404a', points: 0, coins: 0, diamonds: 0,
  skinsOwned: ['time_botafogo'], equippedSkin: 'time_botafogo' };
S.migrateLegacySkins(antigo, []);
t(antigo.equippedSkin === 'time_botafogo', 'antigo mantem botafogo');
t(antigo.skinsOwned.includes('time_botafogo') &&
  antigo.skinsOwned.includes('skin_padrao_branca'),
  'antigo mantem posse + ganha branca invisivel');

// equipada invalida cai pra branca (nao mais Botafogo)
const invalido = { id: '__t404i', points: 0, coins: 0, diamonds: 0,
  skinsOwned: [], equippedSkin: 'skin_que_nao_existe' };
S.migrateLegacySkins(invalido, []);
t(invalido.equippedSkin === 'skin_padrao_branca', 'invalida -> branca');

console.log(`skin-padrao-branca-v404: ${ok}/${ok + fail}`);
process.exit(fail ? 1 : 0);
