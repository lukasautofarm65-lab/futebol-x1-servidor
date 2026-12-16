const fs=require('fs');
const h=fs.readFileSync(process.env.HOME+'/workspace/futebol-x1-apk/assets/index.html','utf8');
const srv=require(process.env.HOME+'/workspace/proactivity/futebol-x1-servidor/server.js');
let fail=0,ok=0;const t=(c,m)=>{c?ok++:(fail++,console.log('FAIL',m))};
t(h.includes('["emoji","emoji_rindo","Rindo Muito","MÍTICA","diamonds",140,'),'cliente MITICA 140 diamantes');
t(!h.includes('"emoji_rindo","Rindo Muito","RARA"'),'cliente sem RARA antiga');
t(h.includes('<div id="ver">v3.70</div>'),'rotulo v3.70');
const c=srv.COSMETIC_CATALOG.emoji_rindo;
t(c&&c.type==='emoji'&&c.diamonds===140&&!c.coins,'servidor 140 diamantes '+JSON.stringify(c));
const p=srv.cosmeticPrice('emoji_rindo');
t(p&&p.currency==='diamonds'&&p.price===140,'cosmeticPrice 140 diamantes '+JSON.stringify(p));
// consistencia cliente x servidor de todos cosmeticos
for(const m of h.matchAll(/\["(ball|trail|emoji|celebration|portal|banner)","([^"]+)","([^"]+)","([^"]+)","([^"]+)",(\d+),/g)){
 const[_,typ,id,nome,rar,cur,pr]=m;const cc=srv.COSMETIC_CATALOG[id];
 t(!!cc,id+' server');if(!cc)continue;
 if(cur==='free')t(cc.free,id+' free');else if(cur==='master')t(cc.master,id+' master');
 else t(cc[cur]===+pr,`${id} ${cur} ${pr} vs ${JSON.stringify(cc)}`);
}
console.log(`rindo-mitico v370 ${ok}/${ok+fail}`);process.exit(fail?1:0);
