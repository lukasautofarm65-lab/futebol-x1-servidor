'use strict';
// v4.06: padrao listrada azul/preta/vermelha; conta nova com
// uma delas; dois sem skin = cores diferentes, nunca iguais.
const S = require('./server.js');
let ok = 0, fail = 0;
const t = (c, m) => { c ? ok++ : (fail++, console.log('FAIL', m)); };
const D = S.DEFAULT_SKINS406;
t(D.length === 3 && D.includes('skin_padrao_azul') &&
  D.includes('skin_padrao_preta') &&
  D.includes('skin_padrao_vermelha'), '3 variantes');
for (const id of D) {
  const c = S.SKIN_CATALOG[id];
  t(!!c && c.free && c.defaultOnly && !c.coins && !c.diamonds,
    id + ' defaultOnly sem preco');
  t(S.canEquipSkin378({ skinsOwned: [] }, id), id + ' equipavel');
}
// sorteio exclui a cor pedida
for (let i = 0; i < 200; i++)
  if (S.randomDefaultSkin406('skin_padrao_azul') ===
      'skin_padrao_azul') { t(false, 'random exclui'); break; }
t(true, 'random exclui (200x)');
// conta nova: variante sorteada equipada, sem botafogo
const novo = { id: '__t406n', points: 0, coins: 0, diamonds: 0,
  skinsOwned: [], equippedSkin: null };
S.migrateLegacySkins(novo, []);
t(D.includes(novo.defaultSkin), 'novo defaultSkin valida');
t(novo.equippedSkin === novo.defaultSkin, 'novo equipa a variante');
t(novo.skinsOwned.includes(novo.defaultSkin) &&
  !novo.skinsOwned.includes('time_botafogo'), 'novo posse ok');
// branca legada migra pra variante guardada (estavel)
const legado = { id: '__t406l', points: 0, coins: 0, diamonds: 0,
  skinsOwned: ['skin_padrao_branca'],
  equippedSkin: 'skin_padrao_branca' };
S.migrateLegacySkins(legado, []);
const v1 = legado.defaultSkin;
S.migrateLegacySkins(legado, []);
t(D.includes(v1) && legado.equippedSkin === v1 &&
  legado.defaultSkin === v1, 'legado migra e estabiliza');
t(!legado.skinsOwned.includes('skin_padrao_branca'),
  'legado sem branca na posse');
// quem tem skin de verdade nao muda
const antigo = { id: '__t406a', points: 0, coins: 0, diamonds: 0,
  skinsOwned: ['time_botafogo'], equippedSkin: 'time_botafogo' };
S.migrateLegacySkins(antigo, []);
t(antigo.equippedSkin === 'time_botafogo' &&
  D.includes(antigo.defaultSkin), 'antigo mantem skin + variante');
// matchSkins: iguais -> diferentes (500x)
let iguais = 0;
for (let i = 0; i < 500; i++) {
  const [a, b] = S.matchSkins406('skin_padrao_azul',
    'skin_padrao_azul');
  if (a === b || !D.includes(a) || !D.includes(b)) iguais++;
}
t(iguais === 0, 'iguais viram diferentes 500x');
// ja diferentes mantem; legado/null idem
t(JSON.stringify(S.matchSkins406('skin_padrao_azul',
  'skin_padrao_vermelha')) ===
  '["skin_padrao_azul","skin_padrao_vermelha"]', 'diferentes mantem');
for (const [x, y] of [['skin_padrao_branca', 'skin_padrao_preta'],
    [null, null], [null, 'skin_padrao_azul']]) {
  const [a, b] = S.matchSkins406(x, y);
  t(a !== b && D.includes(a) && D.includes(b),
    'legado/null diferentes ' + x + '/' + y);
}
// com skin de verdade nao mexe
t(JSON.stringify(S.matchSkins406('time_flamengo',
  'skin_padrao_azul')) ===
  '["time_flamengo","skin_padrao_azul"]', 'skin real intacta');
t(JSON.stringify(S.matchSkins406('time_flamengo',
  'time_flamengo')) ===
  '["time_flamengo","time_flamengo"]', 'duas reais iguais intactas');
console.log(`skins-padrao-listras-v406: ${ok}/${ok + fail}`);
process.exit(fail ? 1 : 0);
