// v4.22 precos das bolas (Lucas): Flamejante 200, Arena X1 200,
// Tecnologica/Futurista raras 600 ouros. Cliente+servidor.
const fs = require('fs');
const path = require('path');
const srv = require('./server.js');
let n = 0, bad = 0;
function t(ok, name) { n++; if (!ok) { bad++; console.log('FAIL', name); } }
const h = fs.readFileSync(path.join(process.env.HOME,
  'workspace/futebol-x1-apk/assets/index.html'), 'utf8');
const want = { ball_flamejante: 200, ball_arena: 200,
               ball_tecnologica: 600, ball_futurista: 600 };
for (const [id, price] of Object.entries(want)) {
  const c = srv.COSMETIC_CATALOG[id];
  t(c && c.type === 'ball' && c.coins === price && !c.diamonds && !c.free,
    id + ' servidor ' + price + ' ouros ' + JSON.stringify(c));
  const p = srv.cosmeticPrice(id);
  t(p && p.currency === 'coins' && p.price === price,
    id + ' cosmeticPrice ' + JSON.stringify(p));
}
t(h.includes('["ball","ball_arena","Bola Arena X1","COMUM","coins",200,'),
  'cliente Arena X1 COMUM 200');
t(h.includes('["ball","ball_flamejante","Bola Flamejante","COMUM","coins",200,'),
  'cliente Flamejante COMUM 200');
t(h.includes('["ball","ball_tecnologica","Bola Tecnológica","RARA","coins",600,'),
  'cliente Tecnologica RARA 600');
t(h.includes('["ball","ball_futurista","Bola Futurista","RARA","coins",600,'),
  'cliente Futurista RARA 600');
t(!h.includes('["ball","ball_arena","Bola Arena X1","COMUM","free",0,'),
  'Arena X1 nao e mais gratis no cliente');
// precos das skins v4.21 preservados
t(srv.SKIN_CATALOG.time_botafogo.coins === 600 &&
  srv.SKIN_CATALOG.time_fluminense.coins === 600 &&
  srv.SKIN_CATALOG.time_palmeiras.coins === 1500 &&
  srv.SKIN_CATALOG.time_corinthians.coins === 1500,
  'skins times 600/600/1500/1500 preservadas');
// demais bolas intactas
t(srv.COSMETIC_CATALOG.ball_eletrica.diamonds === 120 &&
  srv.COSMETIC_CATALOG.ball_cosmica.diamonds === 650 &&
  srv.COSMETIC_CATALOG.ball_classica.defaultOnly === true,
  'demais bolas intactas');
t(h.includes('<div id="ver">v4.22</div>'), 'rotulo v4.22');
console.log('precos bolas v422', (n - bad) + '/' + n);
process.exit(bad ? 1 : 0);
