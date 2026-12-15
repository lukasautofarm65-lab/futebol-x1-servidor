'use strict';
/* PushinPay — recarga de diamantes cosméticos X1 ARENA TESTE.
   Documentação oficial: https://pushinpay.com.br/llms.txt (v1.1, 2026-08-04)
   e https://app.theneo.io/pushinpay/pix
   - Auth: Authorization: Bearer <token do painel> + Accept/Content-Type JSON.
   - Criar cobrança: POST /api/pix/cashIn {value (centavos, mín. 50),
     description, webhook_url} -> {id, status:'created', qr_code (copia-e-cola),
     qr_code_base64, ...}
   - Consultar: GET /api/transactions/{id} (máx. 1 consulta/minuto; polling
     agressivo pode bloquear a conta — o caminho correto é o webhook).
   - Webhook: POST {id, value, status:'created'|'paid'|'canceled',
     end_to_end_id, payer_name, payer_national_registration}; reenvia até 3x
     em falha; header customizado configurado no painel chega como
     x-pushinpay-token e autentica a notificação.
   Segredos só por variável de ambiente no servidor; nunca no cliente/chat. */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

/* Pacotes PushinPay: TESTE 10/R$1,00, 150/R$7,50 e 300/R$15,00.
   Preços definidos para a PushinPay;
   a taxa fixa por venda pesa mais no pacote menor. */
const PUSHIN_PACKAGES = Object.freeze({
  teste10: Object.freeze({ id: 'teste10', diamonds: 10, priceCents: 100,
    test: true, name: 'TESTE 10 Diamantes' }),
  dia150: Object.freeze({ id: 'dia150', diamonds: 150, priceCents: 750 }),
  dia300: Object.freeze({ id: 'dia300', diamonds: 300, priceCents: 1500 })
});

function pushinConfigFromEnv(env = process.env) {
  const storeDir = path.dirname(env.RECARGA_STORE_FILE ||
    path.join(__dirname, 'recarga-store.json'));
  return {
    apiBaseUrl: (env.PUSHINPAY_API_BASE_URL || 'https://api.pushinpay.com.br')
      .replace(/\/+$/, ''),
    token: env.PUSHINPAY_TOKEN || '',
    webhookToken: env.PUSHINPAY_WEBHOOK_TOKEN || '',
    webhookUrl: env.PUSHINPAY_WEBHOOK_URL || '',
    storeFile: env.PUSHINPAY_STORE_FILE ||
      path.join(storeDir, 'pushinpay-store.json'),
    fetchImpl: null
  };
}
function missingPushinConfig(cfg) {
  const missing = [];
  if (!cfg.token) missing.push('PUSHINPAY_TOKEN');
  if (!cfg.webhookToken) missing.push('PUSHINPAY_WEBHOOK_TOKEN');
  if (!cfg.webhookUrl) missing.push('PUSHINPAY_WEBHOOK_URL');
  return missing;
}
function emptyPushinStore() { return { intents: [], ledger: [] }; }
function loadPushinStore(file) {
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); }
  catch (err) {
    if (err && err.code === 'ENOENT') return emptyPushinStore();
    throw new Error('store_indisponivel');
  }
  let parsed;
  try { parsed = JSON.parse(raw); } catch (_) { throw new Error('store_corrompido'); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) ||
      !Array.isArray(parsed.intents) || !Array.isArray(parsed.ledger)) {
    throw new Error('store_corrompido');
  }
  return parsed;
}
function savePushinStore(file, store) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.' + process.pid + '.' +
    crypto.randomBytes(6).toString('hex') + '.tmp';
  const fd = fs.openSync(tmp, 'w', 0o600);
  try {
    fs.writeFileSync(fd, JSON.stringify(store, null, 2));
    fs.fsyncSync(fd);
  } finally { fs.closeSync(fd); }
  fs.renameSync(tmp, file);
}
function timingSafeEqual(a, b) {
  const x = Buffer.from(String(a || '')), y = Buffer.from(String(b || ''));
  return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y);
}
function appendLedger(store, entry) {
  if (store.ledger.some(e => e.key === entry.key)) return false;
  store.ledger.push(Object.freeze({ at: new Date().toISOString(), ...entry }));
  return true;
}
function pushinBalanceFor(store, playerId) {
  return store.ledger
    .filter(e => String(e.playerId) === String(playerId))
    .reduce((sum, e) => sum + (e.diamonds || 0), 0);
}

