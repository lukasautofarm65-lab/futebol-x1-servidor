// Teste do chat v2.29 — global do lobby + chat da sala/partida.
// Uso: node test-chat-v229.js [porta]  (sobe o server.js local)
// Cobre: isolamento partida A x B x lobby, global fora da partida,
// nao-participante recusado, spam/flood/duplicada, limite de
// caracteres, filtro de palavroes, anti-spoof de nickname,
// historico na entrada/reconexao, presenca, eventos de sistema
// (join/leave/disconnect/reconnect/match_start) e teto do historico.
'use strict';
const { spawn } = require('child_process');
const crypto = require('crypto');
const net = require('net');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PORT = Number(process.argv[2] || 18129);
let passed = 0, failed = 0;
function check(name, cond, extra) {
  if (cond) { passed++; console.log('  OK  ' + name + (extra ? ' — ' + extra : '')); }
  else { failed++; console.log('  FALHA ' + name + (extra ? ' — ' + extra : '')); }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

class Client {
  constructor(name, port) { this.name = name; this.port = port || PORT; this.msgs = []; this.waiters = []; }
  connect() {
    return new Promise((resolve, reject) => {
      const key = crypto.randomBytes(16).toString('base64');
      const sock = net.connect(this.port, '127.0.0.1', () => {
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
          if (m.t === 'state') continue; // 60Hz: nao guardar
          this.msgs.push(m);
          this.waiters = this.waiters.filter(w => !w(m));
        }
      });
      sock.on('error', () => {});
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
      const t = setTimeout(() => reject(new Error(this.name + ': timeout')), timeout);
      this.waiters.push(m => { if (pred(m)) { clearTimeout(t); resolve(m); return true; } return false; });
    });
  }
  mark() { return this.msgs.length; }
  since(mark, pred) { return this.msgs.slice(mark).filter(pred); }
  close() { try { this.sock.destroy(); } catch (e) {} }
}
const isChat = txt => m => (m.t === 'chat_global' || m.t === 'chat_match') && m.text === txt;

