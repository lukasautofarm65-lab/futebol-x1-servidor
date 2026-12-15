'use strict';
/* Servidor SEPARADO da recarga X1 ARENA TESTE: Pix dentro do jogo via
   API Cakto. Ainda NÃO deployado/configurado. Não é o servidor principal
   e não deve ir ao ar sem credenciais, webhook, banco persistente e backup. */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const pushin = require('./pushinpay');

const PACKAGES = Object.freeze({
  dia150: Object.freeze({ id: 'dia150', diamonds: 150, priceCents: 500 }),
  dia300: Object.freeze({ id: 'dia300', diamonds: 300, priceCents: 1000 })
});
const PACKAGE = PACKAGES.dia300;
function packageById(id) { return PACKAGES[id] || null; }
/* packageId ausente = dia300 (compatibilidade); presente e desconhecido
   retorna null para a rota responder pacote_invalido. */
function resolvePackageId(value) {
  if (value == null || value === '') return PACKAGE.id;
  return PACKAGES[value] ? value : null;
}
function packageConfig(cfg, packageId) {
  const fromPackages = (cfg && cfg.packages && cfg.packages[packageId]) || {};
  if (packageId === 'dia300') {
    /* Campos legados (productId/offerId/checkoutUrl) mandam no dia300;
       configFromEnv já os preenche de CAKTO_*_DIA300 com fallback legado. */
    return {
      productId: (cfg && cfg.productId) || fromPackages.productId || '',
      offerId: (cfg && cfg.offerId) || fromPackages.offerId || '',
      checkoutUrl: (cfg && cfg.checkoutUrl) || fromPackages.checkoutUrl || ''
    };
  }
  return {
    productId: fromPackages.productId || '',
    offerId: fromPackages.offerId || '',
    checkoutUrl: fromPackages.checkoutUrl || ''
  };
}

