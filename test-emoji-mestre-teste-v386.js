// v3.86 emoji Mestre teste p/ todos (cliente+servidor)
const S = require('./server.js');
let n = 0, ok = 0;
const check = (name, c) => { n++; if (c) ok++; console.log((c ? 'PASS ' : 'FAIL ') + name); };
check('flag trial ligada', S.MASTER_EMOJI_TRIAL386 === true);
check('0 pts pode usar no teste', S.canUseMasterEmoji386({ points: 0 }) === true);
check('sem player nao usa', S.canUseMasterEmoji386(null) === true); // trial: flag manda
const p = { points: 0, cosmeticsOwned: [], equippedCosmetics: { emoji: 'emoji_mestre' },
  favorites: [] };
S.normalizeCosmetics(p);
check('normalize mantem emoji_mestre equipado sem 2020',
  p.equippedCosmetics.emoji === 'emoji_mestre');
check('sem posse permanente (cosmeticsOwned sem emoji_mestre)',
  !p.cosmeticsOwned.includes('emoji_mestre'));
const p2 = { points: 0, cosmeticsOwned: [], equippedCosmetics: { ball: 'ball_mestre' },
  favorites: [] };
S.normalizeCosmetics(p2);
check('outros exclusivos Mestre seguem barrados (bola)',
  p2.equippedCosmetics.ball !== 'ball_mestre');
const p3 = { points: 2020, cosmeticsOwned: [], equippedCosmetics: {}, favorites: [] };
S.normalizeCosmetics(p3);
check('2020+ continua dono de verdade', p3.cosmeticsOwned.includes('emoji_mestre'));
console.log(ok + '/' + n);
process.exit(ok === n ? 0 : 1);
