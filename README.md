# X1 ARENA — servidor separado de recarga TESTE

Servidor Node sem dependências para o Pix dentro do jogo do
**X1 ARENA TESTE** via API Cakto, com dois pacotes:
`dia150` = 150 diamantes / base R$ 5,00 e
`dia300` = 300 diamantes / base R$ 10,00.

Este pacote é separado do jogo e do servidor principal. Não contém APK,
dados de jogadores, `ranked-data`, secrets nem código do principal.

Estado preparado: **pronto para deploy, ainda não deployado**.
Produto Cakto ativo: `11429553-f7b0-4122-a970-1c1e71374deb`.
Checkout de fallback: `https://pay.cakto.com.br/iax7o8t_1467932`.
Offer ID, webhook e Cakto Banking ainda precisam ser confirmados na
ativação. Nenhuma cobrança real foi gerada por este pacote.

## Rodar local

Requer Node 18+ (usa `fetch` global).

```bash
npm test
npm start
curl http://127.0.0.1:8787/health
```

Sem credenciais, o health esperado é:

```json
{
  "ok": true,
  "paymentActivated": false,
  "missing": [
    "CAKTO_CLIENT_ID",
    "CAKTO_CLIENT_SECRET",
    "CAKTO_OFFER_ID_DIA300",
    "CAKTO_WEBHOOK_SECRET"
  ],
  "mode": "payment_not_activated"
}
```

O health nunca mostra valores de secret, só nomes de variáveis faltantes.

## Endpoints

- `GET /health` — estado de ativação, admin configurado, store e
  `packages` (dia150/dia300 com `configured` e nomes de variáveis
  faltantes por pacote, sem secrets).
- `POST /recarga/charges` — cria/reutiliza cobrança Pix da intenção.
  Falhas da Cakto (OAuth, recusa, rede ou resposta inválida) retornam
  HTTP 200 com `ok:false`, `reason`, `caktoStage`, `caktoStatus` quando
  houver e `caktoError` sanitizado, com CORS; assim o APK mostra o motivo
  específico em vez de “sem conexão”. Se a Cakto responder 2xx sem cobrança
  válida, `caktoValidation` traz somente presença de pedido/QR, valor em
  centavos, status retornado, presença/conferência de produto/oferta e nomes
  das chaves da resposta/Pix. Payer/CPF/telefone/e-mail, QR, callback,
  fingerprint, token e secrets nunca entram no diagnóstico.
- `GET /recarga/status/:callback` — polling do APK TESTE.
- `POST /recarga/intents` — registro/reconciliação de intenção; exige
  `x-recarga-key` se `RECARGA_INTENT_CREATE_KEY` estiver configurada.
- `GET /admin/offers-page` — página administrativa simples para Lucas
  digitar a senha admin no navegador e descobrir o offer ID sem mandar a
  senha no chat. A senha não é salva em `localStorage`/`sessionStorage`.
- `GET /admin/cakto/offers?package=dia150|dia300` — diagnóstico
  protegido para descobrir o offer ID do pacote; exige `x-recarga-key`
  igual a `RECARGA_INTENT_CREATE_KEY`.
  Não gera cobrança e não expõe secret/token. Em falha, distingue
  `cakto_oauth_falhou`, `cakto_recusou_consulta_ofertas` e
  `cakto_indisponivel`, com `caktoStage`, `caktoStatus` e somente
  código/mensagem sanitizados e truncados da Cakto; a página admin mostra
  esse diagnóstico. Falhas de OAuth/ofertas/rede e configuração ausente são
  entregues como HTTP 200 com `ok:false` para o JSON não ser substituído por
  proxy/CDN em respostas 5xx; senha admin errada continua 401 e rate limit
  local continua 429.
- `POST /webhooks/cakto` — webhook assinado da Cakto.

## Variáveis na Guara

Crie um serviço **separado** do servidor principal, a partir do repositório
deste pacote. Comando de start: `npm start`. Health check: `/health`.
Monte volume persistente em `/data` antes de qualquer pagamento real.

### Lucas cola manualmente no painel da Guara

Estes valores nunca vão para chat, GitHub, APK ou arquivo do repositório:

| Variável | Valor |
|---|---|
| `CAKTO_CLIENT_ID` | client ID salvo da chave `X1 ARENA TESTE` |
| `CAKTO_CLIENT_SECRET` | client secret salvo da chave `X1 ARENA TESTE` |
| `CAKTO_WEBHOOK_SECRET` | secret gerado ao criar o webhook na Cakto |
| `RECARGA_INTENT_CREATE_KEY` | chave admin forte criada por Lucas só para este servidor de teste |

Gere `RECARGA_INTENT_CREATE_KEY` como uma senha longa aleatória e guarde
no mesmo lugar seguro das chaves da Cakto. Ela protege o diagnóstico de
ofertas e o registro de intenções. Não reutilize senha pessoal.

### A gente preenche com valores públicos/conhecidos

