// v4.21 (Lucas): Botafogo/Fluminense 600 ouros,
// Palmeiras/Corinthians 1500 ouros — cliente e servidor.
const fs = require('fs');
const h = fs.readFileSync(
  process.env.HOME + '/workspace/futebol-x1-apk/assets/index.html', 'utf8');
const srv = require(process.env.HOME +
  '/workspace/proactivity/futebol-x1-servidor/server.js');
let fail = 0, ok = 0;
const t = (c, m) => { c ? ok++ : (fail++, console.log('FAIL', m)); };

const esperado = {
  time_botafogo: 600,
  time_fluminense: 600,
  time_palmeiras: 1500,
  time_corinthians: 1500,
};
for (const [id, preco] of Object.entries(esperado)) {
  // servidor autoritativo
  t(srv.SKIN_CATALOG[id] && srv.SKIN_CATALOG[id].coins === preco,
    `${id} servidor ${preco} vs ${JSON.stringify(srv.SKIN_CATALOG[id])}`);
  // preco efetivo de compra (sem desconto furando a tabela)
  const p = srv.priceForSkin(id);
  t(p && p.currency === 'coins' && p.basePrice === preco &&
    p.price === preco && p.discountPct === 0,
    `${id} priceForSkin ${JSON.stringify(p)}`);
  // cliente (SKIN_LIST da loja)
  const re = new RegExp('\\{id:"' + id +
    '",nome:"[^"]+",rar:"[^"]+",cur:"coins",preco:(\\d+),');
  const m = h.match(re);
  t(!!m && +m[1] === preco, `${id} cliente ${m && m[1]} vs ${preco}`);
}
// precos antigos fora do catalogo dessas skins
t(!h.includes('id:"time_botafogo",nome:"Botafogo",rar:"COMUM",cur:"coins",preco:1500'),
  'botafogo sem preco antigo no cliente');
t(!h.includes('id:"time_palmeiras",nome:"Palmeiras",rar:"RARA",cur:"coins",preco:3500'),
  'palmeiras sem preco antigo no cliente');
// Bola Flamejante COMUM, preco comum de bola = 1000 ouros
t(srv.COSMETIC_CATALOG.ball_flamejante.type === 'ball' &&
  srv.COSMETIC_CATALOG.ball_flamejante.coins === 1000 &&
  !srv.COSMETIC_CATALOG.ball_flamejante.diamonds,
  'bola flamejante servidor 1000 ouros');
const bp = srv.cosmeticPrice('ball_flamejante');
t(bp && bp.currency === 'coins' && bp.price === 1000,
  'bola flamejante cosmeticPrice ' + JSON.stringify(bp));
t(srv.BALL_RARITY333.ball_flamejante === 0,
  'bola flamejante raridade ranqueada comum (0)');
t(h.includes('["ball","ball_flamejante","Bola Flamejante","COMUM","coins",1000,'),
  'bola flamejante cliente COMUM 1000');
t(!h.includes('["ball","ball_flamejante","Bola Flamejante","ÉPICA","diamonds",120,'),
  'bola flamejante sem epica/diamantes no cliente');
// demais skins de times intactas
t(srv.SKIN_CATALOG.time_flamengo.diamonds === 180, 'flamengo 180 intacto');
t(srv.SKIN_CATALOG.time_real_madrid.diamonds === 950, 'real 950 intacto');
t(h.includes('<div id="ver">v4.21</div>'), 'rotulo v4.21');

console.log(`precos skins v421 ${ok}/${ok + fail}`);
process.exit(fail ? 1 : 0);
