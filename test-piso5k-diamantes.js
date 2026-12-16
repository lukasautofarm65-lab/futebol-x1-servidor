// Piso 5.000 diamantes ao entrar (ordem Lucas 2026-12-16)
const srv=require(process.env.HOME+'/workspace/proactivity/futebol-x1-servidor/server.js');
let fail=0,ok=0;const t=(c,m)=>{c?ok++:(fail++,console.log('FAIL',m))};
t(srv.WALLET_FLOOR===5000,'floor 5000');
let p={coins:0,diamonds:0};t(srv.applyWalletFloor(p)===true&&p.diamonds===5000&&p.coins===0,'0 -> 5000, ouro intacto');
p={coins:10,diamonds:4999};srv.applyWalletFloor(p);t(p.diamonds===5000,'4999 -> 5000');
p={coins:10,diamonds:5000};t(srv.applyWalletFloor(p)===false&&p.diamonds===5000,'5000 idempotente');
p={coins:10,diamonds:9000};srv.applyWalletFloor(p);t(p.diamonds===9000,'9000 nao reduz');
p={coins:-3,diamonds:NaN};srv.applyWalletFloor(p);t(p.coins===0&&p.diamonds===5000,'invalido saneia');
p={diamonds:120};srv.applyWalletFloor(p);srv.applyWalletFloor(p);t(p.diamonds===5000,'reentrada nao acumula');
console.log(`piso5k ${ok}/${ok+fail}`);process.exit(fail?1:0);