| Variável | Valor |
|---|---|
| `HOST` | `0.0.0.0` |
| `CAKTO_API_BASE_URL` | `https://api.cakto.com.br` |
| `CAKTO_PRODUCT_ID` | `11429553-f7b0-4122-a970-1c1e71374deb` (legado, fallback do dia300) |
| `CAKTO_PRODUCT_ID_DIA300` | opcional; se preenchido, tem prioridade sobre o legado |
| `CAKTO_OFFER_ID_DIA300` | preencher depois do diagnóstico de ofertas |
| `CAKTO_CHECKOUT_URL_DIA300` | `https://pay.cakto.com.br/iax7o8t_1467932` |
| `CAKTO_PRODUCT_ID_DIA150` | preencher após criar o produto de 150 diamantes |
| `CAKTO_OFFER_ID_DIA150` | preencher depois do diagnóstico de ofertas do dia150 |
| `CAKTO_CHECKOUT_URL_DIA150` | checkout do produto dia150 (só fallback hospedado) |
| `CAKTO_PIX_EXPIRES_IN` | `900` |
| `CAKTO_QUERY_ORDER_ON_STATUS` | `false` no começo |
| `RECARGA_STORE_FILE` | `/data/recarga-store.json` |
| `RECARGA_REQUIRE_CREATE_KEY` | `false` no teste controlado atual |
| `RECARGA_TRUST_PROXY` | `true` atrás do proxy HTTPS da Guara |
| `RECARGA_CORS_ORIGIN` | `*` para o WebView do APK teste |

`PORT`: não cadastre manualmente se a Guara injetar a porta
automaticamente. O servidor lê `PORT` do ambiente e só usa `8787` como
padrão local. Se a Guara pedir porta fixa no formulário, use a porta que
ela indicar e confirme pelo log/health.

Sobre `RECARGA_REQUIRE_CREATE_KEY`: com `true`, `POST /recarga/charges`
também exige header `x-recarga-key`. O APK TESTE atual ainda não envia
esse header, então mantenha `false` neste primeiro teste controlado ou
rebuild o cliente para enviar uma chave de portão não secreta. Isso não é
autenticação definitiva do jogador; antes de abrir para público, ligar a
cobrança à conta autenticada do jogo.

OAuth da Cakto: `POST /public_api/token/` usa
`application/x-www-form-urlencoded` com somente `client_id` e
`client_secret` no corpo. Não envie `grant_type` nem `scope`; a Cakto
retorna `400 unsupported_grant_type`. Se `CAKTO_OAUTH_SCOPES` existir de
uma configuração antiga, ela é legada e ignorada pelo servidor.

`CAKTO_QUERY_ORDER_ON_STATUS`: comece `false`, com webhook como fonte de
confirmação. Só mude para `true` se quiser polling consultando o pedido na
Cakto e a chave tiver escopo de pedidos funcionando.

## Sequência de ativação

1. **Subir serviço separado na Guara**
   - Repositório só com este pacote.
   - Start `npm start`, health `/health`, volume persistente em `/data`.
   - Cadastrar variáveis acima, inicialmente sem
     `CAKTO_OFFER_ID_DIA300` e sem `CAKTO_WEBHOOK_SECRET` se o webhook
     ainda não existir.
   - Health esperado nessa fase: `paymentActivated:false`, faltando pelo
     menos offer ID e webhook secret; `adminDiagnosticConfigured:true`;
     `storePersistentPath:true`; `storeWritable:true`.

2. **Descobrir o offer ID sem gerar cobrança**
   - Com `CAKTO_CLIENT_ID`, `CAKTO_CLIENT_SECRET` e
     `RECARGA_INTENT_CREATE_KEY` já no servidor, abrir no navegador:

   ```text
   https://SEU-SERVICO-TESTE/admin/offers-page
   ```

   - Digitar a senha admin colocada em `RECARGA_INTENT_CREATE_KEY` e
     clicar em **Buscar oferta**. A página chama
     `GET /admin/cakto/offers` com header `x-recarga-key`, mostra o
     `recommendedOfferId`, lista as ofertas sanitizadas e tem botão para
     copiar o offer ID. A senha não fica salva no navegador.
   - Conferir nome/preço/status. Copiar `recommendedOfferId` para
     `CAKTO_OFFER_ID_DIA300` na Guara e redeployar/reiniciar.
   - Não usar o slug do checkout como offer ID sem essa confirmação.

3. **Criar webhook na Cakto**
   - Integrações → Webhooks → criar webhook para o produto
     **X1 ARENA — 300 Diamantes**.
   - URL: `https://SEU-SERVICO-TESTE/webhooks/cakto`.
   - Eventos: compra aprovada, reembolso e chargeback.
   - Lucas cola o secret do webhook somente em
     `CAKTO_WEBHOOK_SECRET` na Guara.
   - Enviar evento de teste da Cakto e conferir resposta do servidor.

