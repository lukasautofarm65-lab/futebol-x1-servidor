# X1 ARENA — Sistema Ranqueado (v2.02)

Documento técnico do modo ranqueado implementado sobre o jogo
existente, sem reconstruir gameplay nem alterar física.

## Regras oficiais (obrigatórias, não configuráveis)

| Patente  | Pontos        |
|----------|---------------|
| Bronze   | 0 – 119       |
| Prata    | 120 – 419     |
| Ouro     | 420 – 1.019   |
| Diamante | 1.020 – 2.019 |
| Mestre   | 2.020 ou mais |

- Vitória validada: **+30**. Derrota validada: **−30** (piso 0).
  Empate validado: **0**. Sem teto de pontos.
- Promoção/rebaixamento automáticos; pontos preservados entre
  patentes. Progressão permanente: sem temporadas, sem reset,
  sem decaimento por inatividade, sem partidas de posicionamento.
- Só resultados ranqueados validados pelo servidor alteram
  pontos. Casual (salas públicas/privadas, convite) e offline
  contra bot nunca alteram. Pontos locais antigos não foram
  importados: todos começam em 0 no servidor.
- Partida: 3 minutos; mais gols vence; empate no fim → gol de
  ouro (primeiro gol vence). Saída de bola: sorteio de quem
  começa, adversário não invade o meio-campo da saída nem o
  círculo central durante a proteção, 5 s para o primeiro toque
  (libera no toque/chute de quem sai ou no timeout). Após gol,
  sai quem sofreu o gol, com a mesma proteção.

## Arquitetura

- **Servidor autoritativo** (`server.js`, zero dependências):
  já simulava a partida a 60 Hz; a camada ranqueada só
  identifica a partida, recebe o resultado oficial dele e
  processa pontos. O cliente nunca envia pontos/placar.
- **Conta**: ID interno permanente emitido pelo servidor +
  token secreto (servidor guarda só o hash SHA-256) + código
  de recuperação (só hash no servidor; texto exibido no perfil
  do aparelho que criou/restaurou a conta). Sem senha, sem
  e-mail: coleta mínima (nome público + dados competitivos).
- **Persistência**: `ranked-data.json` ao lado do servidor
  (env `RANKED_DATA_FILE`), escrita atômica (tmp + rename),
  backup rotativo `.bak1`–`.bak3`, recuperação de partida
  `pending` no boot sem duplicar (idempotência por `matchId`).
  Camada isolada em funções load/save para migrar para banco.
- **Matchmaking**: fila no servidor, proximidade de pontos com
  faixa expansível (120 + 90 a cada 10 s, teto 1.200; após
  90 s qualquer adversário), estados claros na UI,
  cancelamento seguro, sem fila dupla/self-match/duplicada.
- **Validação**: resultado processado 1x por `matchId`, com
  placar e eventos de gol do servidor; inconclusivo não
  distribui pontos. Abandono confirmado (saída voluntária ou
  graça de reconexão de 30 s expirada) = −30/+30; queda dentro
  da graça reconecta na mesma partida sem duplicar nada.
  Falha do servidor não inventa vencedor.
- **Auditoria**: toda alteração de pontos gera registro
  permanente (jogador, partida, antes/depois, variação,
  motivo, data/hora, origem). Verificação de integridade
  automática (pontos = soma da auditoria, patente confere,
  estatísticas = histórico) no boot e após cada resultado;
  divergência gera flag, nunca correção silenciosa.
- **Anti-abuso**: rate-limit das mensagens competitivas,
  detecção de farming (mesmo par repetido com padrão suspeito
  gera flag de evidência, sem punição automática), denúncias
  registradas no servidor com limite diário. Suspeita ≠
  infração confirmada.
- **Ranking mundial**: pontos desc; desempate: vitórias,
  aproveitamento, menos derrotas, quem alcançou a pontuação
  primeiro. Paginação, busca por nome, posição própria.
- **Conquistas** automáticas no servidor (vitórias, patentes,
  sequências, recordes) com data. Recompensas só cosméticas;
  pontos/patentes não são compráveis nem transferíveis, e a
  economia (moedas/diamantes) é separada do ranking.

