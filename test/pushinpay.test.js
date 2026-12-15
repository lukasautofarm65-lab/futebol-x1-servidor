'use strict';
/* Testes PushinPay com MOCK da API — nenhuma cobrança real, nenhum token real. */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const pushin = require('../pushinpay');
const { createServer, configFromEnv } = require('../server');

let passed = 0;
function ok(cond, name) { assert(cond, name); passed++; console.log('ok -', name); }

function mockFetch(calls, txStatus) {
  return async (url, opts) => {
    calls.push({ url, opts });
    if (url.endsWith('/api/pix/cashIn')) {
      const body = JSON.parse(opts.body);
      return { ok: true, status: 201, json: async () => ({
        id: 'tx-mock-' + body.value, status: 'created', value: body.value,
        qr_code: '000201MOCKCOPIAECOLA' + body.value,
        qr_code_base64: 'data:image/png;base64,iVBORw0KGgo=',
        webhook_url: body.webhook_url }) };
    }
    if (url.includes('/api/transactions/')) {
      return { ok: true, status: 200, json: async () => ({
        id: 'tx-mock-1500', status: txStatus.value, value: 1500 }) };
    }
    return { ok: false, status: 404, json: async () => [] };
  };
}

async function main() {
  const calls = [];
  const txStatus = { value: 'created' };
  const cfg = { apiBaseUrl: 'https://api.pushinpay.com.br',
    token: 'token-de-teste', webhookToken: 'segredo-webhook-teste',
    webhookUrl: 'https://exemplo.test/webhooks/pushinpay',
    storeFile: path.join(os.tmpdir(), 'pushin-test-' + Date.now() + '.json'),
    fetchImpl: mockFetch(calls, txStatus) };
  const client = pushin.createPushinClient(cfg);
  const store = pushin.emptyPushinStore();

  /* cobrança dia300 = 1500 centavos, headers oficiais */
  let r = await pushin.createPushinCharge(store,
    { playerId: 'lucas', packageId: 'dia300', callbackToken: 'cb_teste123456' },
    cfg, client);
  ok(r.status === 201 && r.body.priceCents === 1500 && r.body.diamonds === 300,
    'dia300 cria cobrança R$15/300 diamantes');
  ok(r.body.pixCopyPaste.includes('MOCK') && r.body.pixQrCodeBase64,
    'retorna copia-e-cola e QR base64');
  const sent = calls[0];
  ok(sent.url === 'https://api.pushinpay.com.br/api/pix/cashIn' &&
     sent.opts.headers.Authorization === 'Bearer token-de-teste' &&
     sent.opts.headers.Accept === 'application/json',
    'POST /api/pix/cashIn com Bearer + Accept JSON');
  const sentBody = JSON.parse(sent.opts.body);
  ok(sentBody.value === 1500 && sentBody.webhook_url === cfg.webhookUrl &&
     Number.isInteger(sentBody.value), 'value inteiro em centavos + webhook_url');

  /* idempotência de criação pelo callbackToken */
  r = await pushin.createPushinCharge(store,
    { playerId: 'lucas', packageId: 'dia300', callbackToken: 'cb_teste123456' },
    cfg, client);
  ok(r.status === 200 && r.body.duplicate === true && calls.length === 1,
    'repetir criação não gera segunda cobrança');

  /* dia150 = 750 centavos */
  r = await pushin.createPushinCharge(store,
    { playerId: 'duarte', packageId: 'dia150' }, cfg, client);
  ok(r.status === 201 && r.body.priceCents === 750 && r.body.diamonds === 150,
    'dia150 cria cobrança R$7,50/150 diamantes');

  const headers = { 'x-pushinpay-token': 'segredo-webhook-teste' };
  /* teste10 = 100 centavos, marcado teste, webhook credita 10 uma vez */
  r = await pushin.createPushinCharge(store,
    { playerId: 'teste1real', packageId: 'teste10' }, cfg, client);
  ok(r.status === 201 && r.body.priceCents === 100 && r.body.diamonds === 10,
    'teste10 cria cobrança R$1,00/10 diamantes');
  ok(JSON.parse(calls[calls.length - 1].opts.body).description.includes('TESTE'),
    'descrição da cobrança marca TESTE');
  let w = pushin.processPushinWebhook(store,
    { id: 'tx-mock-100', value: 100, status: 'paid' }, headers, cfg);
  ok(w.status === 200 && w.body.credited === true && w.body.balance === 10,
    'webhook teste10 credita 10 diamantes');
  w = pushin.processPushinWebhook(store,
    { id: 'tx-mock-100', value: 100, status: 'paid' }, headers, cfg);
  ok(w.body.duplicate === true && pushin.pushinBalanceFor(store, 'teste1real') === 10,
    'webhook teste10 reentregue não credita duas vezes');

  /* pacote inválido / sem token */
  r = await pushin.createPushinCharge(store,
    { playerId: 'x', packageId: 'dia999' }, cfg, client);
  ok(r.status === 422, 'pacote inválido recusado');
  r = await pushin.createPushinCharge(store,
    { playerId: 'x', packageId: 'dia300' },
    { ...cfg, token: '', webhookToken: '', webhookUrl: '' }, client);
  ok(r.status === 503 && r.body.missing.includes('PUSHINPAY_TOKEN'),
    'sem token retorna 503 com variáveis faltantes (sem gerar cobrança)');

  /* webhook: token errado, valor divergente, crédito único */
  w = pushin.processPushinWebhook(store,
    { id: 'tx-mock-1500', value: 1500, status: 'paid' },
    { 'x-pushinpay-token': 'errado' }, cfg);
  ok(w.status === 401 && pushin.pushinBalanceFor(store, 'lucas') === 0,
    'webhook com token errado não credita');
  w = pushin.processPushinWebhook(store,
    { id: 'tx-mock-1500', value: 100, status: 'paid' }, headers, cfg);
  ok(w.status === 422 && pushin.pushinBalanceFor(store, 'lucas') === 0,
    'webhook com valor divergente não credita');
  w = pushin.processPushinWebhook(store,
    { id: 'tx-mock-1500', value: 1500, status: 'paid',
      payer_name: 'NAO GRAVAR', payer_national_registration: '000' },
    headers, cfg);
  ok(w.status === 200 && w.body.credited === true && w.body.balance === 300,
    'webhook paid credita 300 diamantes');
  ok(!JSON.stringify(store).includes('NAO GRAVAR'),
    'dados do pagador não são gravados');
  w = pushin.processPushinWebhook(store,
    { id: 'tx-mock-1500', value: 1500, status: 'paid' }, headers, cfg);
  ok(w.status === 200 && w.body.duplicate === true &&
     pushin.pushinBalanceFor(store, 'lucas') === 300,
    'reentrega do webhook não credita duas vezes');
  w = pushin.processPushinWebhook(store,
    { id: 'tx-desconhecida', value: 1500, status: 'paid' }, headers, cfg);
  ok(w.status === 404, 'transação desconhecida retorna 404');

  /* status + refresh com trava de 1 minuto */
  const cb = store.intents.find(i => i.playerId === 'duarte').callbackToken;
  let st = await pushin.pushinStatus(store, cb, cfg, client, false);
  ok(st.status === 200 && st.body.status === 'pending' && st.body.balance === 0,
    'status local pendente sem consultar API');
  const before = calls.length;
  txStatus.value = 'paid';
  st = await pushin.pushinStatus(store,
    store.intents.find(i => i.playerId === 'lucas').callbackToken,
    cfg, client, true);
  ok(st.body.status === 'paid' && calls.length === before,
    'já pago não consulta API de novo');

  /* servidor HTTP de ponta a ponta com mock */
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pushin-http-'));
  const httpCalls = [];
  const envCfg = configFromEnv({
    RECARGA_STORE_FILE: path.join(dir, 'recarga-store.json'),
    PUSHINPAY_TOKEN: 'token-de-teste',
    PUSHINPAY_WEBHOOK_TOKEN: 'segredo-webhook-teste',
    PUSHINPAY_WEBHOOK_URL: 'https://exemplo.test/webhooks/pushinpay' });
  envCfg.fetchImpl = mockFetch(httpCalls, { value: 'created' });
  envCfg.logger = () => {};
  const server = createServer(envCfg);
  await new Promise(res => server.listen(0, '127.0.0.1', res));
  const base = 'http://127.0.0.1:' + server.address().port;
  try {
    let res = await fetch(base + '/health');
    let data = await res.json();
    ok(data.pushinpay.configured === true &&
       data.pushinpay.packages.length === 3 &&
       !JSON.stringify(data).includes('token-de-teste'),
      'health mostra PushinPay configurado sem vazar segredo');
    res = await fetch(base + '/pushinpay/charges', { method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ playerId: 'lucas', packageId: 'dia300',
        callbackToken: 'cb_http1234567' }) });
    data = await res.json();
    ok(res.status === 201 && data.pixCopyPaste, 'HTTP POST /pushinpay/charges');
    res = await fetch(base + '/webhooks/pushinpay', { method: 'POST',
      headers: { 'Content-Type': 'application/json',
        'x-pushinpay-token': 'segredo-webhook-teste' },
      body: JSON.stringify({ id: 'tx-mock-1500', value: 1500, status: 'paid' }) });
    data = await res.json();
    ok(res.status === 200 && data.credited === true && data.balance === 300,
      'HTTP webhook credita');
    res = await fetch(base + '/pushinpay/status/cb_http1234567');
    data = await res.json();
    ok(data.status === 'paid' && data.balance === 300, 'HTTP status pago com saldo');
  } finally {
    await new Promise(res => server.close(res));
  }

  console.log('\nPushinPay mock: ' + passed + '/' + passed + ' testes OK');
}
main().catch(err => { console.error(err); process.exit(1); });
