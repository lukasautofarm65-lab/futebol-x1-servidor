// v2.24 sequencia profissional de gol (servidor autoritativo)
'use strict';
const assert=require('assert');
const {Match}=require('./server.js');
let n=0;const ok=(c,m)=>{assert(c,m);n++;console.log('OK',m);};
function mkMatch(){
  const m=new Match({gone:true},{gone:true});
  clearInterval(m.timer); m.msgs=[]; m.broadcast=o=>m.msgs.push(o);
  m.koActive=false; return m;
}
function shoot(m,x,y,vx,vy){m.koActive=false;m.players[0].x=530;m.players[0].y=80;m.players[1].x=530;m.players[1].y=500;m.ball={x,y,vx,vy};for(let i=0;i<90&&!m.goalSeq;i++)m.step(1/60);}
// 1) gol lado direito, bola para na rede 2s, relogio pausado
let m=mkMatch(); m.timeLeft=100;
shoot(m,1000,290,700,0);
ok(m.score[0]===1&&m.goalSeq&&m.goalSeq.state==='CELEBRATING','gol registrado 1x + CELEBRATING');
const gx=m.ball.x,gy=m.ball.y,tl=m.timeLeft;
ok(gx>1060,'bola dentro da rede x='+gx.toFixed(1));
const goalMsg=m.msgs.find(o=>o.t==='goal');
ok(goalMsg&&goalMsg.celebDur===2&&goalMsg.ball.x>1060,'evento goal com bola na rede + celebDur 2');
for(let i=0;i<60;i++)m.step(1/60); // 1s
ok(m.ball.x===gx&&m.ball.y===gy,'bola parada na rede apos 1s (0px)');
ok(m.timeLeft===tl,'relogio pausado durante comemoracao');
ok(m.score[0]===1,'sem gol duplicado durante sequencia');
// chute claim recusado na comemoracao
m.applyKickClaim(0,{power:640,id:1,x:gx,y:gy,vx:500,vy:0});
ok(m.ball.x===gx&&m.ball.vx===0,'claim de chute recusado na comemoracao');
for(let i=0;i<59;i++)m.step(1/60);
ok(!!m.goalSeq,'ainda comemorando antes de 2s');
m.step(1/60);m.step(1/60);
ok(!m.goalSeq&&m.ball.x===530&&m.ball.y===290,'apos 2s bola no centro');
ok(m.msgs.some(o=>o.t==='kickoff_reset'&&o.koSide===1),'kickoff_reset p/ quem sofreu');
ok(m.koActive&&m.koSide===1,'barreira de saida reativada');
// 2) segundo gol, outro autor, posicao/velocidade diferentes
shoot(m,60,240,-650,40);
ok(m.score[1]===1&&m.goalSeq.scorer===1,'2o gol autor diferente');
for(let i=0;i<125;i++)m.step(1/60);
ok(!m.goalSeq&&m.ball.x===530,'reinicio apos 2o gol');
// 3) gol lento perto do poste
m=mkMatch(); shoot(m,1040,215,260,0);
ok(m.score[0]===1&&!!m.goalSeq,'gol lento/perto do poste entra na sequencia');
// 4) gol de ouro: comemora 2s, so depois encerra
m=mkMatch(); m.goldenGoal=true; m.score=[2,2];
let ended=false; m.onEnd=()=>ended=true;
shoot(m,1000,290,700,0);
ok(m.score[0]===3&&!!m.goalSeq&&!ended,'gol de ouro comemora antes de encerrar');
for(let i=0;i<125;i++)m.step(1/60);
ok(ended&&m.ended,'gol de ouro encerra apos 2s');
// 5) estado p/ reconexao traz goalSeq
m=mkMatch(); shoot(m,1000,290,700,0); m.msgs.length=0; m.broadcastState(true); // reconexao forca mesmo tick (ss novo)
const st=m.msgs.find(o=>o.t==='state');
ok(st.goalSeq&&st.goalSeq.scorer===0&&st.goalSeq.t>1.9,'state traz goalSeq (reconexao)');
console.log('goal-seq v2.24:',n,'OK');