## Protocolo (WebSocket JSON, além do existente)

Cliente → servidor: `rank_auth`, `rank_name`, `rank_queue`
(join/leave), `rank_profile`, `rank_leaderboard`,
`rank_report`.
Servidor → cliente: `rank_auth_ok`, `rank_error`,
`rank_profile`, `rank_queue_state`, `matched` (com
`ranked/matchId/opponentRankName/koSide`), `state` (com
`ko`), `goal` (com `koSide`), `ranked_result`,
`rank_leaderboard`, `rank_report_ok`.

## Login com Google (OAuth 2.0)

- Schema já prevê `googleSub` único + e-mail verificado +
  vínculo com a conta atual (token/código de recuperação).
  Google já vinculado a outro jogador = conflito recusado,
  sem mesclar contas. Primeiro login Google cadastra
  automaticamente; logins seguintes reconhecem a mesma conta
  em qualquer aparelho, preservando patente/pontos/histórico/
  estatísticas/conquistas.
- Validação do ID token **no backend**: assinatura RS256 via
  JWKS do Google, `iss`, `aud`, `exp`; identidade pelo `sub`,
  nunca só pelo e-mail ou pelo cliente. Escopos básicos
  (`openid email profile`), nunca senha do Gmail no jogo,
  nenhum segredo no cliente. Sessão do jogo com expiração,
  rotação no logout e rate-limit nas tentativas.
- Rota sem APK novo (o jogo é WebView e o Google bloqueia
  OAuth em WebView embutida): botão abre o navegador do
  sistema em `/auth/google/start` no servidor → Google →
  `/auth/google/callback` valida e mostra código de uso único
  (10 min) para digitar no jogo, que troca o código pela
  sessão. SDK nativo de Google Sign-In exigiria casca/APK
  novo e fica como evolução opcional; o backend já aceita
  ID token direto (`rank_google`) para esse futuro.
- **Credencial criada em 2026-12-13** na conta Achadinhos,
  projeto "X1 Arena" (`x1-arena-517620`), consentimento
  externo em modo **Testando**, usuários de teste
  `achadinhosinteligentes66@gmail.com` e
  `lukasautofarm65@gmail.com`. Client ID público
  `545779507886-big1mbu9rgsa5hqdn95uv060cokcir75.apps.googleusercontent.com`
  já é o padrão no servidor (sobrescrevível por
  `GOOGLE_CLIENT_ID`). Redirect autorizado:
  `https://futebol-x1-servidor-55cd03-meu-projeto-c060.guaracloud.com/auth/google/callback`
  (o servidor implementa exatamente `/auth/google/callback` e
  monta o `redirect_uri` da origem pública, respeitando
  proxy/`PUBLIC_ORIGIN`).
- **Falta só o secret (sem expor):** o Client Secret não foi
  copiado nem deve ir por chat. O Lucas baixa o JSON/guarda a
  chave na aba do Google Cloud e cola **só** no painel da
  Guara: serviço `futebol-x1-servidor` →
  configurações/variáveis de ambiente → adicionar
  `GOOGLE_CLIENT_SECRET` (e, recomendado,
  `PUBLIC_ORIGIN=https://futebol-x1-servidor-55cd03-meu-projeto-c060.guaracloud.com`)
  → salvar e redeployar. `googleEnabled` só vira `true` com
  ID **e** secret presentes; sem secret, a UI não finge
  login.
- **Consentimento em teste:** enquanto estiver em modo
  Testando, só os 2 usuários de teste conseguem logar.
  Publicar o consentimento depois para liberar geral (pode
  exigir verificação do Google conforme escopos/domínio).
  Atenção: o domínio atual da Guara é de teste grátis
  (temporário) — ao migrar para domínio definitivo,
  atualizar o redirect autorizado no Google Cloud e a origem
  pública do servidor.

## Limites honestos — dependem de infraestrutura

