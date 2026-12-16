// Recompensas Mestre: coletar/equipar/usar somente com 2020+ atuais.
const fs=require('fs'),path=require('path');
const DB=path.join(__dirname,'ranked-data.json');
const backup=fs.existsSync(DB)?fs.readFileSync(DB):null;
const S=require('./server.js');let ok=0,n=0;
const t=(c,m)=>{n++;if(c)ok++;console.log((c?'PASS ':'FAIL ')+m)};
try{
 t(S.MASTER_SKIN_TRIAL378===false,'trial skin desligado');
 t(S.MASTER_EMOJI_TRIAL386===false,'trial emoji desligado');
 const low={points:2019,skinsOwned:['mestre'],equippedSkin:'mestre',defaultSkin:'skin_padrao_azul'};
 t(!S.canEquipSkin378(low,'mestre'),'2019 nao equipa skin mesmo com posse antiga');
 S.migrateLegacySkins(low,[]);
 t(low.equippedSkin==='skin_padrao_azul','2019 desequipa skin Mestre');
 const high={points:2020,skinsOwned:[],equippedSkin:'skin_padrao_azul',defaultSkin:'skin_padrao_azul'};
 S.migrateLegacySkins(high,[]);
 t(high.skinsOwned.includes('mestre')&&S.canEquipSkin378(high,'mestre'),'2020 coleta e equipa skin');
 t(!S.canUseMasterEmoji386({points:2019}),'2019 nao usa emoji Mestre');
 t(S.canUseMasterEmoji386({points:2020}),'2020 usa emoji Mestre');
 const ids=['banner_mestre','emoji_mestre','ball_mestre','trail_mestre','celeb_mestre','portal_mestre'];
 const p={points:2019,cosmeticsOwned:[...ids],favorites:[],equippedCosmetics:{banner:'banner_mestre',emoji:'emoji_mestre',ball:'ball_mestre',trail:'trail_mestre',celebration:'celeb_mestre',portal:'portal_mestre'}};
 S.normalizeCosmetics(p);
 t(Object.values(p.equippedCosmetics).every(id=>!ids.includes(id)),'2019 desequipa todas recompensas Mestre');
 const q={points:2020,cosmeticsOwned:[],favorites:[],equippedCosmetics:{}};
 S.normalizeCosmetics(q);
 t(ids.every(id=>q.cosmeticsOwned.includes(id)),'2020 coleta todas recompensas Mestre');
 const db=S.rankedDb();db.players.master2020low={id:'master2020low',name:'Low',points:0,coins:0,diamonds:0,skinsOwned:['mestre'],equippedSkin:'mestre',cosmeticsOwned:[],equippedCosmetics:{},favorites:[],friends:[],history:[],achievements:{},stats:{},shopState:{}};
 t(S.loadoutOf({accountId:'master2020low'}).skin!=='mestre','online nao mostra skin Mestre abaixo de 2020');
 delete db.players.master2020low;
}finally{if(backup)fs.writeFileSync(DB,backup)}
console.log(`mestre-2020 ${ok}/${n}`);process.exit(ok===n?0:1);
