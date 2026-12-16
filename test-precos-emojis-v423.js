// v4.23 precos dos emojis (Lucas): Chorando, Confuso, Provocador,
// Impressionado e Rindo Muito = 150 diamantes cada. Cliente+servidor.
const fs = require('fs');
const path = require('path');
const srv = require('./server.js');
let n = 0, bad = 0;
function t(ok, name) { n++; if (!ok) { bad++; console.log('FAIL', name); } }
const h = fs.readFileSync(path.join(process.env.HOME,
  'workspace/futebol-x1-apk/assets/index.html'), 'utf8');
const want = {
  emoji_chorando: '["emoji","emoji_chorando","Chorando","RARA","diamonds",150,',
  emoji_confuso: '["emoji","emoji_confuso","Confuso","RARA","diamonds",150,',
  emoji_troll: '["emoji","emoji_troll","Provocador","ÉPICA","diamonds",150,',
  emoji_impressionado:
    '["emoji","emoji_impressionado","Impressionado","ÉPICA","diamonds",150,',
  emoji_rindo: '["emoji","emoji_rindo","Rindo Muito","MÍTICA","diamonds",150,',
};
for (const [id, cli] of Object.entries(want)) {
  const c = srv.COSMETIC_CATALOG[id];
  t(c && c.type === 'emoji' && c.diamonds === 150 && !c.coins,
    id + ' servidor 150 diamantes ' + JSON.stringify(c));
  const p = srv.cosmeticPrice(id);
  t(p && p.currency === 'diamonds' && p.price === 150,
    id + ' cosmeticPrice ' + JSON.stringify(p));
  t(h.includes(cli), 'cliente ' + id + ' 150 diamantes');
}
// demais emojis intactos
t(srv.COSMETIC_CATALOG.emoji_feliz.coins === 300 &&
  srv.COSMETIC_CATALOG.emoji_raivoso.coins === 300 &&
  srv.COSMETIC_CATALOG.emoji_mestre.master === true,
  'demais emojis intactos');
// precos v4.21/v4.22 preservados
t(srv.SKIN_CATALOG.time_botafogo.coins === 600 &&
  srv.COSMETIC_CATALOG.ball_flamejante.coins === 200 &&
  srv.COSMETIC_CATALOG.ball_tecnologica.coins === 600,
  'precos skins/bolas preservados');
t(h.includes('<div id="ver">v4.23</div>'), 'rotulo v4.23');
console.log('precos emojis v423', (n - bad) + '/' + n);
process.exit(bad ? 1 : 0);
