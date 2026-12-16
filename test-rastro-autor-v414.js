'use strict';
// v4.14: rastro da bola conforme quem chutou/passou por ultimo.
const S = require('./server.js');
let ok = 0, fail = 0;
const t = (c, m) => { c ? ok++ : (fail++, console.log('FAIL', m)); };
const fake = () => ({ gone: false, socket: null, name: 'T' });
const m = new S.Match(fake(), fake());
const sent = [];
m.broadcast = obj => sent.push(obj);
t(m.trailSide414 === -1, 'inicio sem autor');
// lado 0 chuta: autor 0 + evento kick com trailSide/st
m.players[0].x = m.ball.x - 50; m.players[0].y = m.ball.y;
let eff = m.applyActionKick(0, false, { x: 1, y: 0 },
  m.actionGeometry(m.players[0]), 1, Date.now());
t(!!eff && m.trailSide414 === 0, 'chute lado0 vira autor');
let kick = sent.filter(x => x.t === 'kick').pop();
t(kick && kick.side === 0 && kick.trailSide === 0 &&
  typeof kick.st === 'number', 'kick lado0 trailSide+st');
// lado 1 passa: autor troca p/ 1
m.ball.x = 800; m.ball.y = 450; m.ball.vx = 0; m.ball.vy = 0;
m.players[1].x = m.ball.x + 50; m.players[1].y = m.ball.y;
eff = m.applyActionKick(1, true, { x: -1, y: 0 },
  m.actionGeometry(m.players[1]), 1, Date.now());
t(!!eff && m.trailSide414 === 1, 'passe lado1 vira autor');
kick = sent.filter(x => x.t === 'kick').pop();
t(kick && kick.side === 1 && kick.trailSide === 1, 'kick lado1 trailSide');
// state leva o autor (reconexao)
sent.length = 0; m.tick++; m.broadcastState(true);
const st = sent.find(x => x.t === 'state');
t(st && st.trailSide === 1, 'state trailSide=1');
// reject mantem autor oficial anterior
const rej = [];
m.clients[0].socket = { destroyed: false,
  write: buf => rej.push(buf.toString()) };
m.sendKickReject(0, 99, 640, 'no_contact');
t(rej.join('').includes('"trailSide":1'), 'reject trailSide oficial');
// reset limpa
m.resetPositions(0);
t(m.trailSide414 === -1, 'reset limpa autor');
// loadout do adversario leva o rastro equipado validado
const db = S.rankedDb();
db.players.__t414 = { id: '__t414', name: 'T414', points: 0,
  coins: 0, diamonds: 0, skinsOwned: [], cosmeticsOwned: ['trail_eletrica'],
  equippedCosmetics: { trail: 'trail_eletrica' } };
t(S.loadoutOf({ accountId: '__t414' }).trail === 'trail_eletrica',
  'loadout leva rastro do adversario');
delete db.players.__t414;
m.destroy();
console.log(`rastro-autor-v414 servidor: ${ok}/${ok + fail}`);
process.exit(fail ? 1 : 0);
