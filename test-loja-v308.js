// v3.08 loja so times+Mestre, banner Mestre, nome unico (unitario).
'use strict';
process.env.RANKED_DATA_FILE = require('path').join(
  require('os').tmpdir(), 'x1-loja-v308-' + Date.now() + '.json');
const S = require('./server.js');
let passed = 0, failed = 0;
function check(name, cond, extra) {
  if (cond) { passed++; console.log('  PASS ' + name + (extra ? ' — ' + extra : '')); }
  else { failed++; console.log('  FAIL ' + name + (extra ? ' — ' + extra : '')); }
}
const skins = Object.keys(S.SKIN_CATALOG);
check('catalogo skins 11 (10 times+Mestre)', skins.length === 11 &&
  skins.includes('time_botafogo') && skins.includes('mestre') &&
  !skins.includes('arena_azul') && !skins.includes('noite_roxa'),
  skins.join(','));
check('Botafogo padrao gratis', S.STARTER_SKIN === 'time_botafogo' &&
  S.SKIN_CATALOG.time_botafogo.free === true);
const banners = Object.entries(S.COSMETIC_CATALOG)
  .filter(([, c]) => c.type === 'banner').map(([id]) => id);
check('banners 10 times + Mestre exclusivo', banners.length === 11 &&
  S.COSMETIC_CATALOG.banner_mestre.master === true &&
  S.cosmeticPrice('banner_mestre') === null, banners.join(','));
// migracao skin antiga equipada/comprada
const p = { coins: 1000, diamonds: 100, points: 0,
  skinsOwned: ['arena_azul', 'noite_roxa', 'supernova'],
  equippedSkin: 'noite_roxa', favorites: ['skin:noite_roxa'] };
S.migrateLegacySkins(p, []);
check('migra equipada antiga p/ Botafogo', p.equippedSkin === 'time_botafogo');
check('saldo nao cai + reembolso', p.coins >= 1000 && p.diamonds >= 100,
  p.coins + '/' + p.diamonds);
check('skins antigas fora da posse', !p.skinsOwned.includes('noite_roxa') &&
  p.skinsOwned.includes('time_botafogo'));
// Mestre preservada 2020+
const m = { coins: 0, diamonds: 0, points: 2100,
  skinsOwned: ['mestre'], equippedSkin: 'mestre', favorites: [] };
S.migrateLegacySkins(m, []);
check('skin Mestre preservada 2020+', m.skinsOwned.includes('mestre') &&
  m.equippedSkin === 'mestre');
// banner Mestre desbloqueia so 2020+
const b1 = { points: 2019, cosmeticsOwned: [],
  equippedCosmetics: { banner: 'banner_mestre' }, favorites: [] };
S.normalizeCosmetics(b1);
check('banner Mestre nao equipa abaixo de 2020',
  b1.equippedCosmetics.banner === 'banner_botafogo');
const b2 = { points: 2020, cosmeticsOwned: [],
  equippedCosmetics: {}, favorites: [] };
S.normalizeCosmetics(b2);
check('banner Mestre desbloqueia em 2020',
  b2.cosmeticsOwned.includes('banner_mestre'));
// nome: profileOf expoe trocas restantes
check('catalogo sem skin antiga favorita',
  !S.validFavoriteKey('skin:noite_roxa') &&
  S.validFavoriteKey('skin:time_flamengo'));
console.log(passed + '/' + (passed + failed));
process.exit(failed ? 1 : 0);