4. **Confirmar health final**
   - `GET https://SEU-SERVICO-TESTE/health` deve retornar
     `paymentActivated:true`, `missing:[]`,
     `adminDiagnosticConfigured:true`, `storePersistentPath:true` e
     `storeWritable:true`.
   - Isso prova configuração presente, não prova Cakto Banking nem
     cobrança aprovada.

5. **Ligar o APK TESTE**
   - Configurar `apiBaseUrl` do cliente TESTE para
     `https://SEU-SERVICO-TESTE`, rebuildar a cópia teste e instalar por
     cima. Nenhum secret entra no APK.

6. **Teste controlado**
   - Primeiro gerar uma cobrança e conferir QR/copia-e-cola/expiração sem
     pagar.
   - Se a Cakto recusar por Cakto Banking/conta, parar e resolver no
     painel/suporte; não tentar contornar.
   - Pagamento real somente por outra pessoa/conta legítima, nunca
     autocompra.
   - Conferir webhook, polling aprovado, crédito de exatamente 300 uma
     vez, histórico e persistência ao reabrir.

## Segurança e limites

- Secrets só em variáveis do servidor. Nunca no chat, Git, APK ou log.
- Logs têm só rota sanitizada, status e duração: sem CPF, secret,
  callback, chave admin ou corpo da requisição.
- Servidor não guarda CPF bruto; guarda hash do pagador/fingerprint.
- Store JSON salva de forma atômica com `fsync`. Store corrompido faz o
  servidor falhar fechado em vez de zerar o ledger.
- `/data` precisa ser volume persistente com backup. Sem isso, redeploy
  pode apagar intenções/ledger e o teste não é confiável para dinheiro.
- Rate limit por IP usa `X-Forwarded-For` somente com
  `RECARGA_TRUST_PROXY=true`, para uso atrás do proxy da Guara.
- Diamantes são cosméticos: sem aposta, saque, transferência ou
  conversão em dinheiro.

## Testes deste pacote

```bash
npm test
```

Cobrem health incompleto/completo fictício, diagnóstico de ofertas com
mock (OAuth 400/401, ofertas 403/404/422, indisponibilidade e
sanitização/truncamento de erro), autenticação admin, trava opcional de
criação, cobrança Pix mockada, polling sem crédito, CORS configurado,
logs sanitizados, store corrompido/persistente e ausência de secret nas
respostas.

- Valor Cakto: `amount` é total final e pode incluir taxa (ex.: 599 no
  dia150, 1099 no dia300); validação do pacote prioriza
  `baseAmount`/`offer.price` (500/1000) e registra final/base/oferta
  separadamente. Webhook valida produto/oferta/base conforme o pacote
  da intenção; crédito e reversão usam a quantidade do pacote.
- Pacote sem produto/oferta configurados (ex.: dia150 antes de criar o
  produto na Cakto) responde 503 `payment_not_activated` com os nomes
  das variáveis faltantes, sem quebrar o outro pacote.

## PushinPay (2026-12-15)

Integração preparada e testada com mock (`node test/pushinpay.test.js`, 20/20),
sem token real e sem cobrança real. Nada no jogo oficial.

- Pacotes: `dia150` = 150 diamantes / R$ 7,50; `dia300` = 300 / R$ 15,00
  (confirmar preços com Lucas; diferem dos preços Cakto de teste).
- Rotas: `POST /pushinpay/charges` {playerId, packageId, callbackToken?}
  → copia-e-cola + QR base64; `POST /webhooks/pushinpay` (header
  `x-pushinpay-token`, crédito idempotente uma única vez, valor conferido,
  dados do pagador não gravados); `GET /pushinpay/status/:callbackToken`
  (`?refresh=1` consulta a API respeitando o mínimo oficial de 1 min).
- Variáveis no servidor TESTE (Guara): `PUSHINPAY_TOKEN` (painel PushinPay >
  Configurações > Integração > Criar token; atenção ao controle de IP do
  token — servidor tem IP dinâmico, gerar com IP liberado/`*`),
  `PUSHINPAY_WEBHOOK_TOKEN` (valor do header customizado configurado no
  painel, mesmo valor nos dois lugares), `PUSHINPAY_WEBHOOK_URL` (URL pública
  deste serviço + `/webhooks/pushinpay`), `PUSHINPAY_API_BASE_URL`
  (produção `https://api.pushinpay.com.br`; sandbox
  `https://api-sandbox.pushinpay.com.br` só após liberação do suporte).
- Store separada `pushinpay-store.json` ao lado de `RECARGA_STORE_FILE`
  (volume `/data` na Guara).
- Docs oficiais: https://pushinpay.com.br/llms.txt e
  https://app.theneo.io/pushinpay/pix. Taxa pública citada R$ 0,35/venda,
  mas a conta do Lucas exibiu R$ 0,45/venda e saque R$ 4,50 — vale a conta.
- Não provado ainda: cobrança real, pagamento por outra pessoa, webhook
  real, crédito no jogo, saque. Sandbox exige liberação do suporte.
