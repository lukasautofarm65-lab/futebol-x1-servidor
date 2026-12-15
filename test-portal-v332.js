// v3.32 portal332: portal no loadout + portal do autor no gol
const fs=require('fs');const s=fs.readFileSync(__dirname+'/server.js','utf8');
let ok=0,n=0;const chk=(name,c)=>{n++;if(c)ok++;console.log((c?'PASS ':'FAIL ')+name);};
chk('loadout portal',s.includes("portal: valid('portal', eq.portal)"));
chk('scorerPortal catalogo',s.includes("COSMETIC_CATALOG[pq].type === 'portal'"));
chk('goalSeq portal',s.includes('portal: scorerPortal'));
chk('broadcast goal portal',s.includes('celebration: scorerCelebration, portal: scorerPortal'));
chk('state goalSeq portal',s.includes('portal: this.goalSeq.portal || null'));
console.log(ok+'/'+n+' OK');process.exit(ok===n?0:1);
