// v2.30 barreira de saida: contagem de 3s, libera garantido
'use strict';
const assert=require('assert');
const {Match,KO_COUNTDOWN_MS}=require('./server.js');
let n=0;const ok=(c,m)=>{assert(c,m);n++;console.log('OK',m);};
function mk(){const m=new Match({gone:true},{gone:true});clearInterval(m.timer);
  m.msgs=[];m.broadcast=o=>m.msgs.push(o);return m;}
ok(KO_COUNTDOWN_MS===3000,'KO_COUNTDOWN_MS=3000');
// inicio: barreira ativa, adversario clampado, relogio pausado
let m=mk();m.timeLeft=100;const ko=m.koSide,opp=1-ko;
ok(m.koActive&&m.koLeftMs()>2900&&m.koLeftMs()<=3000,'inicio: contagem ~3s leftMs='+m.koLeftMs());
m.players[opp].x=530;m.players[opp].y=290;m.step(1/60);
// v3.17 congelado317: regra nova do Lucas substitui a barreira —
// os dois CONGELADOS no lugar durante a contagem (sem empurrao).
ok(m.players[opp].x===530&&m.players[opp].y===290&&m.players[opp].vx===0,'adversario congelado no lugar (v3.17)');
ok(m.timeLeft===100,'relogio pausado durante contagem');
// toque/chute de quem sai NAO derruba antes dos 3s
m.players[ko].x=530;m.players[ko].y=290;m.ball={x:530,y:290,vx:0,vy:0};
for(let i=0;i<30;i++)m.step(1/60);
ok(m.koActive,'toque de quem sai nao derruba a barreira (3s completos)');
// timeout garantido no step (sem broadcast/clamp): libera + evento 1x
m.koUntil=Date.now()-1;m.step(1/60);
ok(!m.koActive,'timeout libera a barreira');
ok(m.msgs.filter(o=>o.t==='kickoff_release').length===1,'kickoff_release 1x');
m.step(1/60);
ok(m.msgs.filter(o=>o.t==='kickoff_release').length===1,'sem release duplicado');
ok(m.timeLeft<100,'relogio volta a contar apos VAI');
// state traz leftMs p/ reconexao sincronizar contagem
m=mk();m.koUntil=Date.now()+1500;m.msgs.length=0;m.broadcastState();
let st=m.msgs.find(o=>o.t==='state');
ok(st.ko.active&&st.ko.leftMs>1400&&st.ko.leftMs<=1500,'state ko.leftMs p/ reconexao='+st.ko.leftMs);
ok(m.koLeftMs()>1400,'koLeftMs() p/ matched de reconexao');
// pos-gol: comemoracao 2s -> kickoff_reset com koMs=3000 -> libera em 3s
m=mk();m.koActive=false;m.players[0].x=530;m.players[0].y=80;m.players[1].x=530;m.players[1].y=500;
m.ball={x:1000,y:290,vx:700,vy:0};
for(let i=0;i<90&&!m.goalSeq;i++)m.step(1/60);
ok(!!m.goalSeq,'gol entra na sequencia');
for(let i=0;i<125;i++)m.step(1/60);
const kr=m.msgs.find(o=>o.t==='kickoff_reset');
ok(kr&&kr.koMs===3000&&kr.koSide===1,'kickoff_reset koMs=3000 p/ quem sofreu');
ok(m.koActive&&m.ball.x===530,'bola no centro + barreira armada');
const tl=m.timeLeft;
for(let i=0;i<60;i++)m.step(1/60);
ok(m.koActive&&m.timeLeft===tl,'1s de contagem: barreira ativa, relogio pausado');
m.koUntil=Date.now()-1;m.step(1/60);
ok(!m.koActive&&m.msgs.some(o=>o.t==='kickoff_release'),'pos-gol libera no timeout');
// gol de ouro: sem contagem depois (encerra)
m=mk();m.goldenGoal=true;m.score=[2,2];let ended=false;m.onEnd=()=>ended=true;
m.koActive=false;m.players[0].x=530;m.players[0].y=80;m.players[1].x=530;m.players[1].y=500;
m.ball={x:1000,y:290,vx:700,vy:0};
for(let i=0;i<90&&!m.goalSeq;i++)m.step(1/60);
for(let i=0;i<125;i++)m.step(1/60);
ok(ended&&!m.msgs.some(o=>o.t==='kickoff_reset'),'gol de ouro encerra sem kickoff');
console.log('kickoff v2.30 servidor:',n,'OK');