Estes itens **não foram simulados**; faltam porque dependem de
hospedagem definitiva, banco de dados e autenticação
administrativa, que o projeto ainda não tem:

1. **Permanência garantida dos dados.** A Guara é teste grátis
   até ~2026-12-16 e o filesystem pode não persistir entre
   redeploys. Hoje os dados vivem em arquivo JSON com backup
   rotativo local. Garantia real exige hospedagem definitiva +
   banco (a camada load/save já está isolada para migrar sem
   tocar nas regras) + backup externo testado.
2. **Painel administrativo completo** (consultar/editar com
   permissões, filas, denúncias, recursos): exige autenticação
   administrativa segura. Hoje: denúncias e flags ficam
   registradas no arquivo de dados e a integridade é
   verificada automaticamente; `/health` expõe contadores.
3. **Punições e apelações** (advertência → banimento, central
   de recursos): dependem do painel/autenticação acima e de
   processo de análise. Hoje: evidências registradas, nenhuma
   punição automática.
4. **Ranking de amigos / sistema social** (amigos, convites,
   bloqueio): não existe sistema social real no jogo ainda
   (botão AMIGOS é informativo). Partidas por convite seguem
   casuais e não distribuem pontos, conforme a regra.
5. **Monitoramento de infraestrutura** (CPU, memória, alertas,
   regiões): depende da hospedagem definitiva. Hoje: logs do
   servidor + `/health` com salas/partidas/fila/integridade.
6. **Recuperação de conta sem o código**: sem e-mail/telefone
   coletados (coleta mínima/LGPD), quem perde aparelho + código
   perde a conta. Coletar contato exige política de
   privacidade e fluxo de verificação.

## Privacidade (LGPD)

Coleta mínima: nome público escolhido pelo jogador e dados
competitivos gerados pelo jogo. Nenhum dado privado aparece no
ranking (só nome, patente/emblema, pontos, vitórias). Tokens e
código de recuperação nunca são guardados em texto puro no
servidor nem expostos a outros jogadores.

## v2.03 — menu principal + páginas públicas (2026-12-13)

- **Login Google obrigatório PAUSADO por decisão do Lucas**
  (~18:07): para jogo em teste não precisa de tela de login
  obrigatória nem logout geral. O Google segue **opcional** na
  central ranqueada (vínculo/recuperação), aguardando o secret na
  Guara e a publicação do consentimento para o lançamento.
  Nenhum gate foi publicado; ninguém fica trancado fora.
- Menu principal: botão SALAS ONLINE removido do menu (sistema de
  salas do servidor intacto); novo botão **MODO RANQUEADA**
  preto/dourado com coroa SVG própria acima de PARTIDA RÁPIDA,
  abrindo a fila ranqueada direto. O card RANKING abre a central
  na aba Mundial — sem duplicação confusa. Nível/patente abaixo
  do personagem central removidos só dessa posição (perfil,
  central e ranking mantêm).
- Páginas públicas no servidor: `GET /` (página inicial do
  X1 ARENA com download Android e suporte) e `GET /privacidade`
  (Política de Privacidade pt-BR/LGPD, contato
  achadinhosinteligentes66@gmail.com, sem venda de dados), para
  o branding/consentimento OAuth quando o login for retomado.
  `/health` segue JSON com `googleEnabled`.

## v2.03 (2026-12-13)
- Login Google obrigatorio PAUSADO por decisao do Lucas
  (~18:07): sem gate, sem logout geral; Google opcional
  como na v2.02, googleEnabled=false ate colar o secret
  na Guara. Gate preservado em backup, nao publicado.
- Paginas publicas GET / e GET /privacidade no ar (200)
  para branding futuro do consentimento OAuth.
- Apos redeploy, ranked players 2 -> 0: filesystem Guara
  reiniciou; permanencia exige hospedagem definitiva+banco.
- Cliente v2.03: menu novo + Central Ranqueada premium
  com trilha de todos os elos/pontuacao (visual apenas).