function configFromEnv(env = process.env) {
  const rawPort = Number(env.PORT || 8787);
  return {
    port: Number.isInteger(rawPort) && rawPort > 0 && rawPort < 65536 ? rawPort : 8787,
    host: env.HOST || '0.0.0.0',
    trustProxy: env.RECARGA_TRUST_PROXY === 'true',
    corsOrigin: env.RECARGA_CORS_ORIGIN || '*',
    apiBaseUrl: (env.CAKTO_API_BASE_URL || 'https://api.cakto.com.br').replace(/\/+$/, ''),
    clientId: env.CAKTO_CLIENT_ID || '',
    clientSecret: env.CAKTO_CLIENT_SECRET || '',
    webhookSecret: env.CAKTO_WEBHOOK_SECRET || '',
    productId: env.CAKTO_PRODUCT_ID_DIA300 || env.CAKTO_PRODUCT_ID ||
      '11429553-f7b0-4122-a970-1c1e71374deb',
    offerId: env.CAKTO_OFFER_ID_DIA300 || '',
    checkoutUrl: env.CAKTO_CHECKOUT_URL_DIA300 ||
      'https://pay.cakto.com.br/iax7o8t_1467932',
    packages: {
      dia150: {
        productId: env.CAKTO_PRODUCT_ID_DIA150 || '',
        offerId: env.CAKTO_OFFER_ID_DIA150 || '',
        checkoutUrl: env.CAKTO_CHECKOUT_URL_DIA150 || ''
      },
      dia300: {
        productId: env.CAKTO_PRODUCT_ID_DIA300 || env.CAKTO_PRODUCT_ID ||
          '11429553-f7b0-4122-a970-1c1e71374deb',
        offerId: env.CAKTO_OFFER_ID_DIA300 || '',
        checkoutUrl: env.CAKTO_CHECKOUT_URL_DIA300 ||
          'https://pay.cakto.com.br/iax7o8t_1467932'
      }
    },
    pixExpiresIn: Math.max(60, Number(env.CAKTO_PIX_EXPIRES_IN || 900)),
    queryOrderOnStatus: env.CAKTO_QUERY_ORDER_ON_STATUS === 'true',
    storeFile: env.RECARGA_STORE_FILE || path.join(__dirname, 'recarga-store.json'),
    intentCreateKey: env.RECARGA_INTENT_CREATE_KEY || '',
    requireCreateKey: env.RECARGA_REQUIRE_CREATE_KEY === 'true',
    // CAKTO_OAUTH_SCOPES é legado e intencionalmente ignorado: o token
    // da Cakto aceita somente client_id/client_secret no corpo.
    fetchImpl: null,
    pushinpay: pushin.pushinConfigFromEnv(env),
    logger: null
  };
}
function emptyStore() { return { intents: [], ledger: [], processedOrders: [], orphanWebhooks: [] }; }
function loadStore(file) {
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); }
  catch (err) {
    if (err && err.code === 'ENOENT') return emptyStore();
    throw new Error('store_indisponivel');
  }
  let parsed;
  try { parsed = JSON.parse(raw); }
  catch (_) { throw new Error('store_corrompido'); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('store_corrompido');
  }
  const store = Object.assign(emptyStore(), parsed);
  for (const key of ['intents', 'ledger', 'processedOrders', 'orphanWebhooks']) {
    if (!Array.isArray(store[key])) throw new Error('store_corrompido');
  }
  return store;
}
function saveStore(file, store) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.' + process.pid + '.' + crypto.randomBytes(6).toString('hex') + '.tmp';
  const fd = fs.openSync(tmp, 'w', 0o600);
  try {
    fs.writeFileSync(fd, JSON.stringify(store, null, 2));
    fs.fsyncSync(fd);
  } finally { fs.closeSync(fd); }
  fs.renameSync(tmp, file);
}
function storeStatus(file) {
  const dir = path.dirname(file);
  let writable = false;
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.accessSync(dir, fs.constants.W_OK);
    writable = true;
  } catch (_) {}
  return {
    storeFileConfigured: Boolean(file),
    storePersistentPath: /(^|\/)data(\/|$)/.test(String(file).replace(/\\/g, '/')),
    storeWritable: writable
  };
}
function token(prefix) { return prefix + '_' + crypto.randomBytes(18).toString('base64url'); }
function timingSafeEqual(a, b) {
  const x = Buffer.from(String(a || '')), y = Buffer.from(String(b || ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
function verifySignature(rawBody, headers, secret, nowSeconds = Math.floor(Date.now() / 1000)) {
  if (!secret) return { ok: false, reason: 'secret_nao_configurado' };
  const ts = headers['x-cakto-timestamp'];
  const sig = headers['x-cakto-signature'];
  if (!ts || !sig) return { ok: false, reason: 'assinatura_ausente' };
  if (!isFinite(+ts) || Math.abs(nowSeconds - Number(ts)) > 300) return { ok: false, reason: 'timestamp_expirado' };
  const expected = 'v1=' + crypto.createHmac('sha256', secret)
    .update(String(ts) + '.' + rawBody).digest('hex');
  return timingSafeEqual(sig, expected) ? { ok: true } : { ok: false, reason: 'assinatura_invalida' };
}
function moneyCents(value) {
  if (value == null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n * 100) : null;
}
function caktoAmounts(data) {
  const response = data && typeof data === 'object' ? data : {};
  const amountCents = moneyCents(response.amount);
  const baseAmountCents = moneyCents(response.baseAmount);
  const offerPriceCents = moneyCents(response.offer && response.offer.price);
  return {
    // amount é o total final e pode incluir taxa repassada ao comprador.
    // O pacote é conferido pelo valor-base/oferta; sem eles, usa amount.
    amountCents,
    baseAmountCents,
    offerPriceCents,
    packageAmountCents: baseAmountCents ?? offerPriceCents ?? amountCents
  };
}
function amountCents(data) {
  return caktoAmounts(data).packageAmountCents;
}
function appendLedger(store, entry) {
  if (store.ledger.some(e => e.key === entry.key)) return false;
  store.ledger.push(Object.freeze({ at: new Date().toISOString(), ...entry }));
  return true;
}
function validCallbackToken(value) {
  return typeof value === 'string' && /^cb_[A-Za-z0-9_-]{8,200}$/.test(value);
}
function createIntent(store, playerId, opts = {}) {
  if (!playerId) throw new Error('playerId_obrigatorio');
  const pkg = packageById(resolvePackageId(opts.packageId));
  if (!pkg) {
    const err = new Error('pacote_invalido');
    err.status = 422;
    throw err;
  }
  const callbackToken = opts.callbackToken || token('cb');
  if (!validCallbackToken(callbackToken)) throw new Error('callback_invalido');
  const existing = store.intents.find(i => i.callbackToken === callbackToken);
  if (existing) {
    if (String(existing.playerId) !== String(playerId) || existing.packageId !== pkg.id) {
      const err = new Error('callback_em_uso');
      err.status = 409;
      throw err;
    }
    return existing;
  }
  const intent = {
    id: opts.intentId && /^intent_[A-Za-z0-9_-]{8,200}$/.test(opts.intentId)
      ? opts.intentId : token('intent'),
    callbackToken, playerId: String(playerId),
    packageId: pkg.id, diamonds: pkg.diamonds, priceCents: pkg.priceCents,
    status: 'pending', source: opts.source || 'server',
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    checkoutOpenedAt: opts.checkoutOpenedAt || null, orderId: null,
    chargeStatus: 'not_created', pixQrCode: null, pixExpiresAt: null,
    chargeCreatedAt: null, payerHash: null, idempotencyKey: null,
    caktoAmountCents: null, caktoBaseAmountCents: null,
    caktoOfferPriceCents: null
  };
  intent.idempotencyKey = intent.id;
  if (store.intents.some(i => i.id === intent.id)) {
    const err = new Error('intencao_duplicada');
    err.status = 409;
    throw err;
  }
  store.intents.push(intent);
  appendLedger(store, { key: 'intent:' + intent.id, type: 'intent_created', intentId: intent.id,
    playerId: intent.playerId, packageId: pkg.id, diamonds: 0, priceCents: pkg.priceCents });
  return intent;
}
function registerClientIntent(store, body, cfg) {
  const packageId = resolvePackageId(body.packageId);
  if (!packageId) {
    return { status: 422, body: { ok: false, reason: 'pacote_invalido' } };
  }
  const pkg = PACKAGES[packageId];
  if (!validCallbackToken(body.callbackToken)) {
    return { status: 422, body: { ok: false, reason: 'callback_invalido' } };
  }
  const existed = store.intents.some(i => i.callbackToken === body.callbackToken);
  let intent;
  try {
    intent = createIntent(store, body.playerId, {
      callbackToken: body.callbackToken,
      intentId: body.intentId,
      packageId,
      source: 'cakto_api_pix',
      checkoutOpenedAt: body.checkoutOpenedAt || null
    });
  } catch (err) {
    return { status: err.status || 400, body: { ok: false, reason: err.message } };
  }
  const reconciled = reconcileOrphanWebhooks(store, intent, cfg);
  return { status: existed ? 200 : 201, body: {
    ok: true, duplicate: existed, intentId: intent.id,
    callbackToken: intent.callbackToken, status: intent.status,
    packageId: pkg.id, diamonds: pkg.diamonds, priceCents: pkg.priceCents,
    checkoutUrl: checkoutUrl(packageConfig(cfg, pkg.id).checkoutUrl,
      intent.callbackToken), reconciled
  } };
}
function checkoutUrl(base, callbackToken) {
  if (!base) return '';
  return base + (base.includes('?') ? '&' : '?') + 'callback=' + encodeURIComponent(callbackToken);
}
function webhookCallback(payload, data) {
  return String(data.callback || data.sck ||
    (data.metadata && (data.metadata.callback || data.metadata.sck)) ||
    payload.callback || payload.sck || '');
}
function validateWebhook(store, payload, cfg, allowOrphan) {
  const event = payload && payload.event;
  const data = payload && payload.data;
  if (!event || !data || Array.isArray(data)) {
    return { error: { status: 400, body: { ok: false, reason: 'payload_invalido' } } };
  }
  if (cfg.webhookSecret && payload.secret && !timingSafeEqual(payload.secret, cfg.webhookSecret)) {
    return { error: { status: 401, body: { ok: false, reason: 'secret_invalido' } } };
  }
  const approvedEvents = ['purchase_approved'];
  const refundEvents = ['purchase_refunded', 'refund', 'refunded'];
  const chargebackEvents = ['chargeback', 'purchase_chargeback'];
  const kind = approvedEvents.includes(event) ? 'approved'
    : refundEvents.includes(event) ? 'refunded'
    : chargebackEvents.includes(event) ? 'chargeback' : null;
  if (!kind) return { ignored: event };
  const callback = webhookCallback(payload, data);
  if (!validCallbackToken(callback)) {
    return { error: { status: 422, body: { ok: false, reason: 'callback_invalido' } } };
  }
  const productId = String((data.product && data.product.id) || data.productId || '');
  const offerId = String((data.offer && data.offer.id) || data.offerId || '');
  const intent = store.intents.find(i => i.callbackToken === callback);
  /* Com intenção, valida produto/oferta/base do pacote DELA (total final
     pode incluir taxa: 599/1099). Sem intenção (órfão), aceita somente se
     casar por completo com algum pacote configurado. */
  const candidates = intent
    ? [PACKAGES[intent.packageId] || PACKAGE]
    : Object.values(PACKAGES);
  let pkg = null;
  let failure = 'produto_invalido';
  for (const candidate of candidates) {
    const pcfg = packageConfig(cfg, candidate.id);
    if (pcfg.productId && productId !== String(pcfg.productId)) {
      if (intent) failure = 'produto_invalido';
      continue;
    }
    if (pcfg.offerId && offerId !== String(pcfg.offerId)) {
      failure = 'oferta_invalida';
      continue;
    }
    if (amountCents(data) !== candidate.priceCents) {
      failure = 'valor_invalido';
      continue;
    }
    if (!intent && (!pcfg.productId || !pcfg.offerId)) {
      /* Órfão de pacote sem produto/oferta configurados não é confiável. */
      failure = 'produto_invalido';
      continue;
    }
    pkg = candidate;
    break;
  }
  if (!pkg) {
    return { error: { status: 422, body: { ok: false, reason: failure } } };
  }
  if (kind === 'approved' && !['paid', 'approved'].includes(String(data.status))) {
    return { error: { status: 422, body: { ok: false, reason: 'status_nao_pago' } } };
  }
  if (!intent && !allowOrphan) {
    return { error: { status: 404, body: { ok: false, reason: 'callback_nao_encontrado' } } };
  }
  return { event, data, kind, callback, intent, pkg,
    orderId: String(data.id || ''), amounts: caktoAmounts(data) };
}
function rememberProcessedOrder(store, orderId, event, intentId, result) {
  if (!orderId) return;
  const key = orderId + ':' + event;
  if (!store.processedOrders.some(o => o.key === key)) {
    store.processedOrders.push({ key, orderId, event, intentId, result,
      at: new Date().toISOString() });
  }
}
function applyValidatedWebhook(store, v) {
  const { event, kind, intent, orderId } = v;
  if (v.amounts) {
    intent.caktoAmountCents = v.amounts.amountCents;
    intent.caktoBaseAmountCents = v.amounts.baseAmountCents;
    intent.caktoOfferPriceCents = v.amounts.offerPriceCents;
  }
  if (kind === 'approved') {
    if (intent.status === 'approved') {
      const sameOrder = !orderId || !intent.orderId || orderId === intent.orderId;
      rememberProcessedOrder(store, orderId, event, intent.id,
        sameOrder ? 'duplicate' : 'duplicate_payment_same_callback');
      return { status: 200, body: { ok: true, duplicate: true,
        reason: sameOrder ? 'ja_creditado' : 'outra_compra_mesmo_callback',
        intentId: intent.id } };
    }
    if (intent.status !== 'pending') {
      return { status: 409, body: { ok: false, reason: 'status_' + intent.status,
        intentId: intent.id } };
    }
    intent.status = 'approved'; intent.orderId = orderId || intent.orderId;
    intent.updatedAt = new Date().toISOString();
    const credited = appendLedger(store, { key: 'credit:' + intent.id, type: 'credit',
      intentId: intent.id, orderId: intent.orderId, playerId: intent.playerId,
      packageId: intent.packageId, diamonds: intent.diamonds,
      priceCents: intent.priceCents });
    rememberProcessedOrder(store, orderId, event, intent.id, 'credited');
    return { status: 200, body: { ok: true, duplicate: !credited,
      intentId: intent.id, packageId: intent.packageId,
      diamonds: intent.diamonds } };
  }
  if (intent.status === kind) {
    rememberProcessedOrder(store, orderId, event, intent.id, 'duplicate');
    return { status: 200, body: { ok: true, duplicate: true, intentId: intent.id } };
  }
  if (intent.status === 'pending') {
    /* Reembolso/chargeback antes da aprovação reconciliada: nunca houve
       crédito neste ledger, então encerra sem inventar reversão. */
    intent.status = kind; intent.orderId = orderId || intent.orderId;
    intent.updatedAt = new Date().toISOString();
    rememberProcessedOrder(store, orderId, event, intent.id, 'closed_without_credit');
    return { status: 200, body: { ok: true, duplicate: false,
      intentId: intent.id, credited: false } };
  }
  if (intent.status !== 'approved') {
    return { status: 409, body: { ok: false, reason: 'status_' + intent.status,
      intentId: intent.id } };
  }
  if (orderId && intent.orderId && orderId !== intent.orderId) {
    rememberProcessedOrder(store, orderId, event, intent.id, 'ignored_other_order');
    return { status: 202, body: { ok: true, ignored: 'outro_pedido_mesmo_callback',
      intentId: intent.id } };
  }
  intent.status = kind; intent.updatedAt = new Date().toISOString();
  const reversed = appendLedger(store, { key: 'reverse:' + intent.id, type: kind,
    intentId: intent.id, orderId: orderId || intent.orderId,
    playerId: intent.playerId, packageId: intent.packageId,
    diamonds: -intent.diamonds, priceCents: intent.priceCents });
  rememberProcessedOrder(store, orderId, event, intent.id, 'reversed');
  return { status: 200, body: { ok: true, duplicate: !reversed, intentId: intent.id } };
}
function processWebhook(store, payload, cfg) {
  if (!Array.isArray(store.orphanWebhooks)) store.orphanWebhooks = [];
  if (!Array.isArray(store.processedOrders)) store.processedOrders = [];
  const v = validateWebhook(store, payload, cfg, true);
  if (v.error) return v.error;
  if (v.ignored) return { status: 202, body: { ok: true, ignored: v.ignored } };
  if (!v.intent) {
    const key = v.callback + ':' + v.event + ':' + v.orderId;
    const duplicate = store.orphanWebhooks.some(o => o.key === key);
    if (!duplicate) {
      /* Guarda só o mínimo para reconciliar; sem dados pessoais do comprador. */
      store.orphanWebhooks.push({ key, receivedAt: new Date().toISOString(),
        payload: { event: v.event, data: {
          id: v.orderId, status: v.data.status, amount: v.data.amount,
          baseAmount: v.data.baseAmount, callback: v.callback,
          product: v.data.product ? { id: v.data.product.id } : undefined,
          offer: v.data.offer ? { id: v.data.offer.id, price: v.data.offer.price } : undefined
        } } });
    }
    return { status: 202, body: { ok: true, orphan: true, duplicate,
      reason: 'aguardando_registro_da_intencao' } };
  }
  return applyValidatedWebhook(store, v);
}
function reconcileOrphanWebhooks(store, intent, cfg) {
  if (!Array.isArray(store.orphanWebhooks)) store.orphanWebhooks = [];
  const mine = store.orphanWebhooks.filter(o =>
    webhookCallback(o.payload, o.payload.data) === intent.callbackToken);
  if (!mine.length) return 0;
  const priority = { purchase_approved: 0, purchase_refunded: 1, refund: 1,
    refunded: 1, chargeback: 1, purchase_chargeback: 1 };
  mine.sort((a, b) => (priority[a.payload.event] ?? 9) - (priority[b.payload.event] ?? 9) ||
    String(a.receivedAt).localeCompare(String(b.receivedAt)));
  let applied = 0;
  for (const orphan of mine) {
    const v = validateWebhook(store, orphan.payload, cfg, false);
    if (!v.error && !v.ignored && v.intent) {
      const result = applyValidatedWebhook(store, v);
      if (result.status < 300) applied++;
    }
  }
  store.orphanWebhooks = store.orphanWebhooks.filter(o => !mine.includes(o));
  return applied;
}
function onlyDigits(v) { return String(v == null ? '' : v).replace(/\D/g, ''); }
function validCpf(value) {
  const cpf = onlyDigits(value);
  if (cpf.length !== 11 || /^(\d)\1{10}$/.test(cpf)) return false;
  for (let pos = 9; pos <= 10; pos++) {
    let sum = 0;
    for (let i = 0; i < pos; i++) sum += Number(cpf[i]) * (pos + 1 - i);
    let digit = (sum * 10) % 11;
    if (digit === 10) digit = 0;
    if (digit !== Number(cpf[pos])) return false;
  }
  return true;
}
function normalizePhone(value) {
  let d = onlyDigits(value);
  if (d.startsWith('55') && (d.length === 12 || d.length === 13)) d = d.slice(2);
  if (d.length !== 10 && d.length !== 11) return '';
  const ddd = Number(d.slice(0, 2));
  if (ddd < 11 || ddd > 99) return '';
  const local = d.slice(2);
  if (local.length === 9 && local[0] !== '9') return '';
  if (local.length === 8 && !/^[2-5]/.test(local)) return '';
  return '55' + d;
}
function validatePayer(input) {
  const p = input || {};
  const name = String(p.name || '').trim().replace(/\s+/g, ' ');
  const email = String(p.email || '').trim().toLowerCase();
  const phone = normalizePhone(p.phone);
  const cpf = onlyDigits(p.docNumber || p.cpf);
  const errors = {};
  if (name.length < 5 || name.split(' ').filter(Boolean).length < 2 ||
      !/^[\p{L}][\p{L}' .-]+$/u.test(name)) errors.name = 'nome_invalido';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) || email.length > 254) {
    errors.email = 'email_invalido';
  }
  if (!phone) errors.phone = 'telefone_invalido';
  if (!validCpf(cpf)) errors.cpf = 'cpf_invalido';
  return { ok: Object.keys(errors).length === 0, errors,
    payer: { name, email, phone, docType: 'cpf', docNumber: cpf } };
}
function payerHash(payer, fingerprint) {
  return crypto.createHash('sha256').update(JSON.stringify([
    payer.name.toLowerCase(), payer.email, payer.phone, payer.docNumber,
    String(fingerprint || '')
  ])).digest('hex');
}
function missingPaymentConfig(cfg, packageId = PACKAGE.id) {
  const pcfg = packageConfig(cfg, packageId);
  const suffix = packageId === 'dia150' ? 'DIA150' : 'DIA300';
  const missing = [];
  if (!cfg.clientId) missing.push('CAKTO_CLIENT_ID');
  if (!cfg.clientSecret) missing.push('CAKTO_CLIENT_SECRET');
  if (!pcfg.productId) missing.push('CAKTO_PRODUCT_ID_' + suffix);
  if (!pcfg.offerId) missing.push('CAKTO_OFFER_ID_' + suffix);
  if (!cfg.webhookSecret) missing.push('CAKTO_WEBHOOK_SECRET');
  return missing;
}
function packagesHealth(cfg) {
  return Object.values(PACKAGES).map(pkg => {
    const pcfg = packageConfig(cfg, pkg.id);
    const missing = missingPaymentConfig(cfg, pkg.id);
    if (!pcfg.checkoutUrl) {
      missing.push('CAKTO_CHECKOUT_URL_' +
        (pkg.id === 'dia150' ? 'DIA150' : 'DIA300'));
    }
    return {
      id: pkg.id, diamonds: pkg.diamonds, priceCents: pkg.priceCents,
      /* Pronto para gerar Pix: credenciais + produto + oferta do pacote.
         Checkout hospedado é só fallback e não bloqueia o Pix no jogo. */
      configured: missingPaymentConfig(cfg, pkg.id).length === 0,
      missing
    };
  });
}
function safeCaktoErrorText(value, cfg, maxLength, extraSensitive) {
  if (Array.isArray(value)) {
    value = value.filter(v => typeof v === 'string' || typeof v === 'number')
      .slice(0, 3).join('; ');
  }
  if (value == null || typeof value === 'object') return null;
  let text = String(value).replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ').trim();
  if (!text) return null;
  const knownSecrets = [cfg && cfg.clientSecret, cfg && cfg.clientId,
    cfg && cfg.webhookSecret, cfg && cfg.intentCreateKey,
    ...(Array.isArray(extraSensitive) ? extraSensitive : [])]
    .filter(v => typeof v === 'string' && v.length >= 3)
    .sort((a, b) => b.length - a.length);
  for (const secret of knownSecrets) text = text.split(secret).join('[redigido]');
  text = text
    .replace(/https?:\/\/[^\s?]+(?:\?[^\s]*)?/gi, '[url]')
    .replace(/\bBearer\s+[^\s,;}"']+/gi, 'Bearer [redigido]')
    .replace(/\bcb_[A-Za-z0-9_-]{8,200}\b/g, '[redigido]')
    .replace(/\b(access_token|refresh_token|client_secret|client_id|authorization|x-recarga-key|password|senha|secret|token)(\s*[:=]\s*)[^\s,;}"']+/gi,
      '$1$2[redigido]')
    .replace(/\b\d{3}[.\s]\d{3}[.\s]\d{3}[-\s]\d{2}\b/g, '[cpf]')
    .replace(/\b\d{11}\b/g, '[cpf]')
    .replace(/(?:\+?55[\s.-]?)?\(?\d{2}\)?[\s.-]?9?\d{4}[\s.-]?\d{4}\b/g, '[telefone]')
    .replace(/\b\d{10}\b/g, '[telefone]')
    .replace(/\b[^\s@]+@[^\s@]+\.[^\s@]+\b/g, '[email]')
    .replace(/\b[A-Za-z0-9_-]{40,}\b/g, '[redigido]')
    .trim();
  if (!text) return null;
  return text.length > maxLength ? text.slice(0, maxLength - 1) + '…' : text;
}
function sanitizeCaktoError(data, cfg, extraSensitive) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const nested = data.error && typeof data.error === 'object' &&
    !Array.isArray(data.error) ? data.error : {};
  let code = safeCaktoErrorText(
    data.code ?? nested.code ??
      (typeof data.error === 'string' ? data.error : null), cfg, 80, extraSensitive);
  let message = safeCaktoErrorText(
    data.error_description ?? data.detail ?? data.message ??
      nested.error_description ?? nested.detail ?? nested.message, cfg, 240, extraSensitive);
  if (code && !/^[A-Za-z0-9_.:-]+$/.test(code)) {
    if (!message) message = safeCaktoErrorText(code, cfg, 240, extraSensitive);
    code = null;
  }
  if (message && code && message === code) message = null;
  if (!code && !message) return null;
  return { code: code || null, message: message || null };
}
function caktoDiagnosticError(reason, stage, result, cfg, extraSensitive) {
  const err = new Error(reason);
  err.reason = reason;
  err.stage = stage;
  if (result && Number.isInteger(result.status)) {
    err.caktoStatus = result.status;
    err.status = result.status;
    err.caktoError = sanitizeCaktoError(result.data, cfg, extraSensitive);
  }
  return err;
}
function createCaktoClient(cfg) {
  let cachedToken = null;
  let cachedUntil = 0;
  let tokenPromise = null;
  const fetchImpl = cfg.fetchImpl || globalThis.fetch;
  async function request(url, options) {
    if (typeof fetchImpl !== 'function') throw new Error('fetch_indisponivel');
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 15000) : null;
    try {
      const response = await fetchImpl(url, {
        ...options,
        signal: controller ? controller.signal : undefined
      });
      const text = await response.text();
      let data = {};
      try { data = text ? JSON.parse(text) : {}; } catch (_) { data = {}; }
      return { status: response.status, ok: response.ok, data };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
  async function accessToken() {
    if (cachedToken && Date.now() < cachedUntil) return cachedToken;
    if (tokenPromise) return tokenPromise;
    tokenPromise = (async () => {
      const body = new URLSearchParams({
        client_id: cfg.clientId,
        client_secret: cfg.clientSecret
      });
      let result;
      try {
        result = await request(cfg.apiBaseUrl + '/public_api/token/', {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: body.toString()
        });
      } catch (_) {
        throw caktoDiagnosticError('cakto_indisponivel', 'oauth');
      }
      if (!result.ok || !result.data.access_token) {
        throw caktoDiagnosticError('cakto_oauth_falhou', 'oauth', result, cfg);
      }
      cachedToken = result.data.access_token;
      const expiresIn = Math.max(60, Number(result.data.expires_in || 36000));
      cachedUntil = Date.now() + Math.max(30, expiresIn - 60) * 1000;
      return cachedToken;
    })();
    try { return await tokenPromise; }
    finally { tokenPromise = null; }
  }
  async function createPixCharge(intent, payer, fingerprint) {
    const tokenValue = await accessToken();
    try {
      return await request(cfg.apiBaseUrl + '/public_api/payments/', {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + tokenValue,
        'content-type': 'application/json',
        'x-idempotency-key': intent.idempotencyKey || intent.id
      },
      body: JSON.stringify({
        paymentMethod: 'pix',
        customer: {
          name: payer.name,
          email: payer.email,
          phone: payer.phone,
          fingerprint: String(fingerprint),
          docType: 'cpf',
          docNumber: payer.docNumber
        },
        items: [{ offerId: packageConfig(cfg, intent.packageId).offerId,
          quantity: 1, offerType: 'main' }],
        metadata: { sck: intent.callbackToken, utm_source: 'x1_arena_teste' },
        pixExpiresIn: cfg.pixExpiresIn || 900
      })
      });
    } catch (_) {
      throw caktoDiagnosticError('cakto_indisponivel', 'payments');
    }
  }
  async function listOffers(productId) {
    const tokenValue = await accessToken();
    const qs = new URLSearchParams({
      product: String(productId), status: 'active', limit: '100', page: '1'
    });
    try {
      return await request(cfg.apiBaseUrl + '/public_api/offers/?' + qs.toString(), {
        method: 'GET',
        headers: { authorization: 'Bearer ' + tokenValue }
      });
    } catch (_) {
      throw caktoDiagnosticError('cakto_indisponivel', 'offers');
    }
  }
  async function getOrder(orderId) {
    const tokenValue = await accessToken();
    return request(cfg.apiBaseUrl + '/public_api/orders/' +
      encodeURIComponent(orderId) + '/', {
      method: 'GET',
      headers: { authorization: 'Bearer ' + tokenValue }
    });
  }
  return { accessToken, createPixCharge, listOffers, getOrder,
    _tokenCacheForTest: () => ({ hasToken: !!cachedToken, cachedUntil }) };
}
function sanitizeOffer(raw) {
  const o = raw || {};
  const product = o.product && typeof o.product === 'object' ? o.product.id : o.product;
  return {
    id: o.id == null ? null : String(o.id),
    name: o.name == null ? null : String(o.name),
    price: isFinite(+o.price) ? Number(o.price) : null,
    currency: o.currency == null ? null : String(o.currency),
    status: o.status == null ? null : String(o.status),
    isDefault: o.default === true || o.isDefault === true,
    productId: product == null ? null : String(product),
    type: o.type == null ? null : String(o.type)
  };
}
async function diagnoseOffers(cfg, client, packageId = PACKAGE.id) {
  const pkg = PACKAGES[packageId] || PACKAGE;
  const pcfg = packageConfig(cfg, pkg.id);
  const missing = [];
  if (!cfg.clientId) missing.push('CAKTO_CLIENT_ID');
  if (!cfg.clientSecret) missing.push('CAKTO_CLIENT_SECRET');
  if (!pcfg.productId) {
    missing.push(pkg.id === 'dia150'
      ? 'CAKTO_PRODUCT_ID_DIA150' : 'CAKTO_PRODUCT_ID');
  }
  if (missing.length) {
    // Diagnóstico admin é um relatório para a página: HTTP 200 + ok:false
    // evita que proxy/CDN substitua o corpo JSON de respostas 5xx.
    return { status: 200, body: { ok: false, reason: 'diagnostico_nao_configurado', missing } };
  }
  let result;
  try { result = await client.listOffers(pcfg.productId); }
  catch (err) {
    const reason = err && (err.reason === 'cakto_oauth_falhou' ||
      err.reason === 'cakto_indisponivel') ? err.reason : 'cakto_indisponivel';
    const body = { ok: false, reason,
      caktoStage: err && (err.stage === 'oauth' || err.stage === 'offers')
        ? err.stage : 'offers' };
    if (err && Number.isInteger(err.caktoStatus)) {
      body.caktoStatus = err.caktoStatus;
    }
    if (err && err.caktoError) body.caktoError = err.caktoError;
    return { status: 200, body };
  }
  if (!result.ok) {
    const body = { ok: false, reason: 'cakto_recusou_consulta_ofertas',
      caktoStage: 'offers', caktoStatus: result.status };
    const caktoError = sanitizeCaktoError(result.data, cfg);
    if (caktoError) body.caktoError = caktoError;
    return { status: 200, body };
  }
  const data = result.data || {};
  const rows = Array.isArray(data) ? data
    : Array.isArray(data.results) ? data.results
    : Array.isArray(data.data) ? data.data : [];
  const offers = rows.map(sanitizeOffer).filter(o => o.id);
  const candidates = offers.filter(o =>
    o.status === 'active' && o.price === pkg.priceCents / 100 &&
    (!o.productId || o.productId === String(pcfg.productId)));
  const recommended = candidates.find(o => o.isDefault) ||
    (candidates.length === 1 ? candidates[0] : null);
  return { status: 200, body: { ok: true, packageId: pkg.id,
    productId: String(pcfg.productId),
    offers, recommendedOfferId: recommended ? recommended.id : null,
    configuredOfferId: pcfg.offerId || null,
    configuredOfferMatches: pcfg.offerId
      ? offers.some(o => o.id === String(pcfg.offerId)) : false } };
}
function publicCharge(intent, duplicate) {
  return {
    ok: true, duplicate: !!duplicate, intentId: intent.id,
    callbackToken: intent.callbackToken, status: intent.status,
    packageId: intent.packageId,
    charge: {
      orderId: intent.orderId, status: intent.chargeStatus,
      amountCents: intent.priceCents,
      finalAmountCents: intent.caktoAmountCents ?? intent.priceCents,
      baseAmountCents: intent.caktoBaseAmountCents ?? null,
      offerPriceCents: intent.caktoOfferPriceCents ?? null,
      diamonds: intent.diamonds,
      pixQrCode: intent.pixQrCode, pixExpiresAt: intent.pixExpiresAt
    }
  };
}
function expireIntentIfNeeded(intent, now = Date.now()) {
  if (intent && intent.status === 'pending' && intent.pixExpiresAt &&
      Date.parse(intent.pixExpiresAt) <= now) {
    intent.status = 'expired';
    intent.chargeStatus = 'expired';
    intent.updatedAt = new Date(now).toISOString();
    return true;
  }
  return false;
}
const chargeLocks = new Map();
function safeResponseKeys(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return [];
  return Object.keys(value)
    .filter(key => /^[A-Za-z0-9_.-]{1,64}$/.test(key))
    .slice(0, 50);
}
function caktoValidationDetail(data, cfg, extracted, packageId = PACKAGE.id) {
  const pcfg = packageConfig(cfg, packageId);
  const response = data && typeof data === 'object' && !Array.isArray(data)
    ? data : {};
  const pix = response.pix && typeof response.pix === 'object' &&
    !Array.isArray(response.pix) ? response.pix : {};
  const productId = extracted.productId || '';
  const offerId = extracted.offerId || '';
  return {
    hasOrderId: !!extracted.orderId,
    hasQrCode: !!extracted.qrCode,
    amountCents: caktoAmounts(response).amountCents,
    baseAmountCents: caktoAmounts(response).baseAmountCents,
    offerPriceCents: caktoAmounts(response).offerPriceCents,
    packageAmountCents: caktoAmounts(response).packageAmountCents,
    returnedStatus: typeof response.status === 'string' &&
      /^[A-Za-z0-9_.-]{1,64}$/.test(response.status)
      ? response.status : null,
    productIdPresent: !!productId,
    productIdMatch: productId && pcfg.productId
      ? productId === String(pcfg.productId) : null,
    offerIdPresent: !!offerId,
    offerIdMatch: offerId && pcfg.offerId
      ? offerId === String(pcfg.offerId) : null,
    topLevelKeys: safeResponseKeys(response),
    pixKeys: safeResponseKeys(pix)
  };
}
function caktoChargeFailure(reason, stage, source, cfg, sensitive, validation) {
  // HTTP 200 + ok:false: proxy/CDN não substitui o corpo e o cliente
  // consegue distinguir recusa da Cakto de falta de conexão.
  const body = { ok: false, reason, caktoStage: stage };
  const status = source && Number.isInteger(source.caktoStatus)
    ? source.caktoStatus
    : source && Number.isInteger(source.status) ? source.status : null;
  if (status != null) body.caktoStatus = status;
  let caktoError = null;
  if (source && source.data) {
    caktoError = sanitizeCaktoError(source.data, cfg, sensitive);
  } else if (source && source.caktoError) {
    caktoError = sanitizeCaktoError(source.caktoError, cfg, sensitive);
  }
  if (caktoError) body.caktoError = caktoError;
  if (validation) body.caktoValidation = validation;
  return { status: 200, body };
}
async function createCharge(store, body, cfg, client) {
  const packageId = resolvePackageId(body.packageId);
  if (!packageId) {
    return { status: 422, body: { ok: false, reason: 'pacote_invalido' } };
  }
  const pkg = PACKAGES[packageId];
  const pcfg = packageConfig(cfg, packageId);
  if (!validCallbackToken(body.callbackToken)) {
    return { status: 422, body: { ok: false, reason: 'callback_invalido' } };
  }
  const fingerprint = String(body.fingerprint || '').trim();
  if (fingerprint.length < 8 || fingerprint.length > 200) {
    return { status: 422, body: { ok: false, reason: 'fingerprint_invalido' } };
  }
  const checked = validatePayer(body.payer);
  if (!checked.ok) {
    return { status: 422, body: { ok: false, reason: 'pagador_invalido', errors: checked.errors } };
  }
  let intent;
  try {
    intent = createIntent(store, body.playerId, {
      callbackToken: body.callbackToken,
      intentId: body.intentId,
      packageId,
      source: 'cakto_api_pix'
    });
  } catch (err) {
    return { status: err.status || 400, body: { ok: false, reason: err.message } };
  }
  reconcileOrphanWebhooks(store, intent, cfg);
  expireIntentIfNeeded(intent);
  if (intent.status !== 'pending') {
    return { status: 409, body: { ok: false, reason: 'status_' + intent.status,
      intentId: intent.id, chargeStatus: intent.chargeStatus } };
  }
  const hash = payerHash(checked.payer, fingerprint);
  if (intent.payerHash && intent.payerHash !== hash) {
    return { status: 409, body: { ok: false, reason: 'pagador_diferente_para_intencao' } };
  }
  intent.payerHash = hash;
  if (intent.pixQrCode && intent.orderId) {
    return { status: 200, body: publicCharge(intent, true) };
  }
  const missing = missingPaymentConfig(cfg, packageId);
  if (missing.length) {
    return { status: 503, body: { ok: false, reason: 'payment_not_activated',
      packageId, missing, intentId: intent.id, status: intent.status } };
  }
  if (chargeLocks.has(intent.callbackToken)) return chargeLocks.get(intent.callbackToken);
  const operation = (async () => {
    const sensitive = [checked.payer.name, checked.payer.email,
      checked.payer.phone, checked.payer.docNumber, fingerprint,
      intent.callbackToken, intent.idempotencyKey];
    let result;
    try {
      result = await client.createPixCharge(intent, checked.payer, fingerprint);
    } catch (err) {
      const reason = err && (err.reason === 'cakto_oauth_falhou' ||
        err.reason === 'cakto_indisponivel') ? err.reason : 'cakto_indisponivel';
      const stage = err && (err.stage === 'oauth' || err.stage === 'payments')
        ? err.stage : 'payments';
      return caktoChargeFailure(reason, stage, err, cfg, sensitive);
    }
    const data = result.data || {};
    if (!result.ok) {
      return caktoChargeFailure(
        'cakto_recusou_cobranca', 'payments', result, cfg, sensitive);
    }
    const orderId = String(data.id || '');
    const qrCode = String((data.pix && data.pix.qrCode) || '');
    const expiresAt = (data.pix && data.pix.expirationDate) || null;
    const productId = String((data.product && data.product.id) || data.productId || '');
    const offerId = String((data.offer && data.offer.id) || data.offerId || '');
    const validation = caktoValidationDetail(data, cfg,
      { orderId, qrCode, productId, offerId }, packageId);
    if (!orderId || !qrCode || validation.packageAmountCents !== pkg.priceCents ||
        (pcfg.productId && productId && productId !== String(pcfg.productId)) ||
        (pcfg.offerId && offerId && offerId !== String(pcfg.offerId)) ||
        !['waiting_payment', 'pending'].includes(String(data.status))) {
      return caktoChargeFailure(
        'cakto_resposta_invalida', 'payments', result, cfg, sensitive,
        validation);
    }
    intent.orderId = orderId;
    intent.caktoAmountCents = validation.amountCents;
    intent.caktoBaseAmountCents = validation.baseAmountCents;
    intent.caktoOfferPriceCents = validation.offerPriceCents;
    intent.pixQrCode = qrCode;
    intent.pixExpiresAt = expiresAt;
    intent.chargeStatus = 'waiting_payment';
    intent.chargeCreatedAt = new Date().toISOString();
    intent.updatedAt = intent.chargeCreatedAt;
    return { status: 201, body: publicCharge(intent, false) };
  })();
  chargeLocks.set(intent.callbackToken, operation);
  try { return await operation; }
  finally { chargeLocks.delete(intent.callbackToken); }
}
async function refreshStatusFromOrder(store, intent, cfg, client) {
  if (!cfg.queryOrderOnStatus || !intent.orderId || intent.status !== 'pending') return;
  if (missingPaymentConfig(cfg, intent.packageId).length) return;
  const pcfg = packageConfig(cfg, intent.packageId);
  try {
    const result = await client.getOrder(intent.orderId);
    if (!result.ok) return;
    const data = result.data || {};
    const status = String(data.status || '');
    let event = null;
    if (['paid', 'approved'].includes(status)) event = 'purchase_approved';
    else if (['refunded', 'refund'].includes(status)) event = 'purchase_refunded';
    else if (status === 'chargeback') event = 'chargeback';
    else if (['expired', 'refused', 'canceled', 'cancelled'].includes(status)) {
      intent.status = status === 'expired' ? 'expired' : 'refused';
      intent.chargeStatus = intent.status;
      intent.updatedAt = new Date().toISOString();
      return;
    }
    if (event) {
      processWebhook(store, { event, data: {
        id: intent.orderId, status, amount: intent.priceCents / 100,
        baseAmount: intent.priceCents / 100,
        callback: intent.callbackToken,
        product: { id: pcfg.productId },
        offer: { id: pcfg.offerId, price: intent.priceCents / 100 }
      } }, cfg);
    }
  } catch (_) {}
}
function balanceFor(store, playerId) {
  return store.ledger.filter(e => e.playerId === String(playerId))
    .reduce((sum, e) => sum + (+e.diamonds || 0), 0);
}
function corsHeaders(cfg) {
  return {
    'access-control-allow-origin': (cfg && cfg.corsOrigin) || '*',
    'access-control-allow-methods': 'GET,POST,OPTIONS',
    'access-control-allow-headers': 'content-type,x-recarga-key',
    'vary': 'Origin'
  };
}
function sendJson(res, status, body, cfg) {
  const raw = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(raw),
    ...corsHeaders(cfg),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff'
  });
  res.end(raw);
}
const ADMIN_OFFERS_PAGE = `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>X1 ARENA TESTE — buscar offer ID</title>
<style>
  :root { color-scheme: dark; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; }
  body { margin: 0; background: #071426; color: #f4f7fb; }
  main { max-width: 760px; margin: 0 auto; padding: 32px 20px 48px; }
  h1 { font-size: 28px; margin: 0 0 10px; }
  p { color: #c7d3e6; line-height: 1.5; }
  label { display: block; font-weight: 700; margin: 24px 0 8px; }
  input { box-sizing: border-box; width: 100%; padding: 14px; border: 1px solid #35527a;
    border-radius: 10px; background: #101827; color: #fff; font-size: 16px; }
  button { margin-top: 14px; padding: 13px 18px; border: 0; border-radius: 10px;
    background: #087bff; color: #fff; font-size: 16px; font-weight: 800; cursor: pointer; }
  button:disabled { opacity: .55; cursor: wait; }
  #copy { background: #f5b832; color: #171106; }
  #status { min-height: 24px; font-weight: 700; white-space: pre-line;
    overflow-wrap: anywhere; }
  #result { display: none; margin-top: 24px; padding: 18px; border: 1px solid #35527a;
    border-radius: 14px; background: #0b1b33; }
  pre { overflow: auto; padding: 14px; border-radius: 10px; background: #050d1a;
    color: #d9e7ff; white-space: pre-wrap; overflow-wrap: anywhere; }
  .hint { font-size: 14px; }
</style>
</head>
<body>
<main>
  <h1>Buscar offer ID da Cakto</h1>
  <p>Digite a senha admin que você colocou em
    <strong>RECARGA_INTENT_CREATE_KEY</strong> na Guara. Ela é enviada somente
    para este servidor, não fica salva nesta página e não gera cobrança.</p>
  <form id="form" autocomplete="off">
    <label for="package">Pacote</label>
    <input id="package" name="package" type="text" list="packages"
      value="dia300" autocomplete="off" autocapitalize="none"
      spellcheck="false" required>
    <datalist id="packages">
      <option value="dia150">150 diamantes / R$ 5,00</option>
      <option value="dia300">300 diamantes / R$ 10,00</option>
    </datalist>
    <label for="key">Senha admin do servidor de teste</label>
    <input id="key" name="key" type="password" autocomplete="off"
      autocapitalize="none" spellcheck="false" required>
    <button id="search" type="submit">Buscar oferta</button>
  </form>
  <p id="status" role="status" aria-live="polite"></p>
  <section id="result" aria-live="polite">
    <label for="offerId">Offer ID recomendado</label>
    <input id="offerId" type="text" readonly>
    <button id="copy" type="button">Copiar offer ID</button>
    <p class="hint">Depois cole esse valor em
      <strong id="envName">CAKTO_OFFER_ID_DIA300</strong> nas variáveis da Guara.</p>
    <h2>Ofertas encontradas</h2>
    <pre id="offers"></pre>
  </section>
</main>
<script>
(function () {
  var form = document.getElementById('form');
  var packageInput = document.getElementById('package');
  var envName = document.getElementById('envName');
  var keyInput = document.getElementById('key');
  var searchButton = document.getElementById('search');
  var status = document.getElementById('status');
  var result = document.getElementById('result');
  var offerInput = document.getElementById('offerId');
  var offersBox = document.getElementById('offers');
  var copyButton = document.getElementById('copy');

  form.addEventListener('submit', async function (event) {
    event.preventDefault();
    var key = keyInput.value;
    if (!key) return;
    var pkg = packageInput.value === 'dia150' ? 'dia150' : 'dia300';
    envName.textContent = pkg === 'dia150'
      ? 'CAKTO_OFFER_ID_DIA150' : 'CAKTO_OFFER_ID_DIA300';
    searchButton.disabled = true;
    status.textContent = 'Buscando ofertas na Cakto...';
    result.style.display = 'none';
    try {
      var response = await fetch('/admin/cakto/offers' +
        '?package=' + encodeURIComponent(pkg), {
        method: 'GET',
        headers: { 'x-recarga-key': key },
        cache: 'no-store',
        credentials: 'omit',
        referrerPolicy: 'no-referrer'
      });
      var data = await response.json().catch(function () { return {}; });
      if (!response.ok || !data.ok) {
        if (response.status === 401 && data.reason === 'nao_autorizado') {
          status.textContent = 'Senha admin incorreta. Confira a senha colocada na Guara.';
        } else {
          var lines = ['Não consegui buscar as ofertas agora.'];
          if (data.reason) lines.push('Motivo: ' + data.reason);
          if (data.caktoStage) lines.push('Etapa Cakto: ' + data.caktoStage);
          if (data.caktoStatus) lines.push('Status Cakto: ' + data.caktoStatus);
          var caktoError = data.caktoError || {};
          if (caktoError.code) lines.push('Código Cakto: ' + caktoError.code);
          if (caktoError.message) {
            lines.push('Mensagem Cakto: ' + caktoError.message);
          }
          if (Array.isArray(data.missing) && data.missing.length) {
            lines.push('Faltando: ' + data.missing.join(', '));
          }
          status.textContent = lines.join('\\n');
        }
        return;
      }
      offerInput.value = data.recommendedOfferId || '';
      offersBox.textContent = JSON.stringify(data.offers || [], null, 2);
      result.style.display = 'block';
      status.textContent = data.recommendedOfferId
        ? 'Oferta encontrada. Copie o offer ID recomendado.'
        : 'Ofertas encontradas, mas nenhuma foi recomendada automaticamente.';
      copyButton.disabled = !data.recommendedOfferId;
    } catch (error) {
      status.textContent = 'Falha de conexão com o servidor de teste.';
    } finally {
      keyInput.value = '';
      searchButton.disabled = false;
    }
  });

  copyButton.addEventListener('click', async function () {
    if (!offerInput.value) return;
    try {
      await navigator.clipboard.writeText(offerInput.value);
      status.textContent = 'Offer ID copiado.';
    } catch (error) {
      offerInput.focus();
      offerInput.select();
      status.textContent = 'Selecione o offer ID e copie manualmente.';
    }
  });
})();
</script>
</body>
</html>`;
function sendAdminOffersPage(res) {
  res.writeHead(200, {
    'content-type': 'text/html; charset=utf-8',
    'content-length': Buffer.byteLength(ADMIN_OFFERS_PAGE),
    'cache-control': 'no-store, no-cache, must-revalidate, private',
    pragma: 'no-cache',
    expires: '0',
    'content-security-policy': "default-src 'none'; script-src 'unsafe-inline'; " +
      "style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; " +
      "form-action 'none'; frame-ancestors 'none'",
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'referrer-policy': 'no-referrer',
    'permissions-policy': 'camera=(), microphone=(), geolocation=()'
  });
  res.end(ADMIN_OFFERS_PAGE);
}
function clientIp(req, cfg) {
  if (cfg && cfg.trustProxy) {
    const forwarded = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    if (forwarded) return forwarded;
  }
  return req.socket && req.socket.remoteAddress || 'unknown';
}
function hasCreateKey(req, cfg) {
  return Boolean(cfg.intentCreateKey) &&
    timingSafeEqual(req.headers['x-recarga-key'], cfg.intentCreateKey);
}
function createRateLimiter(limit, windowMs) {
  const buckets = new Map();
  return function allow(key, now = Date.now()) {
    const bucket = (buckets.get(key) || []).filter(t => now - t < windowMs);
    if (bucket.length >= limit) {
      buckets.set(key, bucket);
      return false;
    }
    bucket.push(now);
    buckets.set(key, bucket);
    return true;
  };
}
function routeLabel(method, pathname) {
  if (pathname.startsWith('/recarga/status/')) return method + ' /recarga/status/:callback';
  if (pathname.startsWith('/pushinpay/status/')) return method + ' /pushinpay/status/:callback';
  const known = ['/', '/health', '/recarga/charges', '/recarga/intents',
    '/admin/offers-page', '/admin/cakto/offers', '/webhooks/cakto',
    '/pushinpay/charges', '/webhooks/pushinpay'];
  return method + ' ' + (known.includes(pathname) ? pathname : '/desconhecida');
}
function createServer(cfg = configFromEnv()) {
  const store = loadStore(cfg.storeFile);
  const client = createCaktoClient(cfg);
  const pushinCfg = cfg.pushinpay || pushin.pushinConfigFromEnv({});
  if (cfg.fetchImpl) pushinCfg.fetchImpl = cfg.fetchImpl;
  const pushinStore = pushin.loadPushinStore(pushinCfg.storeFile);
  const pushinClient = pushin.createPushinClient(pushinCfg);
  const chargeLimiter = createRateLimiter(10, 60 * 1000);
  const statusLimiter = createRateLimiter(180, 60 * 1000);
  const adminLimiter = createRateLimiter(20, 5 * 60 * 1000);
  const server = http.createServer((req, res) => {
    const started = Date.now();
    const url = new URL(req.url, 'http://localhost');
    let raw = '';
    let tooLarge = false;
    req.on('data', c => {
      raw += c;
      if (raw.length > 1024 * 1024) { tooLarge = true; req.destroy(); }
    });
    req.on('end', async () => {
      let status = 500;
      try {
        if (tooLarge) {
          status = 413;
          return sendJson(res, status, { ok: false, reason: 'payload_grande' }, cfg);
        }
        if (req.method === 'OPTIONS') {
          status = 204;
          res.writeHead(204, {
            ...corsHeaders(cfg),
            'access-control-max-age': '86400'
          });
          return res.end();
        }
        if (req.method === 'GET' && (url.pathname === '/health' || url.pathname === '/')) {
          const missing = missingPaymentConfig(cfg);
          status = 200;
          return sendJson(res, status, { ok: true,
            paymentActivated: missing.length === 0, missing,
            packages: packagesHealth(cfg),
            mode: missing.length ? 'payment_not_activated' : 'cakto_api_pix',
            pushinpay: { configured: pushin.missingPushinConfig(pushinCfg).length === 0,
              missing: pushin.missingPushinConfig(pushinCfg),
              packages: Object.values(pushin.PUSHIN_PACKAGES) },
            adminDiagnosticConfigured: Boolean(cfg.intentCreateKey),
            requireCreateKey: Boolean(cfg.requireCreateKey),
            ...storeStatus(cfg.storeFile) }, cfg);
        }
        if (req.method === 'POST' && url.pathname === '/recarga/charges') {
          if (cfg.requireCreateKey && !hasCreateKey(req, cfg)) {
            status = 401;
            return sendJson(res, status, { ok: false, reason: 'nao_autorizado' }, cfg);
          }
          const ip = clientIp(req, cfg);
          if (!chargeLimiter(ip)) {
            status = 429;
            return sendJson(res, status, { ok: false, reason: 'rate_limit' }, cfg);
          }
          const body = JSON.parse(raw || '{}');
          const result = await createCharge(store, body, cfg, client);
          if (result.status < 500) saveStore(cfg.storeFile, store);
          status = result.status;
          return sendJson(res, status, result.body, cfg);
        }
        if (req.method === 'POST' && url.pathname === '/recarga/intents') {
          if (cfg.intentCreateKey && !hasCreateKey(req, cfg)) {
            status = 401;
            return sendJson(res, status, { ok: false, reason: 'nao_autorizado' }, cfg);
          }
          const body = JSON.parse(raw || '{}');
          if (body.callbackToken) {
            const result = registerClientIntent(store, body, cfg);
            if (result.status < 300) saveStore(cfg.storeFile, store);
            status = result.status;
            return sendJson(res, status, result.body, cfg);
          }
          const packageId = resolvePackageId(body.packageId);
          if (!packageId) {
            status = 422;
            return sendJson(res, status, { ok: false, reason: 'pacote_invalido' }, cfg);
          }
          const intent = createIntent(store, body.playerId, { packageId });
          saveStore(cfg.storeFile, store);
          status = 201;
          return sendJson(res, status, { ok: true, intentId: intent.id,
            callbackToken: intent.callbackToken, packageId: intent.packageId,
            diamonds: intent.diamonds, priceCents: intent.priceCents,
            checkoutUrl: checkoutUrl(
              packageConfig(cfg, intent.packageId).checkoutUrl,
              intent.callbackToken) });
        }
        if (req.method === 'GET' && url.pathname === '/admin/offers-page') {
          status = 200;
          return sendAdminOffersPage(res);
        }
        if (req.method === 'GET' && url.pathname === '/admin/cakto/offers') {
          if (!adminLimiter(clientIp(req, cfg))) {
            status = 429;
            return sendJson(res, status, { ok: false, reason: 'rate_limit' }, cfg);
          }
          if (!cfg.intentCreateKey) {
            // Mesmo relatório diagnóstico: 200 + ok:false preserva o JSON
            // através de proxies que trocam corpos de erro 5xx.
            status = 200;
            return sendJson(res, status, { ok: false,
              reason: 'admin_nao_configurado',
              missing: ['RECARGA_INTENT_CREATE_KEY'] }, cfg);
          }
          if (!hasCreateKey(req, cfg)) {
            status = 401;
            return sendJson(res, status, { ok: false, reason: 'nao_autorizado' }, cfg);
          }
          const packageId = resolvePackageId(url.searchParams.get('package'));
          if (!packageId) {
            status = 422;
            return sendJson(res, status,
              { ok: false, reason: 'pacote_invalido' }, cfg);
          }
          const result = await diagnoseOffers(cfg, client, packageId);
          status = result.status;
          return sendJson(res, status, result.body, cfg);
        }
        const statusMatch = url.pathname.match(/^\/recarga\/status\/(.+)$/);
        if (req.method === 'GET' && statusMatch) {
          const callback = decodeURIComponent(statusMatch[1]);
          const ip = clientIp(req, cfg);
          if (!statusLimiter(ip + ':' + callback)) {
            status = 429;
            return sendJson(res, status, { ok: false, reason: 'rate_limit' }, cfg);
          }
          const intent = store.intents.find(i => i.callbackToken === callback);
          if (!intent) {
            status = 404;
            return sendJson(res, status, { ok: false, reason: 'nao_encontrado' }, cfg);
          }
          await refreshStatusFromOrder(store, intent, cfg, client);
          expireIntentIfNeeded(intent);
          saveStore(cfg.storeFile, store);
          status = 200;
          return sendJson(res, status, { ok: true, status: intent.status,
            chargeStatus: intent.chargeStatus, orderId: intent.orderId,
            packageId: intent.packageId, priceCents: intent.priceCents,
            finalAmountCents: intent.caktoAmountCents ?? intent.priceCents,
            diamonds: intent.diamonds, balance: balanceFor(store, intent.playerId),
            pixExpiresAt: intent.pixExpiresAt });
        }
        if (req.method === 'POST' && url.pathname === '/webhooks/cakto') {
          const verified = verifySignature(raw, req.headers, cfg.webhookSecret);
          if (!verified.ok) {
            status = 401;
            return sendJson(res, status, { ok: false, reason: verified.reason }, cfg);
          }
          const result = processWebhook(store, JSON.parse(raw || '{}'), cfg);
          if (result.status < 300) saveStore(cfg.storeFile, store);
          status = result.status;
          return sendJson(res, status, result.body, cfg);
        }
        if (req.method === 'POST' && url.pathname === '/pushinpay/charges') {
          if (cfg.requireCreateKey && !hasCreateKey(req, cfg)) {
            status = 401;
            return sendJson(res, status, { ok: false, reason: 'nao_autorizado' }, cfg);
          }
          if (!chargeLimiter(clientIp(req, cfg))) {
            status = 429;
            return sendJson(res, status, { ok: false, reason: 'rate_limit' }, cfg);
          }
          const body = JSON.parse(raw || '{}');
          const result = await pushin.createPushinCharge(
            pushinStore, body, pushinCfg, pushinClient);
          if (result.status < 500) pushin.savePushinStore(pushinCfg.storeFile, pushinStore);
          status = result.status;
          return sendJson(res, status, result.body, cfg);
        }
        const pushinStatusMatch = url.pathname.match(/^\/pushinpay\/status\/(.+)$/);
        if (req.method === 'GET' && pushinStatusMatch) {
          const callback = decodeURIComponent(pushinStatusMatch[1]);
          if (!statusLimiter(clientIp(req, cfg) + ':pushin:' + callback)) {
            status = 429;
            return sendJson(res, status, { ok: false, reason: 'rate_limit' }, cfg);
          }
          const result = await pushin.pushinStatus(pushinStore, callback,
            pushinCfg, pushinClient, url.searchParams.get('refresh') === '1');
          if (result.status < 300) pushin.savePushinStore(pushinCfg.storeFile, pushinStore);
          status = result.status;
          return sendJson(res, status, result.body, cfg);
        }
        if (req.method === 'POST' && url.pathname === '/webhooks/pushinpay') {
          const result = pushin.processPushinWebhook(
            pushinStore, JSON.parse(raw || '{}'), req.headers, pushinCfg);
          if (result.status < 300) pushin.savePushinStore(pushinCfg.storeFile, pushinStore);
          status = result.status;
          return sendJson(res, status, result.body, cfg);
        }
        status = 404;
        return sendJson(res, status, { ok: false, reason: 'rota_nao_encontrada' }, cfg);
      } catch (err) {
        status = err && err.status ? err.status : 400;
        const safeReasons = ['playerId_obrigatorio', 'callback_invalido',
          'callback_em_uso', 'intencao_duplicada', 'pacote_invalido',
          'store_corrompido', 'store_indisponivel'];
        const reason = err && safeReasons.includes(err.message)
          ? err.message : 'requisicao_invalida';
        if (reason.startsWith('store_')) status = 503;
        return sendJson(res, status, { ok: false, reason }, cfg);
      } finally {
        if (typeof cfg.logger === 'function') {
          cfg.logger({ route: routeLabel(req.method, url.pathname), status,
            durationMs: Date.now() - started });
        }
      }
    });
  });
  server.recargaStore = store;
  server.caktoClient = client;
  server.pushinStore = pushinStore;
  return server;
}
if (require.main === module) {
  const cfg = configFromEnv();
  cfg.logger = entry => console.log(entry.route, entry.status, entry.durationMs + 'ms');
  const server = createServer(cfg);
  server.listen(cfg.port, cfg.host, () => {
    const missing = missingPaymentConfig(cfg);
    console.log('Recarga TESTE separada ouvindo na porta ' + cfg.port);
    console.log(missing.length
      ? 'Pagamento ainda não ativado; faltam: ' + missing.join(', ')
      : 'API Pix Cakto configurada por ambiente.');
  });
  for (const signal of ['SIGTERM', 'SIGINT']) {
    process.on(signal, () => server.close(() => process.exit(0)));
  }
}
module.exports = { PACKAGE, PACKAGES, packageById, resolvePackageId,
  packageConfig, packagesHealth, configFromEnv, emptyStore, loadStore,
  saveStore, storeStatus, createIntent, registerClientIntent,
  processWebhook, reconcileOrphanWebhooks, validCallbackToken, validatePayer,
  missingPaymentConfig, createCaktoClient, createCharge, diagnoseOffers,
  sanitizeOffer, sanitizeCaktoError, expireIntentIfNeeded, ADMIN_OFFERS_PAGE,
  verifySignature, caktoAmounts, balanceFor, checkoutUrl, createServer,
  pushin };
