// v3.06 conjunto banner+skin dos mesmos 10 times (unitario).
'use strict';
process.env.RANKED_DATA_FILE = require('path').join(
  require('os').tmpdir(), 'x1-times-v306-' + Date.now() + '.json');
const S = require('./server.js');
let passed = 0, failed = 0;
function check(name, cond, extra) {
  if (cond) { passed++; console.log('  PASS ' + name + (extra ? ' — ' + extra : '')); }
  else { failed++; console.log('  FAIL ' + name + (extra ? ' — ' + extra : '')); }
}
const TEAMS = ['botafogo','fluminense','palmeiras','corinthians','flamengo',
  'gremio','liverpool','bayern','real_madrid','barcelona'];
const banners = Object.entries(S.COSMETIC_CATALOG)
  .filter(([, c]) => c.type === 'banner').map(([id]) => id);
check('10 banners de times', banners.length === 10 &&
  TEAMS.every(t => banners.includes('banner_' + t)), banners.join(','));
check('10 skins de times', TEAMS.every(t => !!S.SKIN_CATALOG['time_' + t]));
check('skins atuais + Mestre mantidas',
  !!S.SKIN_CATALOG.arena_azul && !!S.SKIN_CATALOG.supernova &&
  S.SKIN_CATALOG.mestre.master === true);
check('padrao banner Botafogo gratis',
  S.COSMETIC_DEFAULTS.banner === 'banner_botafogo' &&
  S.COSMETIC_CATALOG.banner_botafogo.free === true);
check('precos coerentes conjunto Flamengo',
  S.COSMETIC_CATALOG.banner_flamengo.diamonds === 45 &&
  S.SKIN_CATALOG.time_flamengo.diamonds === 45);
check('precos coerentes conjunto Barcelona',
  S.COSMETIC_CATALOG.banner_barcelona.diamonds === 110 &&
  S.SKIN_CATALOG.time_barcelona.diamonds === 160);
// migracao: banner antigo comprado/equipado -> time do mesmo slot
const p = { cosmeticsOwned: ['banner_arena', 'banner_fogo', 'banner_supremo'],
  equippedCosmetics: { banner: 'banner_fogo' },
  favorites: ['banner_ouro', 'skin:time_flamengo'] };
S.normalizeCosmetics(p);
check('migracao banner antigo sem perder compra',
  p.cosmeticsOwned.includes('banner_botafogo') &&
  p.cosmeticsOwned.includes('banner_flamengo') &&
  p.cosmeticsOwned.includes('banner_barcelona') &&
  p.equippedCosmetics.banner === 'banner_flamengo' &&
  p.favorites.includes('banner_liverpool') &&
  p.favorites.includes('skin:time_flamengo'),
  JSON.stringify(p.cosmeticsOwned));
check('favorito skin de time valido',
  S.validFavoriteKey('skin:time_barcelona') &&
  S.validFavoriteKey('banner_barcelona'));
console.log(passed + '/' + (passed + failed));
process.exit(failed ? 1 : 0);
