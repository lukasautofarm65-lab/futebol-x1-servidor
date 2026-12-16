// v4.24 precos das comemoracoes (Lucas): Confetes da Arena
// COMUM 200 ouros, Chuva de Estrelas/Festa Neon RARA 600.
// Cliente+servidor; conta nova sem Confetes gratis/equipada.
const fs = require('fs');
const path = require('path');
const srv = require('./server.js');
let n = 0, bad = 0;
function t(ok, name) { n++; if (!ok) { bad++; console.log('FAIL', name); } }
const h = fs.readFileSync(path.join(process.env.HOME,
  'workspace/futebol-x1-apk/assets/index.html'), 'utf8');
const want = {
  celeb_confetes: ['["celebration","celeb_confetes","Confetes da Arena","COMUM","coins",200,', 200],
  celeb_estrelas: ['["celebration","celeb_estrelas","Chuva de Estrelas","RARA","coins",600,', 600],
  celeb_neon: ['["celebration","celeb_neon","Festa Neon","RARA","coins",600,', 600],
};
for (const [id, [cli, price]] of Object.entries(want)) {
  const c = srv.COSMETIC_CATALOG[id];
  t(c && c.type === 'celebration' && c.coins === price && !c.free && !c.diamonds,
    id + ' servidor ' + price + ' ouros ' + JSON.stringify(c));
  const p = srv.cosmeticPrice(id);
  t(p && p.currency === 'coins' && p.price === price,
    id + ' cosmeticPrice ' + JSON.stringify(p));
  t(h.includes(cli), 'cliente ' + id + ' ' + price + ' ouros');
}
// padrao: conta nova sem comemoracao equipada/gratis
t(srv.COSMETIC_DEFAULTS.celebration === null,
  'COSMETIC_DEFAULTS.celebration null ' + srv.COSMETIC_DEFAULTS.celebration);
const src = fs.readFileSync(path.join(__dirname, 'server.js'), 'utf8');
t(src.includes("cosmeticsOwned: ['ball_classica'], // v4.24"),
  'conta nova nao ganha Confetes');
// demais comemoracoes intactas
t(srv.COSMETIC_CATALOG.celeb_fogos.diamonds === 150 &&
  srv.COSMETIC_CATALOG.celeb_dourada.diamonds === 350 &&
  srv.COSMETIC_CATALOG.celeb_mestre.master === true,
  'demais comemoracoes intactas');
// precos v4.21-v4.23 preservados
t(srv.SKIN_CATALOG.time_botafogo.coins === 600 &&
  srv.COSMETIC_CATALOG.ball_flamejante.coins === 200 &&
  srv.COSMETIC_CATALOG.emoji_rindo.diamonds === 150,
  'precos skins/bolas/emojis preservados');
t(h.includes('<div id="ver">v4.24</div>'), 'rotulo v4.24');
console.log('precos comemoracoes v424', (n - bad) + '/' + n);
process.exit(bad ? 1 : 0);
