# X1 ARENA TESTE — recarga PushinPay

Servidor separado da recarga de diamantes cosméticos do APK TESTE.
Não é o servidor principal e não toca no jogo oficial.

- Pacotes: `teste10` = TESTE 10 diamantes / R$ 1,00; `dia150` = 150 / R$ 7,50; `dia300` = 300 / R$ 15,00
  (confirmar preços com Lucas).
- Rotas: `GET /health`; `POST /pushinpay/charges`
  {playerId, packageId, callbackToken?} → Pix copia-e-cola + QR base64;
  `GET /pushinpay/status/:callbackToken` (`?refresh=1` consulta a API
  respeitando o mínimo oficial de 1 consulta/minuto);
  `POST /webhooks/pushinpay` (header `x-pushinpay-token`, crédito
  idempotente uma única vez, valor conferido, dados do pagador não gravados).
- Variáveis (Guara, serviço x1-arena-recarga-teste): `PUSHINPAY_TOKEN`
  (painel PushinPay > Configurações > Integração > Criar token, IP
  liberado/`*`), `PUSHINPAY_WEBHOOK_TOKEN` (valor do header customizado
  configurado no painel, mesmo valor nos dois lugares),
  `PUSHINPAY_WEBHOOK_URL` (URL pública deste serviço +
  `/webhooks/pushinpay`), `PUSHINPAY_API_BASE_URL`,
  `PUSHINPAY_STORE_FILE=/data/pushinpay-store.json`.
- Testes com mock, sem token/cobrança real: `npm test` (20/20).
- Docs oficiais: https://pushinpay.com.br/llms.txt e
  https://app.theneo.io/pushinpay/pix. Taxa pública citada R$ 0,35/venda,
  mas a conta do Lucas exibiu R$ 0,45/venda e saque R$ 4,50 — vale a conta.
- Não provado ainda: cobrança real, pagamento por outra pessoa, webhook
  real, crédito no jogo, saque. Sandbox exige liberação do suporte.
