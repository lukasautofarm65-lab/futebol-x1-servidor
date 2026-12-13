# Futebol X1 — servidor online (Fase 1) pronto para o Render

Atualizado em 13/12/2026: Lucas escolheu o **Render grátis** para
testar o online (Oracle descartada — cadastro no Brasil só
Corporate/CNPJ). Passo a passo do Lucas em
[`PASSO-A-PASSO-LUCAS.md`](PASSO-A-PASSO-LUCAS.md). Zero dependências
(só Node >= 18), então o deploy é só `node server.js`.

## O que já faz
- Fila de partida: primeiro jogador espera, segundo entra e a partida começa.
- Bot preenche a fila após 20s sem adversário (nunca tela vazia).
- Física autoritativa no servidor a 60Hz, estado enviado 20x/s.
- Mesmas medidas do cliente v1.60: campo 1060x580, gol 196,
  jogador r36, bola r17, velocidade máxima do jogador 278, da bola
  830, CHUTE 640, PASSE 350, direção híbrida 65% contato + 35%
  analógico, corpo a corpo e rebote nos postes.
- Gol, placar, reset de posições, aviso quando o adversário sai.
- `GET /health` (e `/`) para o health check do Render e para conferir
  se está no ar e quantas partidas rodam.
- Escuta em `0.0.0.0:$PORT` (o Render injeta `PORT`) e encerra limpo
  no SIGTERM (deploy/sono do plano grátis).

## Arquivos do deploy
- `render.yaml` — blueprint: web service Node, plano **free**, região
  **virginia** (mais perto do Brasil), health check `/health`,
  `BOT_FILL_MS=20000`. Precisa ficar na raiz do repositório.
- `package.json` — `npm start` = `node server.js`, Node >= 18.
- `server.js` — o servidor (HTTP + WebSocket mínimo, sem pacotes).
- `test.js` — teste local com 2 jogadores simulados.

## Cliente do jogo
O cliente (`futebol-x1-apk/assets/index.html`) já tem o botão
**JOGAR ONLINE**, a tela de fila com "acordando servidor" (espera de
~1 min quando o Render dorme) e o endereço configurável na constante
`ONLINE_SERVER_URL` (vazia até o deploy existir; aceita override por
`?server=` ou `localStorage fx1server` para teste local). **Não
publicar atualização do jogo apontando para servidor inexistente**:
só preencher a constante com o `wss://...onrender.com` depois do
deploy confirmado e testar antes de publicar pelo Drive.

## Limites do plano grátis (teste)
- Dorme após ~15 min sem tráfego; primeira conexão espera ~1 min.
- 512 MB / CPU compartilhada: sobra para dezenas de partidas X1
  (o jogo é leve), mas é ambiente de teste, não produção.
- Sem disco persistente: rank/conta/chat (fases seguintes) vão
  precisar de banco ou do servidor pago sempre acordado.

## O que ainda NÃO faz (próximas fases, como no plano)
- Conta/login, elo/ranqueada, classificação global, chat e amigos.
- Reconexão no meio da partida; fim de partida por tempo é contado
  no cliente nesta fase.

## Teste local
`node test.js` sobe o servidor numa porta de teste, conecta 2
jogadores simulados, confere pareamento, estados e movimento.