function createPushinClient(cfg) {
  const doFetch = cfg.fetchImpl || globalThis.fetch;
  async function request(method, pathname, body) {
    const res = await doFetch(cfg.apiBaseUrl + pathname, {
      method,
      headers: {
        Authorization: 'Bearer ' + cfg.token,
        Accept: 'application/json',
        'Content-Type': 'application/json'
      },
      body: body ? JSON.stringify(body) : undefined
    });
    let data = null;
    try { data = await res.json(); } catch (_) {}
    return { status: res.status, ok: res.ok, data };
  }
  return {
    createCashIn: payload => request('POST', '/api/pix/cashIn', payload),
    getTransaction: id =>
      request('GET', '/api/transactions/' + encodeURIComponent(id))
  };
}

/* Cria intenção local + cobrança Pix. Idempotente por callbackToken do
   cliente: repetir a chamada devolve a mesma cobrança, sem gerar outra. */
async function createPushinCharge(store, body, cfg, client) {
  const pkg = PUSHIN_PACKAGES[body && body.packageId];
  if (!pkg) return { status: 422, body: { ok: false, reason: 'pacote_invalido' } };
  if (!body.playerId) {
    return { status: 422, body: { ok: false, reason: 'playerId_obrigatorio' } };
  }
  const missing = missingPushinConfig(cfg);
  if (missing.length) {
    return { status: 503, body: { ok: false,
      reason: 'pushinpay_nao_configurado', missing } };
  }
  const callbackToken = typeof body.callbackToken === 'string' &&
    /^cb_[A-Za-z0-9_-]{8,200}$/.test(body.callbackToken)
    ? body.callbackToken
    : 'cb_' + crypto.randomBytes(18).toString('base64url');
  let intent = store.intents.find(i => i.callbackToken === callbackToken);
  if (intent) {
    if (String(intent.playerId) !== String(body.playerId) ||
        intent.packageId !== pkg.id) {
      return { status: 409, body: { ok: false, reason: 'callback_em_uso' } };
    }
    if (intent.transactionId) return { status: 200, body: chargeBody(intent, true) };
  } else {
    intent = {
      id: 'intent_' + crypto.randomBytes(18).toString('base64url'),
      callbackToken, playerId: String(body.playerId), packageId: pkg.id,
      diamonds: pkg.diamonds, priceCents: pkg.priceCents,
      status: 'pending', transactionId: null, pixQrCode: null,
      pixQrCodeBase64: null, chargeStatus: 'not_created',
      lastStatusQueryAt: null,
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString()
    };
    store.intents.push(intent);
    appendLedger(store, { key: 'pushin:intent:' + intent.id,
      type: 'intent_created', intentId: intent.id,
      playerId: intent.playerId, packageId: pkg.id, diamonds: 0,
      priceCents: pkg.priceCents });
  }
  let result;
  try {
    result = await client.createCashIn({
      value: pkg.priceCents,
      description: 'X1 ARENA - ' + (pkg.test ? 'TESTE ' : '') + pkg.diamonds + ' diamantes cosmeticos',
      webhook_url: cfg.webhookUrl
    });
  } catch (_) {
    return { status: 502, body: { ok: false, reason: 'pushinpay_indisponivel',
      intentId: intent.id, callbackToken } };
  }
  const data = result.data || {};
  if (!result.ok || !data.id || !data.qr_code) {
    /* Nunca ecoar corpo de erro da API (pode conter dados da conta). */
    return { status: 502, body: { ok: false, reason: 'pushinpay_recusou',
      apiStatus: result.status, intentId: intent.id, callbackToken } };
  }
  intent.transactionId = String(data.id);
  intent.pixQrCode = String(data.qr_code);
  intent.pixQrCodeBase64 = data.qr_code_base64 ? String(data.qr_code_base64) : null;
  intent.chargeStatus = String(data.status || 'created');
  intent.updatedAt = new Date().toISOString();
  return { status: 201, body: chargeBody(intent, false) };
}
function chargeBody(intent, duplicate) {
  return { ok: true, duplicate, provider: 'pushinpay',
    intentId: intent.id, callbackToken: intent.callbackToken,
    transactionId: intent.transactionId, packageId: intent.packageId,
    diamonds: intent.diamonds, priceCents: intent.priceCents,
    finalAmountCents: intent.priceCents, status: intent.status,
    chargeStatus: intent.chargeStatus,
    pixCopyPaste: intent.pixQrCode, pixQrCodeBase64: intent.pixQrCodeBase64,
    processorNotice: 'A PUSHIN PAY atua exclusivamente como processadora ' +
      'de pagamentos.' };
}

