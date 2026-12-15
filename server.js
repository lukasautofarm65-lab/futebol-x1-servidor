'use strict';
/* Servidor SEPARADO da recarga X1 ARENA TESTE: Pix PushinPay dentro do
   jogo. Não é o servidor principal e não toca no jogo oficial.
   Pacotes: teste10 = TESTE 10/R$1,00; dia150 = 150/R$7,50; dia300 = 300/R$15,00.
   Segredos só por variável de ambiente (PUSHINPAY_TOKEN,
   PUSHINPAY_WEBHOOK_TOKEN); nunca no cliente nem no chat. */
const http = require('http');
const pushin = require('./pushinpay');

function configFromEnv(env = process.env) {
  const rawPort = Number(env.PORT || 8787);
  return {
    port: Number.isInteger(rawPort) && rawPort > 0 && rawPort < 65536 ? rawPort : 8787,
    host: env.HOST || '0.0.0.0',
    trustProxy: env.RECARGA_TRUST_PROXY === 'true',
    corsOrigin: env.RECARGA_CORS_ORIGIN || '*',
    intentCreateKey: env.RECARGA_INTENT_CREATE_KEY || '',
    requireCreateKey: env.RECARGA_REQUIRE_CREATE_KEY === 'true',
    pushinpay: pushin.pushinConfigFromEnv(env),
    fetchImpl: null,
    logger: null
  };
}
function corsHeaders(cfg) {
  return {
    'access-control-allow-origin': cfg.corsOrigin || '*',
    'access-control-allow-methods': 'GET,POST,OPTIONS',
    'access-control-allow-headers': 'content-type,x-recarga-key',
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store'
  };
}
function sendJson(res, status, body, cfg) {
  res.writeHead(status, corsHeaders(cfg));
  res.end(JSON.stringify(body));
}
function clientIp(req, cfg) {
  if (cfg.trustProxy && req.headers['x-forwarded-for']) {
    return String(req.headers['x-forwarded-for']).split(',')[0].trim();
  }
  return req.socket.remoteAddress || 'desconhecido';
}
function timingSafeEqual(a, b) {
  const crypto = require('crypto');
  const x = Buffer.from(String(a || '')), y = Buffer.from(String(b || ''));
  return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y);
}
function hasCreateKey(req, cfg) {
  return timingSafeEqual(req.headers['x-recarga-key'], cfg.intentCreateKey);
}
function createRateLimiter(limit, windowMs) {
  const buckets = new Map();
  return function allow(key, now = Date.now()) {
    const bucket = (buckets.get(key) || []).filter(t => now - t < windowMs);
    if (bucket.length >= limit) { buckets.set(key, bucket); return false; }
    bucket.push(now);
    buckets.set(key, bucket);
    return true;
  };
}
function routeLabel(method, pathname) {
  if (pathname.startsWith('/pushinpay/status/')) {
    return method + ' /pushinpay/status/:callback';
  }
  const known = ['/', '/health', '/pushinpay/charges', '/webhooks/pushinpay'];
  return method + ' ' + (known.includes(pathname) ? pathname : '/desconhecida');
}
function createServer(cfg = configFromEnv()) {
  const pushinCfg = cfg.pushinpay || pushin.pushinConfigFromEnv({});
  if (cfg.fetchImpl) pushinCfg.fetchImpl = cfg.fetchImpl;
  const store = pushin.loadPushinStore(pushinCfg.storeFile);
  const client = pushin.createPushinClient(pushinCfg);
  const chargeLimiter = createRateLimiter(10, 60 * 1000);
  const statusLimiter = createRateLimiter(180, 60 * 1000);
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
          res.writeHead(204, { ...corsHeaders(cfg),
            'access-control-max-age': '86400' });
          return res.end();
        }
        if (req.method === 'GET' && (url.pathname === '/health' || url.pathname === '/')) {
          const missing = pushin.missingPushinConfig(pushinCfg);
          status = 200;
          return sendJson(res, status, { ok: true, provider: 'pushinpay',
            paymentActivated: missing.length === 0, missing,
            mode: missing.length ? 'payment_not_activated' : 'pushinpay_api_pix',
            packages: Object.values(pushin.PUSHIN_PACKAGES).map(pkg => ({
              id: pkg.id, diamonds: pkg.diamonds, priceCents: pkg.priceCents,
              configured: missing.length === 0 })),
            pushinpay: { configured: missing.length === 0, missing,
              packages: Object.values(pushin.PUSHIN_PACKAGES) },
            requireCreateKey: Boolean(cfg.requireCreateKey) }, cfg);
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
          const result = await pushin.createPushinCharge(store, body, pushinCfg, client);
          if (result.status < 500) pushin.savePushinStore(pushinCfg.storeFile, store);
          status = result.status;
          return sendJson(res, status, result.body, cfg);
        }
        const statusMatch = url.pathname.match(/^\/pushinpay\/status\/(.+)$/);
        if (req.method === 'GET' && statusMatch) {
          const callback = decodeURIComponent(statusMatch[1]);
          if (!statusLimiter(clientIp(req, cfg) + ':' + callback)) {
            status = 429;
            return sendJson(res, status, { ok: false, reason: 'rate_limit' }, cfg);
          }
          const result = await pushin.pushinStatus(store, callback, pushinCfg,
            client, url.searchParams.get('refresh') === '1');
          if (result.status < 300) pushin.savePushinStore(pushinCfg.storeFile, store);
          status = result.status;
          return sendJson(res, status, result.body, cfg);
        }
        if (req.method === 'POST' && url.pathname === '/webhooks/pushinpay') {
          const result = pushin.processPushinWebhook(
            store, JSON.parse(raw || '{}'), req.headers, pushinCfg);
          if (result.status < 300) pushin.savePushinStore(pushinCfg.storeFile, store);
          status = result.status;
          return sendJson(res, status, result.body, cfg);
        }
        status = 404;
        return sendJson(res, status, { ok: false, reason: 'rota_nao_encontrada' }, cfg);
      } catch (err) {
        status = 400;
        const reason = err && ['store_corrompido', 'store_indisponivel']
          .includes(err.message) ? err.message : 'requisicao_invalida';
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
  server.pushinStore = store;
  return server;
}
if (require.main === module) {
  const cfg = configFromEnv();
  cfg.logger = entry => console.log(entry.route, entry.status, entry.durationMs + 'ms');
  const server = createServer(cfg);
  server.listen(cfg.port, cfg.host, () => {
    const missing = pushin.missingPushinConfig(cfg.pushinpay);
    console.log('Recarga TESTE PushinPay ouvindo na porta ' + cfg.port);
    console.log(missing.length
      ? 'Pagamento ainda não ativado; faltam: ' + missing.join(', ')
      : 'API Pix PushinPay configurada por ambiente.');
  });
  for (const signal of ['SIGTERM', 'SIGINT']) {
    process.on(signal, () => server.close(() => process.exit(0)));
  }
}
module.exports = { configFromEnv, createServer, pushin };
