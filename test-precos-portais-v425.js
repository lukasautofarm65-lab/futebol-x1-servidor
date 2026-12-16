// v4.25 portais (Lucas): Azul COMUM 150 ouros, Roxo RARA
// 300 ouros, Fogo/Eletrico EPICA 150 diamantes, Dourado
// LENDARIA 350, Cosmico MITICA 600. Rastros COMUM 200,
// RARA 650; banners COMUM 300, RARA 600 ouros (Botafogo
// era gratis/padrao). Mestre 2020+ intacto.
const fs = require('fs');
const path = require('path');
const srv = require('./server.js');
let n = 0, bad = 0;
function t(ok, name) { n++; if (!ok) { bad++; console.log('FAIL', name); } }
const h = fs.readFileSync(path.join(process.env.HOME,
  'workspace/futebol-x1-apk/assets/index.html'), 'utf8');
const want = {
  portal_azul: ['["portal","portal_azul","Portal Azul","COMUM","coins",150,', 'coins', 150],
  portal_roxo: ['["portal","portal_roxo","Portal Roxo","RARA","coins",300,', 'coins', 300],
  portal_fogo: ['["portal","portal_fogo","Portal de Fogo","ÉPICA","diamonds",150,', 'diamonds', 150],
  portal_eletrico: ['["portal","portal_eletrico","Portal Elétrico","ÉPICA","diamonds",150,', 'diamonds', 150],
  portal_dourado: ['["portal","portal_dourado","Portal Dourado","LENDÁRIA","diamonds",350,', 'diamonds', 350],
  portal_cosmico: ['["portal","portal_cosmico","Portal Cósmico","MÍTICA","diamonds",600,', 'diamonds', 600],
};
for (const [id, [cli, cur, price]] of Object.entries(want)) {
  const c = srv.COSMETIC_CATALOG[id];
  const other = cur === 'coins' ? 'diamonds' : 'coins';
  t(c && c.type === 'portal' && c[cur] === price && !c[other] && !c.free && !c.master,
    id + ' servidor ' + price + ' ' + cur + ' ' + JSON.stringify(c));
  const p = srv.cosmeticPrice(id);
  t(p && p.currency === cur && p.price === price,
    id + ' cosmeticPrice ' + JSON.stringify(p));
  t(h.includes(cli), 'cliente ' + id + ' ' + price + ' ' + cur);
}
// distribuicao de raridades no cliente: 1/1/2/1/1 (+ Mestre)
const rar = {};
for (const m of h.matchAll(/\["portal","(portal_[a-z]+)","[^\]]*?","(COMUM|RARA|ÉPICA|LENDÁRIA|MÍTICA)"/g)) {
  if (m[1] !== 'portal_mestre') rar[m[2]] = (rar[m[2]] || 0) + 1;
}
t(rar['COMUM'] === 1 && rar['RARA'] === 1 && rar['ÉPICA'] === 2 &&
  rar['LENDÁRIA'] === 1 && rar['MÍTICA'] === 1,
  'raridades 1/1/2/1/1 ' + JSON.stringify(rar));
// Mestre intacto e precos v4.21-v4.24 preservados
t(srv.COSMETIC_CATALOG.portal_mestre.master === true &&
  h.includes('["portal","portal_mestre","Portal Mestre Supremo","MÍTICA","master",0,'),
  'portal mestre intacto');
t(srv.SKIN_CATALOG.time_botafogo.coins === 600 &&
  srv.COSMETIC_CATALOG.ball_flamejante.coins === 200 &&
  srv.COSMETIC_CATALOG.emoji_rindo.diamonds === 150 &&
  srv.COSMETIC_CATALOG.celeb_confetes.coins === 200 &&
  srv.COSMETIC_CATALOG.celeb_neon.coins === 600,
  'precos anteriores preservados');
const trails = {
  trail_fumaca: ['["trail","trail_fumaca","Rastro de Fumaça","COMUM","coins",200,', 200],
  trail_verde: ['["trail","trail_verde","Energia Verde","COMUM","coins",200,', 200],
  trail_estrelas: ['["trail","trail_estrelas","Rastro de Estrelas","RARA","coins",650,', 650],
  trail_particulas: ['["trail","trail_particulas","Partículas Luminosas","RARA","coins",650,', 650],
  trail_roxa: ['["trail","trail_roxa","Energia Roxa","RARA","coins",650,', 650],
};
for (const [id, [cli, price]] of Object.entries(trails)) {
  const c = srv.COSMETIC_CATALOG[id];
  t(c && c.type === 'trail' && c.coins === price && !c.diamonds,
    id + ' servidor ' + price + ' ouros ' + JSON.stringify(c));
  const p = srv.cosmeticPrice(id);
  t(p && p.currency === 'coins' && p.price === price,
    id + ' cosmeticPrice ' + JSON.stringify(p));
  t(h.includes(cli), 'cliente ' + id + ' ' + price + ' ouros');
}
t(srv.COSMETIC_CATALOG.trail_fogo.diamonds === 100 &&
  srv.COSMETIC_CATALOG.trail_dourada.diamonds === 250 &&
  srv.COSMETIC_CATALOG.trail_mestre.master === true,
  'demais rastros intactos');
const banners = {
  banner_botafogo: ['["banner","banner_botafogo","Banner Botafogo","COMUM","coins",300,', 300],
  banner_fluminense: ['["banner","banner_fluminense","Banner Fluminense","COMUM","coins",300,', 300],
  banner_palmeiras: ['["banner","banner_palmeiras","Banner Palmeiras","RARA","coins",600,', 600],
  banner_corinthians: ['["banner","banner_corinthians","Banner Corinthians","RARA","coins",600,', 600],
};
for (const [id, [cli, price]] of Object.entries(banners)) {
  const c = srv.COSMETIC_CATALOG[id];
  t(c && c.type === 'banner' && c.coins === price && !c.free && !c.diamonds,
    id + ' servidor ' + price + ' ouros ' + JSON.stringify(c));
  const p = srv.cosmeticPrice(id);
  t(p && p.currency === 'coins' && p.price === price,
    id + ' cosmeticPrice ' + JSON.stringify(p));
  t(h.includes(cli), 'cliente ' + id + ' ' + price + ' ouros');
}
t(srv.COSMETIC_DEFAULTS.banner === null,
  'COSMETIC_DEFAULTS.banner null ' + srv.COSMETIC_DEFAULTS.banner);
t(srv.COSMETIC_CATALOG.banner_flamengo.diamonds === 120 &&
  srv.COSMETIC_CATALOG.banner_mestre.master === true,
  'demais banners intactos');
t(h.includes('<div id="ver">v4.25</div>'), 'rotulo v4.25');
console.log('precos portais+rastros+banners v425', (n - bad) + '/' + n);
process.exit(bad ? 1 : 0);
