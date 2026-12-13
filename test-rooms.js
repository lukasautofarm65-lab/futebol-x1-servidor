// Teste das salas publicas/privadas (v1.67) — dois clientes reais
// Uso: node test-rooms.js [porta]  (sobe o server.js local se preciso)
'use strict';
const { spawn } = require('child_process');
const http = require('http');

const PORT = Number(process.argv[2] || 18099);
const BASE = 'http://127.0.0.1:' + PORT;
let passed = 0, failed = 0;
function check(name, cond, extra) {
  if (cond) { passed++; console.log('  OK  ' + name + (extra ? ' — ' + extra : '')); }
  else { failed++; console.log('  FALHA ' + name + (extra ? ' — ' + extra : '')); }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

// cliente WebSocket minimo (mesmo estilo dos testes anteriores)
const crypto = require('crypto');
const net = require('net');
class Client {
  constructor(name) { this.name = name; this.msgs = []; this.waiters = []; }
  connect() {
    return new Promise((resolve, reject) => {
      const key = crypto.randomBytes(16).toString('base64');
      const sock = net.connect(PORT, '127.0.0.1', () => {
        sock.write('GET / HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\n' +
          'Connection: Upgrade\r\nSec-WebSocket-Key: ' + key +
          '\r\nSec-WebSocket-Version: 13\r\n\r\n');
      });
      this.sock = sock;
      let buf = Buffer.alloc(0), upgraded = false;
      sock.on('data', chunk => {
        buf = Buffer.concat([buf, chunk]);
        if (!upgraded) {
          const idx = buf.indexOf('\r\n\r\n');
          if (idx < 0) return;
          upgraded = true; buf = buf.subarray(idx + 4); resolve();
        }
        for (;;) {
          if (buf.length < 2) return;
          let len = buf[1] & 0x7f, off = 2;
          if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
          else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); off = 10; }
          if (buf.length < off + len) return;
          const payload = buf.subarray(off, off + len).toString('utf8');
          buf = buf.subarray(off + len);
          let m; try { m = JSON.parse(payload); } catch (e) { continue; }
          this.msgs.push(m);
          this.waiters = this.waiters.filter(w => !w(m));
        }
      });
      sock.on('error', reject);
    });
  }
  send(obj) {
    const payload = Buffer.from(JSON.stringify(obj));
    const mask = crypto.randomBytes(4);
    let head;
    if (payload.length < 126) { head = Buffer.alloc(2); head[1] = 0x80 | payload.length; }
    else { head = Buffer.alloc(4); head[1] = 0x80 | 126; head.writeUInt16BE(payload.length, 2); }
    head[0] = 0x81;
    const masked = Buffer.from(payload);
    for (let i = 0; i < masked.length; i++) masked[i] ^= mask[i & 3];
    this.sock.write(Buffer.concat([head, mask, masked]));
  }
  waitFor(pred, timeout = 4000) {
    const found = this.msgs.find(pred);
    if (found) return Promise.resolve(found);
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(this.name + ': timeout esperando mensagem')), timeout);
      this.waiters.push(m => { if (pred(m)) { clearTimeout(t); resolve(m); return true; } return false; });
    });
  }
  clear() { this.msgs = []; }
  close() { try { this.sock.destroy(); } catch (e) {} }
}

