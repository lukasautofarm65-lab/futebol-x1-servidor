'use strict';
const fs = require('fs');
const S = require('./server.js');
let ok = 0, fail = 0;
const t = (c, m) => { c ? ok++ : (fail++, console.log('FAIL', m)); };

t(S.COSMETIC_DEFAULTS.ball === 'ball_classica', 'padrao servidor = classica');
const cat = S.COSMETIC_CATALOG.ball_classica;
t(!!cat && cat.type === 'ball' && cat.free && cat.defaultOnly, 'catalogo defaultOnly');
t(S.cosmeticPrice('ball_classica') === null, 'sem preco (compra recusada)');

// conta nova / sem equipado: nasce com a classica
const novo = { points: 0, cosmeticsOwned: [], equippedCosmetics: {} };
S.normalizeCosmetics(novo);
t(novo.equippedCosmetics.ball === 'ball_classica', 'novo equipa classica');
t(novo.cosmeticsOwned.includes('ball_classica'), 'novo possui padrao');

// quem ja tinha outra bola equipada nao muda
const antigo = { points: 0, cosmeticsOwned: ['ball_arena'],
  equippedCosmetics: { ball: 'ball_arena' } };
S.normalizeCosmetics(antigo);
t(antigo.equippedCosmetics.ball === 'ball_arena', 'antigo mantem arena');

// quem tinha comprado/equipada a classica mantem
const comprou = { points: 0, cosmeticsOwned: ['ball_classica'],
  equippedCosmetics: { ball: 'ball_classica' } };
S.normalizeCosmetics(comprou);
t(comprou.equippedCosmetics.ball === 'ball_classica', 'classica equipada mantem');

// loadout online + bola ranqueada com classica
const db = S.rankedDb();
db.players.__t381a = { id: '__t381a', points: 0, cosmeticsOwned: [],
  equippedCosmetics: {}, equippedSkin: 'time_botafogo',
  skinsOwned: ['time_botafogo'] };
db.players.__t381b = { id: '__t381b', points: 0,
  cosmeticsOwned: ['ball_cosmica'],
  equippedCosmetics: { ball: 'ball_cosmica' },
  equippedSkin: 'time_botafogo', skinsOwned: ['time_botafogo'] };
const ca = { accountId: '__t381a' }, cb = { accountId: '__t381b' };
t(S.loadoutOf(ca).ball === 'ball_classica', 'loadout classica');
t(S.rankedBall333(ca, cb) === 'ball_cosmica', 'ranqueada mais rara vence');
t(S.rankedBall333(ca, ca) === 'ball_classica', 'ranqueada classica x classica');
delete db.players.__t381a; delete db.players.__t381b;

// cliente: fora do catalogo da loja/inventario, padrao classica
const h = fs.readFileSync(process.env.HOME +
  '/workspace/futebol-x1-apk/assets/index.html', 'utf8');
t(!h.includes('"ball","ball_classica"'), 'cliente sem classica no catalogo');
t(h.includes('type==="ball"?"ball_classica"'), 'cliente padrao classica');
t(h.includes('ball_classica:{base:'), 'cliente arte classica mantida');

console.log(`${ok}/${ok + fail}`);
process.exit(fail ? 1 : 0);