## v2.04 (2026-12-13 noite) — lobby premium + sistemas de lançamento
- Carteira/economia na conta: coins/diamonds, 5 skins
  (neon gratis, branco 300c, listras 600c, ouro 15d, fogo 30d),
  compra equipa; partida ranqueada paga +50/+20/+10 coins 1x
  (idempotente). Missoes diarias play1/win1/goals3 + recompensa
  diaria com streak (dia America/Sao_Paulo).
- Social real: amigos por codigo/nome (nao mutuo), bloquear
  (barra pareamento nos dois sentidos), comunidade com online
  real + top5. CLUBE escondido no cliente (sem sistema real).
- Fila: estimativa honesta (media movel, null sem dados),
  timeout 5min estado expired, queueSize/waitedMs/expiresAt.
  Versao minima cliente 204 p/ fila (auth antigo ok).
- Moderacao: filtro palavroes pt-BR nomes/chat de sala,
  denunciar+bloquear no fim/historico, sem punicao automatica.
- Conta: excluir conta real (confirm EXCLUIR), /termos publico.
- Permanencia: RANKED_DATA_FILE p/ volume definitivo; Guara
  trial segue SEM garantia (filesystem pode resetar) — decisao
  de hospedagem definitiva e do Lucas, antes de ~2026-12-16.
- Testes: test-v204 67/67, ranked 80/80, auditoria 17/17,
  salas 31/31, parede/offline TODOS OK, v175 6/6, stuck OK,
  sync sem NaN.
- v2.06 loja: catalogo servidor 30 skins diamantes
  (25-150) + 10 ouro (200-900) + Mestre master-only;
  ids legados preservados, starter Neon+Classico Azul;
  vitoria +2 diamantes, empate +1, diaria +2 (+5 no 7o);
  MIN_CLIENT_VERSION=206. Commit e1c5674, Guara health ok.

## v2.11 — Loja vitrine de coleção (2026-12-13)
- Oferta do dia determinística (data SP, -30%), cashback 1ª compra/dia
  (20% em ouro; 5 ouro/diamante), 6 skins de conquista não compráveis
  (vitórias/gols/Ouro/Diamante/sequência/partidas), limitada
  temporada_solsticio 120💎 até 31/01/2027, presente rank_gift_skin
  idempotente por reqId, conjuntos/títulos cosméticos em profile.shop.
- MIN_CLIENT_VERSION 211 (só fila). Teste test-shop-v211.js 49/49.

## v2.12 — Loja reconstruída + catálogo de skins novo
- Skins: 25 novas (5 Comum/Rara/Épica/Lendária/Mítica) + Mestre
  das Chamas (2.020 pts, fora de venda). Catálogo antigo removido.
  Migração: skin antiga comprada reembolsa 1x (preço pago da
  auditoria quando existe; senão tabela antiga), iniciais/conquista
  sem reembolso, equipada antiga volta para Arena Azul, Mestre
  preservada. Idempotente (antigas saem da posse).
- Cosméticos genéricos autoritativos: bolas 11, rastros 10,
  emojis 10, comemorações 8, portais 6. Mensagens
  rank_buy_item (idempotente), rank_equip_item (null desequipa),
  rank_toggle_favorite (favoritos persistentes, chave skin:id
  ou id do item). Perfil expõe cosmeticsOwned/equippedCosmetics/
  favorites. Cashback 1ª compra vale também p/ itens.
- Diamantes com dinheiro real: NÃO existe compra. Categoria no
  cliente é vitrine bloqueada EM BREVE, sem handler no servidor.
- MIN_CLIENT_VERSION=212.

## Piso de carteira 10.000/10.000 (2026-12-14)
Ordem de Lucas: toda conta que entrar fica com no mínimo
10.000 moedas de ouro e 10.000 diamantes. Conta nova nasce
no piso; existente é completada até o piso a cada entrada
(sendAuthOk cobre token/recuperação/nova/Google/código), sem
reduzir saldo maior e sem creditar além do piso. Compras
debitam normalmente; reentrada reaplica o piso. Teste:
test-wallet-floor.js (12/12). Redeploy na Guara trial pode
zerar contas; na próxima entrada o piso é reaplicado.
