// v2.19: comemoracao equipada aparece no gol (offline/online)
const fs=require('fs'),assert=require('assert');
const html=fs.readFileSync(process.env.HOME+'/workspace/futebol-x1-apk/assets/index.html','utf8');
const server=fs.readFileSync(__dirname+'/server.js','utf8');
let n=0;const ok=(c,m)=>{assert(c,m);n++;console.log('OK',m);};
ok(html.includes('id="celebFx"'),'overlay celebFx existe');
ok(html.includes('nsCelebrate(B.x,B.y,who===humanTeam?null:"celeb_confetes",goldenGoal)'),'offline celebra autor do gol');
ok(html.includes('m.celebration||'),'online usa comemoracao propagada');
ok(server.includes('celebration: scorerCelebration'),'servidor propaga celebration no goal');
ok(server.includes("COSMETIC_CATALOG[eq].type === 'celebration'"),'servidor valida item');
// executa nsCelebrate isolado com stubs
const start=html.indexOf('let nsCelebTimer=0;');
const end=html.indexOf('function nsPortalSpawn',start);
const code=html.slice(start,end);
const NS_BY_ID={
 celeb_confetes:{id:'celeb_confetes',type:'celebration',nome:'Confetes da Arena',icon:'🎊',c1:'#38bdf8',c2:'#1e3a8a',acc:'#f5c542'},
 celeb_lendaria:{id:'celeb_lendaria',type:'celebration',nome:'Celebração Lendária',icon:'🏆',c1:'#fef3c7',c2:'#92400e',acc:'#ffffff'},
 celeb_neon:{id:'celeb_neon',type:'celebration',nome:'Festa Neon',icon:'✦',c1:'#22d3ee',c2:'#500724',acc:'#f0abfc'}};
let equipped='celeb_lendaria',particles=0;
const fx={innerHTML:'',offsetWidth:100,style:{setProperty(){}},classList:{_s:new Set(),add(c){this._s.add(c)},remove(c){this._s.delete(c)},contains(c){return this._s.has(c)}}};
const cfg={reduceFx:false};
const $=id=>id==='celebFx'?fx:null;
const nsEquipped=()=>'celeb_lendaria';
const nsFxColors=it=>[it.c1,it.acc,'#fff',it.c2];
const nsFxSpawn=()=>particles++;
const quality=()=>'med';
eval(code);
nsCelebrate(100,100,null,false);
ok(fx.classList.contains('on')&&fx.innerHTML.includes('Celebração Lendária')&&fx.innerHTML.includes('🏆'),'proprio gol mostra equipada (lendaria)');
ok(particles===80,'particulas canvas 80');
particles=0;nsCelebrate(0,0,'celeb_neon',false);
ok(fx.innerHTML.includes('Festa Neon'),'gol do adversario mostra a dele (neon)');
nsCelebrate(0,0,'item_invalido',true);
ok(fx.innerHTML.includes('GOL DE OURO')&&fx.innerHTML.includes('Celebração Lendária'),'invalido cai na equipada + gol de ouro');
cfg.reduceFx=true;particles=0;nsCelebrate(0,0,null,false);
ok(fx.classList.contains('on')&&!fx.innerHTML.includes('celebPiece')&&particles===0,'reduzir efeitos: banner leve sem pecas/particulas');
console.log('celebration v2.19:',n,'OK');