/* Webhook idempotente: credita uma única vez por transação, mesmo com
   reentregas (a PushinPay reenvia até 3x). Valor divergente não credita.
   Dados do pagador (nome/documento) NÃO são gravados. */
function processPushinWebhook(store, payload, headers, cfg) {
  if (!cfg.webhookToken) {
    return { status: 503, body: { ok: false,
      reason: 'pushinpay_nao_configurado', missing: ['PUSHINPAY_WEBHOOK_TOKEN'] } };
  }
  if (!timingSafeEqual(headers && headers['x-pushinpay-token'], cfg.webhookToken)) {
    return { status: 401, body: { ok: false, reason: 'webhook_token_invalido' } };
  }
  const id = payload && payload.id ? String(payload.id) : '';
  const status = payload && payload.status ? String(payload.status) : '';
  const value = payload && Number.isInteger(payload.value) ? payload.value : null;
  if (!id || !['created', 'paid', 'canceled'].includes(status)) {
    return { status: 400, body: { ok: false, reason: 'payload_invalido' } };
  }
  const intent = store.intents.find(i => i.transactionId === id);
  if (!intent) {
    return { status: 404, body: { ok: false, reason: 'transacao_desconhecida' } };
  }
  if (status === 'paid') {
    if (value !== intent.priceCents) {
      return { status: 422, body: { ok: false, reason: 'valor_divergente' } };
    }
    const credited = appendLedger(store, {
      key: 'pushin:paid:' + id, type: 'diamonds_credited',
      intentId: intent.id, transactionId: id, playerId: intent.playerId,
      packageId: intent.packageId, diamonds: intent.diamonds,
      priceCents: intent.priceCents });
    intent.status = 'paid';
    intent.chargeStatus = 'paid';
    intent.updatedAt = new Date().toISOString();
    return { status: 200, body: { ok: true, credited, duplicate: !credited,
      status: intent.status, diamonds: intent.diamonds,
      balance: pushinBalanceFor(store, intent.playerId) } };
  }
  if (status === 'canceled' && intent.status !== 'paid') {
    intent.status = 'canceled';
    intent.chargeStatus = 'canceled';
    intent.updatedAt = new Date().toISOString();
  }
  return { status: 200, body: { ok: true, credited: false,
    status: intent.status } };
}

/* Status local; refresh=1 consulta a API respeitando o mínimo de 1 minuto
   entre consultas da mesma transação (regra oficial anti-bloqueio). */
async function pushinStatus(store, callbackToken, cfg, client, refresh) {
  const intent = store.intents.find(i => i.callbackToken === callbackToken);
  if (!intent) return { status: 404, body: { ok: false, reason: 'nao_encontrado' } };
  let refreshed = false;
  if (refresh && intent.transactionId && intent.status === 'pending' && cfg.token) {
    const last = intent.lastStatusQueryAt
      ? Date.parse(intent.lastStatusQueryAt) : 0;
    if (Date.now() - last >= 60 * 1000) {
      intent.lastStatusQueryAt = new Date().toISOString();
      try {
        const result = await client.getTransaction(intent.transactionId);
        const data = result.data || {};
        if (result.ok && data.status) {
          refreshed = true;
          if (data.status === 'paid' && data.value === intent.priceCents) {
            appendLedger(store, { key: 'pushin:paid:' + intent.transactionId,
              type: 'diamonds_credited', intentId: intent.id,
              transactionId: intent.transactionId, playerId: intent.playerId,
              packageId: intent.packageId, diamonds: intent.diamonds,
              priceCents: intent.priceCents });
            intent.status = 'paid';
          } else if (data.status === 'canceled') {
            intent.status = 'canceled';
          }
          intent.chargeStatus = String(data.status);
          intent.updatedAt = new Date().toISOString();
        }
      } catch (_) { /* status local continua valendo */ }
    }
  }
  return { status: 200, body: { ok: true, provider: 'pushinpay', refreshed,
    status: intent.status, chargeStatus: intent.chargeStatus,
    transactionId: intent.transactionId, packageId: intent.packageId,
    priceCents: intent.priceCents, finalAmountCents: intent.priceCents,
    diamonds: intent.diamonds,
    balance: pushinBalanceFor(store, intent.playerId) } };
}

module.exports = { PUSHIN_PACKAGES, pushinConfigFromEnv, missingPushinConfig,
  emptyPushinStore, loadPushinStore, savePushinStore, createPushinClient,
  createPushinCharge, processPushinWebhook, pushinStatus, pushinBalanceFor };