async function main() {
  // sobe o servidor local novo
  const srv = spawn('node', ['server.js'], {
    cwd: __dirname,
    env: { ...process.env, PORT: String(PORT), RECONNECT_GRACE_MS: '1500', ROOM_TTL_MS: '60000' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  srv.stdout.on('data', d => process.stdout.write('[srv] ' + d));
  srv.stderr.on('data', d => process.stderr.write('[srv!] ' + d));
  await sleep(600);

  const health = await new Promise(res => http.get(BASE + '/health', r => {
    let b = ''; r.on('data', c => b += c); r.on('end', () => res(JSON.parse(b)));
  }));
  check('health ok', health.ok === true, JSON.stringify(health));

  const A = new Client('Lucas'), B = new Client('Amigo'), C = new Client('Terceiro');
  await A.connect(); await B.connect(); await C.connect();
  A.send({ t: 'hello', name: 'Lucas' });
  B.send({ t: 'hello', name: 'Amigo' });
  C.send({ t: 'hello', name: 'Terceiro' });
  await sleep(200);

  console.log('TESTE 1-2: A cria sala publica, B ve na lista');
  A.clear(); B.clear();
  A.send({ t: 'create_room', visibility: 'public', name: 'Lucas' });
  const roomA = await A.waitFor(m => m.t === 'room');
  check('sala publica criada', roomA.room.visibility === 'public');
  check('codigo de 6 caracteres', /^[A-Z2-9]{6}$/.test(roomA.room.code), roomA.room.code);
  check('A e anfitriao lado 0', roomA.room.you.host === true && roomA.room.you.side === 0);
  const listB = await B.waitFor(m => m.t === 'rooms' && m.rooms.length === 1);
  const pub = listB.rooms[0];
  check('B ve a sala na lista', pub.name === 'Sala de Lucas' && pub.host === 'Lucas');
  check('lista mostra 1/2 AGUARDANDO', pub.players === 1 && pub.status === 'waiting');

  console.log('TESTE 3: B entra direto pela lista');
  B.clear();
  B.send({ t: 'join_room', roomId: pub.id, name: 'Amigo' });
  const roomB = await B.waitFor(m => m.t === 'room');
  check('B entrou lado 1', roomB.room.you.side === 1 && roomB.room.you.host === false);
  check('sala cheia 2/2 no lobby', roomB.room.players[0].name === 'Lucas' && roomB.room.players[1].name === 'Amigo');
  const listC = await C.waitFor(m => m.t === 'rooms' && m.rooms[0] && m.rooms[0].status === 'full');
  check('lista atualiza p/ CHEIA em tempo real', listC.rooms[0].players === 2);

  console.log('TESTE 8a: terceiro nao entra em sala cheia');
  C.clear();
  C.send({ t: 'join_room', roomId: pub.id, name: 'Terceiro' });
  const errFull = await C.waitFor(m => m.t === 'room_error');
  check('erro de sala cheia', errFull.code === 'full', errFull.message);

  console.log('TESTE 4-5: anfitriao inicia, sincronizacao');
  C.clear();
  B.send({ t: 'start_match' }); // convidado nao pode
  const errHost = await B.waitFor(m => m.t === 'room_error');
  check('convidado nao inicia', errHost.code === 'not_host');
  A.clear(); B.clear();
  A.send({ t: 'start_match' });
  const mA = await A.waitFor(m => m.t === 'matched');
  const mB = await B.waitFor(m => m.t === 'matched');
  check('matched lados 0/1', mA.side === 0 && mB.side === 1);
  check('oponentes certos', mA.opponent === 'Amigo' && mB.opponent === 'Lucas');
  const listPlaying = await C.waitFor(m => m.t === 'rooms' && m.rooms[0] && m.rooms[0].status === 'playing');
  check('lista mostra EM PARTIDA', !!listPlaying);

  // joga 2,5s: A corre p/ a bola e chuta; B corre p/ cima
  let seqA = 0, seqB = 0, statesA = 0, statesB = 0, lastA = null, lastB = null, maxAx = 0;
  const iv = setInterval(() => {
    A.send({ t: 'input', seq: ++seqA, x: 1, y: 0, kick: seqA > 55, pass: false });
    B.send({ t: 'input', seq: ++seqB, x: 0, y: -1, kick: false, pass: false });
  }, 16);
  const t0 = Date.now();
  while (Date.now() - t0 < 2500) {
    await sleep(100);
    for (const m of A.msgs) if (m.t === 'state') { statesA++; lastA = m; maxAx = Math.max(maxAx, m.players[0].x); }
    for (const m of B.msgs) if (m.t === 'state') { statesB++; lastB = m; }
    A.msgs = A.msgs.filter(m => m.t !== 'state');
    B.msgs = B.msgs.filter(m => m.t !== 'state');
  }
  clearInterval(iv);
  check('estados fluindo ~60Hz', statesA > 120 && statesB > 120, statesA + '/' + statesB + ' em 2,5s');
  check('mesmo estado p/ os dois (bola)', Math.abs(lastA.ball.x - lastB.ball.x) < 1 && Math.abs(lastA.ball.y - lastB.ball.y) < 1,
    'bola A=' + lastA.ball.x + ',' + lastA.ball.y + ' B=' + lastB.ball.x + ',' + lastB.ball.y);
  // v2.02: se a saida sorteada for do B, a barreira segura o A
  // no circulo central (x~446) por 5s — movimento ate a
  // barreira ja prova o input sincronizado
  check('jogador A moveu (input sincronizado)', maxAx > 424 + 15, 'maxX=' + maxAx + ' x=' + lastA.players[0].x);
  check('ack presente', lastA.players[0].ack > 0 && lastB.players[1].ack > 0);
  check('placar sincronizado', JSON.stringify(lastA.score) === JSON.stringify(lastB.score));

  console.log('TESTE 8b: nao entra em partida iniciada');
  C.clear();
  C.send({ t: 'join_code', code: roomA.room.code, name: 'Terceiro' });
  const errPlaying = await C.waitFor(m => m.t === 'room_error');
  check('erro em partida', errPlaying.code === 'playing', errPlaying.message);

  console.log('TESTE 8c: B sai no meio, A e avisado e volta p/ sala');
  A.clear();
  B.send({ t: 'leave_room' });
  const left = await A.waitFor(m => m.t === 'opponent_left');
  check('A avisado da saida', !!left);
  const roomAfter = await A.waitFor(m => m.t === 'room' && m.room.status === 'waiting');
  check('sala volta AGUARDANDO 1/2', roomAfter.room.players[0].name === 'Lucas' && !roomAfter.room.players[1]);

  console.log('TESTE 6-7: sala privada com codigo');
  A.send({ t: 'close_room' });
  await sleep(250);
  const listEmpty = await C.waitFor(m => m.t === 'rooms' && m.rooms.length === 0);
  check('encerrar remove da lista', !!listEmpty);
  A.clear(); B.clear(); C.clear();
  A.send({ t: 'create_room', visibility: 'private', name: 'Lucas' });
  const priv = await A.waitFor(m => m.t === 'room');
  check('privada criada com codigo', priv.room.visibility === 'private' && priv.room.code.length === 6, priv.room.code);
  await sleep(300);
  const privInList = C.msgs.some(m => m.t === 'rooms' && m.rooms.some(r => r.id === priv.room.id));
  check('privada fora da lista publica', !privInList);
  B.send({ t: 'join_code', code: 'XXXXXX', name: 'Amigo' });
  const errCode = await B.waitFor(m => m.t === 'room_error');
  check('codigo errado = erro claro', errCode.code === 'not_found', errCode.message);
  B.clear();
  B.send({ t: 'join_code', code: priv.room.code.toLowerCase(), name: 'Amigo' });
  const privB = await B.waitFor(m => m.t === 'room');
  check('B entra pelo codigo (minusculo aceito)', privB.room.id === priv.room.id && privB.room.you.side === 1);

  console.log('TESTE 8d: queda + reconexao pelo codigo; depois abandono');
  A.clear(); B.clear();
  A.send({ t: 'start_match' });
  await A.waitFor(m => m.t === 'matched');
  await B.waitFor(m => m.t === 'matched');
  B.close(); // cai a conexao no meio da partida
  await sleep(400);
  const B2 = new Client('Amigo');
  await B2.connect();
  B2.send({ t: 'hello', name: 'Amigo' });
  B2.send({ t: 'join_code', code: priv.room.code, name: 'Amigo' });
  const resumed = await B2.waitFor(m => m.t === 'matched');
  check('reconectou e retomou a partida', resumed.resumed === true && resumed.side === 1);
  B2.close(); // cai de vez; grace de 1,5s no teste
  const left2 = await A.waitFor(m => m.t === 'opponent_left', 6000);
  check('A avisado apos grace expirar', !!left2);
  A.send({ t: 'leave_room' });
  await sleep(300);
  const health2 = await new Promise(res => http.get(BASE + '/health', r => {
    let b = ''; r.on('data', c => b += c); r.on('end', () => res(JSON.parse(b)));
  }));
  check('salas abandonadas removidas', health2.rooms === 0, JSON.stringify(health2));

  console.log('TESTE extra: cliente antigo (queue) recebe erro claro');
  C.clear();
  C.send({ t: 'queue', name: 'Terceiro' });
  const errOld = await C.waitFor(m => m.t === 'room_error');
  check('queue antiga recusada com aviso', errOld.code === 'outdated', errOld.message);

  A.close(); C.close();
  srv.kill('SIGTERM');
  console.log('\nRESULTADO: ' + passed + ' OK, ' + failed + ' falhas');
  process.exit(failed ? 1 : 0);
}
main().catch(e => { console.error('ERRO NO TESTE:', e.message); process.exit(1); });
