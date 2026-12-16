const fs=require('fs');const h=fs.readFileSync(process.env.HOME+'/workspace/futebol-x1-apk/assets/index.html','utf8');
const srv=require(process.env.HOME+'/workspace/proactivity/futebol-x1-servidor/server.js');
let fail=0,ok=0;const t=(c,m)=>{c?ok++:(fail++,console.log('FAIL',m))};
for(const m of h.matchAll(/\["(ball|trail|emoji|celebration|portal|banner)","([^"]+)","([^"]+)","([^"]+)","([^"]+)",(\d+),/g)){
 const[_,typ,id,nome,rar,cur,pr]=m;const c=srv.COSMETIC_CATALOG[id];
 t(!!c,id+' server');if(!c)continue;
 if(cur==='free')t(c.free,id+' free');else if(cur==='master')t(c.master,id+' master');
 else t(c[cur]===+pr,`${id} ${cur} ${pr} vs ${JSON.stringify(c)}`);
}
for(const m of h.matchAll(/\{id:"([^"]+)",nome:"([^"]+)",rar:"([^"]+)",cur:"([^"]+)",preco:(\d+),/g)){
 const[_,id,nome,rar,cur,pr]=m;const c=srv.SKIN_CATALOG[id];t(!!c,id);
 if(c&&cur!=='free'&&cur!=='master'&&+pr>0)t(c[cur]===+pr,`${id} ${cur} ${pr} vs ${JSON.stringify(c)}`);
}
t(srv.WALLET_FLOOR===0,'floor 0');
const p={coins:5,diamonds:7};srv.applyWalletFloor(p);t(p.coins===5&&p.diamonds===7,'nao completa nem reduz');
t(srv.cashbackCoinsFor('diamonds',950)===0,'sem cashback');
t(srv.dailyOffer().discountPct===0,'sem desconto');
for(const x of ['70,"Punhado de Diamantes","R$ 5,00"','150,"Diamante","R$ 9,99"','5250,"Grande Saco de Diamantes","R$ 229,99"','Ouro não é vendido'])t(h.includes(x),x);
t(!h.includes('Punhado de Ouro'),'sem pack ouro');
console.log(`economia v368 ${ok}/${ok+fail}`);process.exit(fail?1:0);
