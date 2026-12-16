// v4.20 AdMob rewarded: +10 ouros, limite 10/dia, idempotente,
// cooldown 10s, reset no dia seguinte (America/Sao_Paulo).
const assert = require('assert');
const S = require('./server.js');
let n = 0;
const check = (name, cond) => { assert(cond, name); n++; console.log('PASS', name); };

check('reward 10 ouros', S.ADS_REWARD_COINS420 === 10);
check('limite 10/dia', S.ADS_DAILY_LIMIT420 === 10);

const p = S.normalizePlayer({ id: 'p_ads', name: 'Ads', points: 0,
  createdAt: Date.now(), coins: 100, diamonds: 5000 });
check('normalize cria adsReward420', !!p.adsReward420 && p.adsReward420.count === 0);

const t0 = Date.parse('2026-12-16T15:00:00Z'); // 12:00 SP
let r = S.claimAdsReward420(p, 'req1', t0);
check('claim credita +10', r.status === 'claimed' && r.coins === 10 && p.coins === 110);
r = S.claimAdsReward420(p, 'req1', t0 + 60000);
check('mesmo reqId nao credita 2x', r.status === 'already' && p.coins === 110);
r = S.claimAdsReward420(p, 'req2', t0 + 5000);
check('cooldown 10s barra', r.status === 'cooldown' && p.coins === 110);
r = S.claimAdsReward420(p, 'req2', t0 + 11000);
check('apos cooldown credita', r.status === 'claimed' && p.coins === 120);

// completa o limite do dia (ja foram 2)
for (let i = 3; i <= 10; i++) {
  r = S.claimAdsReward420(p, 'req' + i, t0 + i * 11000);
  assert(r.status === 'claimed', 'claim ' + i);
}
check('10 anuncios = +100 ouros no dia', p.coins === 200 && p.adsReward420.count === 10);
r = S.claimAdsReward420(p, 'req11', t0 + 200000);
check('11o do dia = limite, sem credito', r.status === 'limit' && p.coins === 200);

const view = S.adsRewardView420(p);
check('view remaining 0', view.remaining === 0 && view.limit === 10 && view.rewardCoins === 10);

// dia seguinte em SP reseta
const t1 = Date.parse('2026-12-17T15:00:00Z');
r = S.claimAdsReward420(p, 'reqNovoDia', t1);
check('dia seguinte reseta e credita', r.status === 'claimed' && p.coins === 210 &&
  p.adsReward420.count === 1);

// profile expoe adsReward p/ o cliente mostrar restantes
const prof = S.profileOf(p);
check('profile.adsReward', prof.adsReward && prof.adsReward.limit === 10 && prof.adsReward.remaining >= 0 &&
  prof.adsReward.rewardCoins === 10);

// normalize preserva e saneia
const p2 = S.normalizePlayer({ id: 'p_ads2', name: 'Ads2', points: 0,
  createdAt: Date.now(), coins: 0, diamonds: 0,
  adsReward420: { day: '2026-12-16', count: 99, lastAt: -5, reqs: { a: 1, b: 'x' } } });
check('normalize clampa count e limpa reqs',
  p2.adsReward420.count === 10 && p2.adsReward420.lastAt === 0 &&
  Object.keys(p2.adsReward420.reqs).length === 1);

console.log(n + '/' + n + ' ok');
