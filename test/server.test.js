'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Server = require('../server');

let n = 0;
function ok(cond, msg) { assert(cond, msg); n++; console.log('ok', n, '-', msg); }
const payer = { name: 'Maria Silva', email: 'maria@example.com',
  phone: '(11) 99999-9999', cpf: '529.982.247-25' };
const pixText = '00020101021226880014br.gov.bcb.pix2556pix.example/cob/mock520400005303986540510.005802BR5913X1 ARENA TESTE6009SAO PAULO62070503***6304ABCD';

async function withServer(cfg, fn) {
  const server = Server.createServer(cfg);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try { return await fn('http://127.0.0.1:' + server.address().port, server); }
  finally { await new Promise(resolve => server.close(resolve)); }
}

(async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'x1-recarga-deploy-'));
  try {
    const incomplete = Server.configFromEnv({
      PORT: '8787', RECARGA_STORE_FILE: path.join(tmp, 'incomplete.json')
    });
    ok(incomplete.port === 8787 && incomplete.host === '0.0.0.0',
      'PORT/HOST de deploy lidos do ambiente');
    ok(Server.configFromEnv({ PORT: 'abc' }).port === 8787,
      'PORT inválida cai para padrão seguro');
    ok(!Object.prototype.hasOwnProperty.call(
        Server.configFromEnv({ CAKTO_OAUTH_SCOPES: 'payments offers' }),
        'oauthScopes'),
      'CAKTO_OAUTH_SCOPES legado é ignorado na configuração');

    await withServer({ ...incomplete, logger: () => {} }, async base => {
      const res = await fetch(base + '/health');
      const health = await res.json();
      ok(res.status === 200 && health.ok === true &&
        health.paymentActivated === false &&
        health.missing.includes('CAKTO_CLIENT_ID') &&
        health.missing.includes('CAKTO_OFFER_ID_DIA300') &&
        health.adminDiagnosticConfigured === false,
        'health incompleto lista faltantes sem valores secretos');
      ok(!JSON.stringify(health).includes('client-secret'),
        'health não expõe secret');
      const admin = await fetch(base + '/admin/cakto/offers');
      const adminBody = await admin.json();
      ok(admin.status === 200 && adminBody.ok === false &&
        adminBody.reason === 'admin_nao_configurado' &&
        adminBody.missing.join(',') === 'RECARGA_INTENT_CREATE_KEY',
        'diagnóstico admin sem chave responde HTTP 200 ok:false com missing');
    });

    const calls = [];
    const cfg = {
      ...incomplete,
      clientId: 'client-id-ficticio',
      clientSecret: 'client-secret-ficticio',
      webhookSecret: 'webhook-secret-ficticio',
      productId: 'prod1',
      offerId: '',
      intentCreateKey: 'admin-key-ficticia',
      requireCreateKey: true,
      corsOrigin: 'https://teste.example',
      storeFile: path.join(tmp, 'store.json'),
      logger: () => {}
    };
    cfg.fetchImpl = async (url, options) => {
      calls.push({ url, options });
      if (url.endsWith('/public_api/token/')) {
        return { ok: true, status: 200, text: async () => JSON.stringify({
          access_token: 'token-ficticio', expires_in: 36000 }) };
      }
      if (url.includes('/public_api/offers/?')) {
        return { ok: true, status: 200, text: async () => JSON.stringify({
          results: [
            { id: 'offer-main', name: 'Oferta Principal', price: 10,
              currency: 'BRL', status: 'active', default: true,
              product: 'prod1', type: 'unique', secretField: 'nao-vazar' },
            { id: 'offer-outra', name: 'Outra', price: 20,
              currency: 'BRL', status: 'active', default: false,
              product: 'prod1', type: 'unique' }
          ] }) };
      }
      if (url.endsWith('/public_api/payments/')) {
        return { ok: true, status: 201, text: async () => JSON.stringify({
          id: 'order-1', status: 'waiting_payment', amount: '10.00',
          product: { id: 'prod1' }, offer: { id: 'offer-main', price: 10 },
          pix: { qrCode: pixText,
            expirationDate: new Date(Date.now() + 900000).toISOString() } }) };
      }
      return { ok: false, status: 404, text: async () => '{}' };
    };

    const diag = await Server.diagnoseOffers(cfg, Server.createCaktoClient(cfg));
    ok(diag.status === 200 && diag.body.recommendedOfferId === 'offer-main' &&
      diag.body.offers.length === 2,
      'diagnóstico descobre offer ID recomendado sem gerar cobrança');
    ok(!JSON.stringify(diag.body).includes('client-secret-ficticio') &&
      !JSON.stringify(diag.body).includes('nao-vazar') &&
      !JSON.stringify(diag.body).includes('token-ficticio'),
      'diagnóstico sanitiza secret/token/campos extras');
    const tokenCall = calls.find(c => c.url.endsWith('/public_api/token/'));
    const tokenBody = new URLSearchParams(tokenCall.options.body);
    ok(tokenCall.options.method === 'POST' &&
      tokenCall.options.headers['content-type'] ===
        'application/x-www-form-urlencoded' &&
      tokenCall.options.body ===
        'client_id=client-id-ficticio&client_secret=client-secret-ficticio' &&
      [...tokenBody.keys()].join(',') === 'client_id,client_secret' &&
      !tokenBody.has('grant_type') && !tokenBody.has('scope'),
      'OAuth Cakto envia corpo exato só com client_id/client_secret');
    const offerCall = calls.find(c => c.url.includes('/public_api/offers/?'));
    ok(offerCall.url.includes('product=prod1') &&
      offerCall.url.includes('status=active') &&
      offerCall.options.method === 'GET',
      'diagnóstico consulta ofertas ativas do produto via GET');

    async function diagnoseScenario(fetchImpl) {
      const scenarioCfg = { ...cfg, offerId: '', fetchImpl };
      return Server.diagnoseOffers(
        scenarioCfg, Server.createCaktoClient(scenarioCfg));
    }
    const mockResponse = (status, data) => ({
      ok: status >= 200 && status < 300,
      status,
      text: async () => JSON.stringify(data)
    });
    for (const oauthStatus of [400, 401]) {
      const oauthDiag = await diagnoseScenario(async url => {
        assert(url.endsWith('/public_api/token/'));
        return mockResponse(oauthStatus, {
          error: 'invalid_client',
          error_description: 'Credencial recusada client-secret-ficticio ' +
            'Bearer token-que-nao-pode-vazar CPF 529.982.247-25 ' +
            'maria@example.com ' + 'x'.repeat(400),
          access_token: 'token-extra-nao-vazar',
          client_secret: 'client-secret-ficticio',
          headers: { authorization: 'Bearer token-header-nao-vazar' }
        });
      });
      const oauthJson = JSON.stringify(oauthDiag.body);
      ok(oauthDiag.status === 200 && oauthDiag.body.ok === false &&
        oauthDiag.body.reason === 'cakto_oauth_falhou' &&
        oauthDiag.body.caktoStage === 'oauth' &&
        oauthDiag.body.caktoStatus === oauthStatus &&
        oauthDiag.body.caktoError.code === 'invalid_client' &&
        oauthDiag.body.caktoError.message.includes('Credencial recusada') &&
        oauthDiag.body.caktoError.message.length <= 240,
        'diagnóstico distingue OAuth ' + oauthStatus + ' com código/mensagem');
      ok(!oauthJson.includes('client-secret-ficticio') &&
        !oauthJson.includes('token-que-nao-pode-vazar') &&
        !oauthJson.includes('token-extra-nao-vazar') &&
        !oauthJson.includes('token-header-nao-vazar') &&
        !oauthJson.includes('529.982.247-25') &&
        !oauthJson.includes('52998224725') &&
        !oauthJson.includes('maria@example.com'),
        'erro OAuth sanitiza secret/token/CPF/e-mail e trunca mensagem');
    }

    const offerErrorCases = [
      [403, { detail: 'Sem permissão para ofertas admin-key-ficticia' },
        null, 'Sem permissão para ofertas'],
      [404, { code: 'product_not_found', message: 'Produto não encontrado' },
        'product_not_found', 'Produto não encontrado'],
      [422, { error: { code: 'invalid_product',
        message: 'Produto inválido para consulta',
        secret: 'client-secret-ficticio' } },
        'invalid_product', 'Produto inválido para consulta'],
      [429, { code: 'rate_limited', message: 'Muitas consultas' },
        'rate_limited', 'Muitas consultas']
    ];
    for (const [offerStatus, errorData, expectedCode, expectedMessage]
        of offerErrorCases) {
      const offerDiag = await diagnoseScenario(async url => {
        if (url.endsWith('/public_api/token/')) {
          return mockResponse(200, {
            access_token: 'token-ficticio', expires_in: 36000 });
        }
        assert(url.includes('/public_api/offers/?'));
        return mockResponse(offerStatus, errorData);
      });
      const offerJson = JSON.stringify(offerDiag.body);
      ok(offerDiag.status === 200 && offerDiag.body.ok === false &&
        offerDiag.body.reason === 'cakto_recusou_consulta_ofertas' &&
        offerDiag.body.caktoStage === 'offers' &&
        offerDiag.body.caktoStatus === offerStatus &&
        offerDiag.body.caktoError.code === expectedCode &&
        offerDiag.body.caktoError.message.includes(expectedMessage),
        'diagnóstico distingue ofertas ' + offerStatus + ' com código/mensagem');
      ok(!offerJson.includes('client-secret-ficticio') &&
        !offerJson.includes('admin-key-ficticia') &&
        !offerJson.includes('token-ficticio'),
        'erro de ofertas ' + offerStatus + ' não vaza secret/senha/token');
    }

    const oauthNetworkDiag = await diagnoseScenario(async () => {
      throw new Error('rede caiu com client-secret-ficticio');
    });
    ok(oauthNetworkDiag.status === 200 && oauthNetworkDiag.body.ok === false &&
      oauthNetworkDiag.body.reason === 'cakto_indisponivel' &&
      oauthNetworkDiag.body.caktoStage === 'oauth' &&
      !JSON.stringify(oauthNetworkDiag.body).includes('client-secret-ficticio'),
      'falha de rede no OAuth vira indisponível sanitizado');
    const offersNetworkDiag = await diagnoseScenario(async url => {
      if (url.endsWith('/public_api/token/')) {
        return mockResponse(200, {
          access_token: 'token-ficticio', expires_in: 36000 });
      }
      throw new Error('rede caiu com token-ficticio');
    });
    ok(offersNetworkDiag.status === 200 && offersNetworkDiag.body.ok === false &&
      offersNetworkDiag.body.reason === 'cakto_indisponivel' &&
      offersNetworkDiag.body.caktoStage === 'offers' &&
      !JSON.stringify(offersNetworkDiag.body).includes('token-ficticio'),
      'falha de rede nas ofertas vira indisponível sanitizado');
    const missingConfigDiag = await Server.diagnoseOffers(
      { ...cfg, clientId: '', clientSecret: '', productId: '' },
      { listOffers: async () => { throw new Error('não deve consultar'); } });
    ok(missingConfigDiag.status === 200 &&
      missingConfigDiag.body.ok === false &&
      missingConfigDiag.body.reason === 'diagnostico_nao_configurado' &&
      missingConfigDiag.body.missing.join(',') ===
        'CAKTO_CLIENT_ID,CAKTO_CLIENT_SECRET,CAKTO_PRODUCT_ID',
      'diagnóstico sem config responde HTTP 200 ok:false com missing');
    const sanitizedDirect = Server.sanitizeCaktoError({
      code: 'erro seguro',
      detail: 'Falha token=abc123 client_secret=xyz 52998224725 ' +
        'a'.repeat(300),
      arbitrary: 'nao-capturar'
    }, cfg);
    ok(sanitizedDirect.code === null &&
      sanitizedDirect.message.length <= 240 &&
      !JSON.stringify(sanitizedDirect).includes('abc123') &&
      !JSON.stringify(sanitizedDirect).includes('xyz') &&
      !JSON.stringify(sanitizedDirect).includes('52998224725') &&
      !JSON.stringify(sanitizedDirect).includes('nao-capturar'),
      'sanitização captura só campos seguros e redige/trunca valores');

    cfg.offerId = 'offer-main';
    const logs = [];
    cfg.logger = entry => logs.push(entry);
    await withServer(cfg, async base => {
      const health = await fetch(base + '/health').then(r => r.json());
      ok(health.paymentActivated === true && health.missing.length === 0 &&
        health.adminDiagnosticConfigured === true &&
        health.requireCreateKey === true,
        'health completo fictício indica ativado sem expor valores');

      const noKey = await fetch(base + '/admin/cakto/offers');
      ok(noKey.status === 401, 'diagnóstico exige chave admin');
      const withKey = await fetch(base + '/admin/cakto/offers', {
        headers: { 'x-recarga-key': 'admin-key-ficticia' }
      });
      const diagBody = await withKey.json();
      ok(withKey.status === 200 && diagBody.configuredOfferMatches === true,
        'diagnóstico protegido confirma oferta configurada');
      ok(withKey.headers.get('access-control-allow-origin') ===
        'https://teste.example', 'CORS usa origem configurada');

      const pageRes = await fetch(base + '/admin/offers-page');
      const page = await pageRes.text();
      ok(pageRes.status === 200 &&
        pageRes.headers.get('content-type').includes('text/html') &&
        page.includes('type="password"') &&
        page.includes('Buscar oferta') &&
        page.includes("fetch('/admin/cakto/offers'") &&
        page.includes("'x-recarga-key': key") &&
        page.includes('recommendedOfferId') &&
        page.includes('Copiar offer ID') &&
        page.includes("data.reason === 'nao_autorizado'") &&
        page.includes("'Motivo: ' + data.reason") &&
        page.includes("'Etapa Cakto: ' + data.caktoStage") &&
        page.includes("'Status Cakto: ' + data.caktoStatus") &&
        page.includes("'Código Cakto: ' + caktoError.code") &&
        page.includes("'Mensagem Cakto: ' + caktoError.message"),
        'página admin busca oferta e exibe diagnóstico sanitizado');
      ok(pageRes.headers.get('cache-control').includes('no-store') &&
        pageRes.headers.get('content-security-policy').includes("default-src 'none'") &&
        pageRes.headers.get('content-security-policy').includes("connect-src 'self'") &&
        pageRes.headers.get('x-frame-options') === 'DENY' &&
        pageRes.headers.get('referrer-policy') === 'no-referrer' &&
        pageRes.headers.get('x-content-type-options') === 'nosniff',
        'página admin tem headers de segurança e no-store');
      ok(!page.includes('localStorage') &&
        !page.includes('sessionStorage') &&
        !page.includes('console.log') &&
        !page.includes('admin-key-ficticia') &&
        !page.includes('client-secret-ficticio') &&
        page.includes("keyInput.value = ''"),
        'página admin não salva/loga chave nem expõe secrets');

      const body = { intentId: 'intent_http123', callbackToken: 'cb_http1234567',
        playerId: 'jogador1', packageId: 'dia300', payer,
        fingerprint: 'device-fingerprint-1' };
      const denied = await fetch(base + '/recarga/charges', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body)
      });
      ok(denied.status === 401,
        'charges exige chave quando RECARGA_REQUIRE_CREATE_KEY=true');
      const createdRes = await fetch(base + '/recarga/charges', {
        method: 'POST',
        headers: { 'content-type': 'application/json',
          'x-recarga-key': 'admin-key-ficticia' },
        body: JSON.stringify(body)
      });
      const created = await createdRes.json();
      ok(createdRes.status === 201 && created.charge.pixQrCode === pixText,
        'charge mockada gera Pix aguardando confirmação');
      const status = await fetch(base + '/recarga/status/cb_http1234567')
        .then(r => r.json());
      ok(status.status === 'pending' && status.balance === 0,
        'polling não credita antes do webhook');
      ok(!JSON.stringify(logs).includes('52998224725') &&
        !JSON.stringify(logs).includes('client-secret-ficticio') &&
        !JSON.stringify(logs).includes('cb_http1234567') &&
        !JSON.stringify(logs).includes('admin-key-ficticia'),
        'logs sanitizados sem CPF/secret/callback/chave admin');
    });

    const oauthFailCfg = {
      ...cfg,
      storeFile: path.join(tmp, 'oauth-fail-store.json'),
      logger: () => {},
      fetchImpl: async () => mockResponse(401, {
        error: 'invalid_client',
        error_description: 'Client authentication failed'
      })
    };
    await withServer(oauthFailCfg, async base => {
      const res = await fetch(base + '/admin/cakto/offers', {
        headers: { 'x-recarga-key': 'admin-key-ficticia' }
      });
      const body = await res.json();
      ok(res.status === 200 && body.ok === false &&
        body.reason === 'cakto_oauth_falhou' &&
        body.caktoStatus === 401 &&
        body.caktoError.code === 'invalid_client',
        'endpoint admin entrega diagnóstico HTTP 200 ok:false sem confundir OAuth 401 com senha incorreta');
    });

    const corrupt = path.join(tmp, 'corrupt.json');
    fs.writeFileSync(corrupt, '{quebrado');
    assert.throws(() => Server.loadStore(corrupt), /store_corrompido/);
    ok(true, 'store corrompido falha fechado em vez de zerar ledger');
    const saved = path.join(tmp, 'nested', 'store.json');
    Server.saveStore(saved, Server.emptyStore());
    ok(fs.existsSync(saved) &&
      Server.loadStore(saved).intents.length === 0,
      'store salva atomicamente e recarrega');
    ok(Server.storeStatus('/data/recarga-store.json').storePersistentPath === true,
      'health reconhece caminho persistente /data');

    console.log('\nTOTAL', n, 'testes OK');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
})().catch(err => { console.error(err); process.exit(1); });