async function main() {
  const dataFile = path.join(os.tmpdir(), 'x1-chat-test-' + process.pid + '.json');
  const srv = spawn('node', ['server.js'], {
    cwd: __dirname,
    env: { ...process.env, PORT: String(PORT), RANKED_DATA_FILE: dataFile,
      RECONNECT_GRACE_MS: '6000', ROOM_TTL_MS: '60000', CHAT_PRESENCE_MS: '300' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  srv.stderr.on('data', d => process.stderr.write('[srv!] ' + d));
  await sleep(700);
  const clients = [];
  const mk = async name => { const c = new Client(name); await c.connect(); clients.push(c); return c; };
  try {
    console.log('== 1. Global: historico no hello, eco autoritativo, presenca ==');
    const Ana = await mk('Ana'), Beto = await mk('Beto');
    Ana.send({ t: 'hello', name: 'Ana' }); Beto.send({ t: 'hello', name: 'Beto' });
    const hist0 = await Ana.waitFor(m => m.t === 'chat_global_history');
    check('hello recebe historico global', Array.isArray(hist0.messages) && hist0.maxLen === 200);
    check('historico traz presenca online', hist0.online >= 2, 'online=' + hist0.online);
    Ana.send({ t: 'chat_global', text: 'oi lobby' });
    const g1 = await Beto.waitFor(isChat('oi lobby'));
    check('global chega a outro do lobby com nickname/id/online',
      g1.t === 'chat_global' && g1.name === 'Ana' && g1.id >= 1 && g1.online >= 2);
    await Ana.waitFor(isChat('oi lobby'));
    check('autor recebe eco autoritativo', true);
    const Eva = await mk('Eva');
    Eva.send({ t: 'hello', name: 'Eva' });
    const histEva = await Eva.waitFor(m => m.t === 'chat_global_history');
    check('quem entra depois recebe historico recente',
      histEva.messages.some(m => m.text === 'oi lobby' && m.name === 'Ana'));
    const pres = await Eva.waitFor(m => m.t === 'chat_global_presence', 3000).catch(() => null);
    check('presenca do lobby e transmitida', !!pres && pres.online >= 3,
      pres && ('online=' + pres.online + ' total=' + pres.total));

    console.log('== 2. Sem hello / nao-participante recusado ==');
    const SemHello = await mk('SemHello');
    SemHello.send({ t: 'chat_global', text: 'posso?' });
    const e1 = await SemHello.waitFor(m => m.t === 'chat_error');
    check('global sem hello recusado', e1.code === 'need_hello' && e1.channel === 'global');
    Eva.send({ t: 'chat_match', text: 'quero entrar na partida dos outros' });
    const e2 = await Eva.waitFor(m => m.t === 'chat_error' && m.channel === 'match');
    check('chat_match de quem esta no lobby recusado', e2.code === 'not_in_match');
    Eva.send({ t: 'chat_match_sync' });
    await sleep(250);
    check('chat_match_sync de nao-participante recusado',
      Eva.since(0, m => m.t === 'chat_error' && m.code === 'not_in_match').length >= 2);
    SemHello.close();

    console.log('== 3. Duas partidas + lobby: isolamento total ==');
    const Caio = await mk('Caio'), Duda = await mk('Duda');
    Caio.send({ t: 'hello', name: 'Caio' }); Duda.send({ t: 'hello', name: 'Duda' });
    Ana.send({ t: 'create_room', visibility: 'public', name: 'Ana' });
    const roomA = (await Ana.waitFor(m => m.t === 'room')).room;
    Beto.send({ t: 'join_room', roomId: roomA.id, name: 'Beto' });
    await Beto.waitFor(m => m.t === 'room' && m.room.players[1]);
    const histBeto = await Beto.waitFor(m => m.t === 'chat_match_history');
    check('quem entra na sala recebe historico dela (eventos join)',
      histBeto.roomId === roomA.id &&
      histBeto.messages.some(m => m.system && m.event === 'join' && m.name === 'Ana') &&
      histBeto.messages.some(m => m.system && m.event === 'join' && m.name === 'Beto'));
    const joinEv = await Ana.waitFor(m => m.t === 'chat_match' && m.system && m.event === 'join' && m.name === 'Beto');
    check('quem ja estava ve evento de entrada ao vivo', !!joinEv);
    Ana.send({ t: 'start_match' });
    await Ana.waitFor(m => m.t === 'matched'); await Beto.waitFor(m => m.t === 'matched');
    const startEv = await Beto.waitFor(m => m.t === 'chat_match' && m.system && m.event === 'match_start');
    check('inicio da partida registrado no chat da sala', !!startEv);

    Caio.send({ t: 'create_room', visibility: 'public', name: 'Caio' });
    const roomB = (await Caio.waitFor(m => m.t === 'room')).room;
    Duda.send({ t: 'join_room', roomId: roomB.id, name: 'Duda' });
    await Duda.waitFor(m => m.t === 'room' && m.room.players[1]);
    Caio.send({ t: 'start_match' });
    await Caio.waitFor(m => m.t === 'matched'); await Duda.waitFor(m => m.t === 'matched');

    const marks = new Map([Ana, Beto, Caio, Duda, Eva].map(c => [c, c.mark()]));
    Ana.send({ t: 'chat_match', text: 'segredo da partida A' });
    const ma = await Beto.waitFor(isChat('segredo da partida A'));
    check('chat da partida A chega ao adversario (side/nome/roomId)',
      ma.t === 'chat_match' && ma.name === 'Ana' && ma.side === 0 && ma.roomId === roomA.id);
    Caio.send({ t: 'chat_match', text: 'segredo da partida B' });
    await Duda.waitFor(isChat('segredo da partida B'));
    Eva.send({ t: 'chat_global', text: 'oi do lobby' });
    await Eva.waitFor(isChat('oi do lobby'));
    await sleep(450);
    check('partida A nao vaza p/ partida B nem lobby',
      !Caio.since(marks.get(Caio), isChat('segredo da partida A')).length &&
      !Duda.since(marks.get(Duda), isChat('segredo da partida A')).length &&
      !Eva.since(marks.get(Eva), isChat('segredo da partida A')).length);
    check('partida B nao vaza p/ partida A nem lobby',
      !Ana.since(marks.get(Ana), isChat('segredo da partida B')).length &&
      !Beto.since(marks.get(Beto), isChat('segredo da partida B')).length &&
      !Eva.since(marks.get(Eva), isChat('segredo da partida B')).length);
    check('global NAO entra em nenhuma partida',
      [Ana, Beto, Caio, Duda].every(c => !c.since(marks.get(c), isChat('oi do lobby')).length));

    const markEva = Eva.mark();
    Ana.send({ t: 'chat_global', text: 'tentando falar no lobby de dentro da partida' });
    const e3 = await Ana.waitFor(m => m.t === 'chat_error' && m.code === 'not_in_lobby');
    check('quem esta em partida nao posta no global', !!e3);
    Ana.send({ t: 'chat_global_sync' });
    await sleep(300);
    check('quem esta em partida nao sincroniza o global',
      Ana.since(0, m => m.t === 'chat_error' && m.code === 'not_in_lobby').length >= 2 &&
      !Eva.since(markEva, m => m.t === 'chat_global').length);

    console.log('== 4. Historico da partida via sync (so da propria sala) ==');
    Ana.send({ t: 'chat_match_sync' });
    await sleep(250);
    const histA = Ana.msgs.filter(m => m.t === 'chat_match_history').pop();
    check('sync da sala A: tem a msg A, join e match_start; nao tem a msg B',
      histA.roomId === roomA.id &&
      histA.messages.some(m => m.text === 'segredo da partida A') &&
      histA.messages.some(m => m.system && m.event === 'match_start') &&
      !histA.messages.some(m => m.text === 'segredo da partida B'));
    Caio.send({ t: 'chat_match_sync' });
    await sleep(250);
    const histB = Caio.msgs.filter(m => m.t === 'chat_match_history').pop();
    check('sync da sala B: tem a msg B; nao tem a msg A',
      histB.roomId === roomB.id &&
      histB.messages.some(m => m.text === 'segredo da partida B') &&
      !histB.messages.some(m => m.text === 'segredo da partida A'));

    console.log('== 5. Validacao: limite, vazio, tipo, palavroes, spoof, controle ==');
    const Fabio = await mk('Fabio');
    Fabio.send({ t: 'hello', name: 'Fabio' });
    await Fabio.waitFor(m => m.t === 'chat_global_history');
    const markFabio = Fabio.mark();
    Eva.send({ t: 'chat_global', text: 'x'.repeat(201) });
    const e4 = await Eva.waitFor(m => m.t === 'chat_error' && m.code === 'too_long');
    check('201 caracteres recusado (limite 200)', !!e4);
    Eva.send({ t: 'chat_global', text: '   ' });
    Eva.send({ t: 'chat_global', text: 12345 });
    await sleep(300);
    check('vazio e nao-string recusados',
      Eva.since(0, m => m.t === 'chat_error' && m.code === 'empty').length >= 1 &&
      Eva.since(0, m => m.t === 'chat_error' && m.code === 'invalid').length >= 1);
    check('mensagens invalidas nao foram transmitidas',
      !Fabio.since(markFabio, m => m.t === 'chat_global').length);
    Eva.send({ t: 'chat_global', text: 'que merda de jogo' });
    const masked = await Fabio.waitFor(m => m.t === 'chat_global' && m.name === 'Eva');
    check('palavrao mascarado pelo filtro existente',
      masked.text.includes('***') && !masked.text.includes('merda'), masked.text);
    Eva.send({ t: 'chat_global', text: 'sou outra pessoa', name: 'Ana' });
    const spoof = await Fabio.waitFor(isChat('sou outra pessoa'));
    check('nickname e do servidor (msg.name ignorado, anti-spoof)', spoof.name === 'Eva');
    Eva.send({ t: 'chat_global', text: 'oi\n\n\tmundo\u0007' });
    const ctrl = await Fabio.waitFor(m => m.t === 'chat_global' && m.text.startsWith('oi'));
    check('controle/quebras removidos e espacos colapsados', ctrl.text === 'oi mundo', JSON.stringify(ctrl.text));

    console.log('== 6. Anti-spam: rajada, duplicada e recuperacao ==');
    const markFabio2 = Fabio.mark();
    for (let i = 0; i < 10; i++) Fabio.send({ t: 'chat_global', text: 'spam numero ' + i });
    await sleep(600);
    const accepted = Fabio.since(markFabio2, m => m.t === 'chat_global' && m.text.startsWith('spam numero'));
    const rateErrs = Fabio.since(markFabio2, m => m.t === 'chat_error' && m.code === 'rate_limited');
    check('rajada de 10: so a cota (5) passa', accepted.length === 5, 'aceitas=' + accepted.length);
    check('excesso recusado com rate_limited + retryAfterMs',
      rateErrs.length >= 4 && rateErrs[0].retryAfterMs > 0, 'erros=' + rateErrs.length);
    const Gabi = await mk('Gabi');
    Gabi.send({ t: 'hello', name: 'Gabi' });
    await Gabi.waitFor(m => m.t === 'chat_global_history');
    for (let i = 0; i < 5; i++) Gabi.send({ t: 'chat_global', text: 'gg' });
    await sleep(500);
    check('duplicada: 3 iguais passam, 4a+ e flood',
      Gabi.since(0, isChat('gg')).length === 3 &&
      Gabi.since(0, m => m.t === 'chat_error' && m.code === 'duplicate').length >= 1);
    await sleep(1400); // refill de 1 token (1,2s)
    Fabio.send({ t: 'chat_global', text: 'voltei do castigo' });
    await Fabio.waitFor(isChat('voltei do castigo'));
    check('apos o refill volta a poder falar', true);

    console.log('== 7. Reconexao na partida recebe historico ==');
    const markAna = Ana.mark(), markCaio = Caio.mark(), markEva2 = Eva.mark();
    Beto.close();
    const disc = await Ana.waitFor(m => m.t === 'chat_match' && m.system && m.event === 'disconnect' && m.name === 'Beto');
    check('adversario ve evento de desconexao', !!disc);
    await sleep(200);
    const Beto2 = await mk('Beto');
    Beto2.send({ t: 'hello', name: 'Beto' });
    await Beto2.waitFor(m => m.t === 'chat_global_history');
    Beto2.send({ t: 'join_code', code: roomA.code, name: 'Beto' });
    const resumed = await Beto2.waitFor(m => m.t === 'matched');
    check('reconectou na partida (resumed)', resumed.resumed === true);
    const histRec = await Beto2.waitFor(m => m.t === 'chat_match_history');
    check('reconexao recebe historico da partida (msg antiga + queda)',
      histRec.messages.some(m => m.text === 'segredo da partida A') &&
      histRec.messages.some(m => m.system && m.event === 'disconnect'));
    const recEv = await Ana.waitFor(m => m.t === 'chat_match' && m.system && m.event === 'reconnect' && m.name === 'Beto');
    check('adversario ve evento de reconexao', !!recEv);
    Beto2.send({ t: 'chat_match', text: 'voltei pra partida' });
    await Ana.waitFor(isChat('voltei pra partida'));
    await sleep(350);
    check('msg pos-reconexao nao vaza p/ outra sala/lobby',
      !Caio.since(markCaio, isChat('voltei pra partida')).length &&
      !Eva.since(markEva2, isChat('voltei pra partida')).length);

    console.log('== 8. Saida da sala: evento + volta ao global ==');
    Duda.send({ t: 'leave_room' });
    const leaveEv = await Caio.waitFor(m => m.t === 'chat_match' && m.system && m.event === 'leave' && m.name === 'Duda');
    check('quem fica ve evento de saida', !!leaveEv);
    await sleep(200);
    const markCaio2 = Caio.mark();
    Duda.send({ t: 'chat_global', text: 'sai da partida, oi lobby' });
    await Eva.waitFor(isChat('sai da partida, oi lobby'));
    check('quem saiu volta a falar no global', true);
    await sleep(350);
    check('global de quem saiu nao entra na sala antiga',
      !Caio.since(markCaio2, isChat('sai da partida, oi lobby')).length);
    Duda.send({ t: 'chat_match', text: 'ainda estou ai?' });
    const e5 = await Duda.waitFor(m => m.t === 'chat_error' && m.code === 'not_in_match');
    check('quem saiu nao posta mais no chat da partida', !!e5);

    console.log('== 9. Compatibilidade: t desconhecido nao quebra a conexao ==');
    Eva.send({ t: 'chat_inexistente', text: '?' });
    Eva.send({ t: 'ping', ts: 42 });
    const pong = await Eva.waitFor(m => m.t === 'pong' && m.ts === 42);
    check('mensagem desconhecida ignorada, ping/pong intacto', !!pong);
  } finally {
    for (const c of clients) c.close();
    srv.kill();
    try { fs.unlinkSync(dataFile); } catch (e) {}
  }

  console.log('== 10. Teto do historico global (50) ==');
  const data2 = path.join(os.tmpdir(), 'x1-chat-test2-' + process.pid + '.json');
  const srv2 = spawn('node', ['server.js'], {
    cwd: __dirname,
    env: { ...process.env, PORT: String(PORT + 1), RANKED_DATA_FILE: data2,
      CHAT_REFILL_MS: '5', CHAT_PRESENCE_MS: '60000' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  srv2.stderr.on('data', d => process.stderr.write('[srv2!] ' + d));
  await sleep(700);
  const Solo = new Client('Solo', PORT + 1);
  try {
    await Solo.connect();
    Solo.send({ t: 'hello', name: 'Solo' });
    await Solo.waitFor(m => m.t === 'chat_global_history');
    for (let i = 0; i < 60; i++) { Solo.send({ t: 'chat_global', text: 'msg ' + i }); await sleep(9); }
    await sleep(400);
    Solo.send({ t: 'chat_global_sync' });
    await sleep(300);
    const hist = Solo.msgs.filter(m => m.t === 'chat_global_history').pop();
    check('historico global limitado a 50, ids monotonicos',
      hist.messages.length === 50 &&
      hist.messages[49].id - hist.messages[0].id === 49 &&
      hist.messages[49].text === 'msg 59',
      'len=' + hist.messages.length + ' primeiro=' + (hist.messages[0] || {}).text);
  } finally {
    Solo.close(); srv2.kill();
    try { fs.unlinkSync(data2); } catch (e) {}
  }

  console.log('\nCHAT v2.29: ' + passed + ' OK, ' + failed + ' FALHAS');
  process.exit(failed ? 1 : 0);
}
main().catch(e => { console.error('ERRO', e); process.exit(1); });
