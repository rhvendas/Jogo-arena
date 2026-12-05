# TESTES — ARENA DUEL

Data: 2026-12-05. Servidor local Node.js 24 + Socket.IO 4.8.1 na porta 3000.
Teste automatizado: `tests/test-two-clients.js` — dois clientes socket.io-client
**reais** (não simulados na cabeça), cada um num processo de socket separado,
executando o fluxo completo nos 3 modos. Rode com: `cd server && npm start`
(em outro terminal) e depois `node tests/test-two-clients.js`.

## Resultado final: 40 PASS / 0 FAIL

| # | Teste | Modo | Resultado |
|---|-------|------|-----------|
| 1 | Servidor responde /health | — | PASS |
| 2 | A cria sala e recebe código de 6 caracteres | arena/survival/race | PASS (x3) |
| 3 | Código errado é recusado | arena/survival/race | PASS (x3) |
| 4 | B entra com o código; os dois aparecem no lobby | arena/survival/race | PASS (x3) |
| 5 | Terceiro jogador é recusado (sala privada, máx 2) | arena/survival/race | PASS (x3) |
| 6 | Só o criador pode iniciar a partida | arena/survival/race | PASS (x3) |
| 7 | Iniciar sem os dois prontos é recusado | arena/survival/race | PASS (x3) |
| 8 | Partida inicia para os dois | arena/survival/race | PASS (x3) |
| 9 | Posições se movem nos dois clientes | arena/survival/race | PASS (x3) |
| 10 | Dano sincronizado (HP caiu) | arena | PASS |
| 11 | Resultado chega aos dois jogadores | arena/survival/race | PASS (x3) |
| 12 | Resultado registrado no servidor (win/loss) + XP/moedas | arena/survival/race | PASS (x3) |
| 13 | Revanche funciona (nova partida inicia) | arena/survival/race | PASS (x3) |
| 14 | Desconexão do adversário é avisada | arena/survival/race | PASS (x3) |

Detalhes por modo (última rodada):
- **Arena**: vitória por KO (um jogador zerou o HP do outro) e também por tempo
  (empate quando acaba 90s com HP igual). Dano, cooldowns e skill validados.
- **Sobrevivência**: hazards do servidor (bolas de fogo/meteoros) causaram dano e
  a partida terminou com um sobrevivente (motivo `survival`).
- **Corrida Maluca**: progresso 0→100% sincronizado, obstáculos do servidor
  atrapalharam e o primeiro a 100% venceu (motivo `race`).

## Testes extras (manuais, com scripts)

- `tests/debug-arena.js`: partida arena com log de cada tick — KO aos 6,7s,
  `gameOver` com stats e results, XP +50 vitória / +15 derrota persistidos em
  `server/data/players.json`. PASS.
- Smoke test do cliente (`index.html` + `game.js` + `style.css` servidos pelo
  próprio servidor): 19/19 PASS — hello/profile, erro de código inválido,
  createRoom, joinRoom, bloqueio de startGame sem 2º jogador e sem prontos,
  gameStart, state a 20 Hz, gameOver por W.O. após `leaveRoom`, rematch,
  `reconnectRoom` após desconexão, e os 4 arquivos servidos com HTTP 200.
- W.O. por desconexão (20s sem reconectar): implementado no servidor
  (`WO_AFTER_MS = 20s`) e coberto pelo smoke test via `leaveRoom`.
  O temporizador de 20s em si não foi aguardado de relógio na suíte (o teste
  verifica o aviso imediato `opponentLeft`).

## Bugs encontrados durante os testes (e corrigidos)

1. **`endGame` não emitia `gameOver` quando a partida terminava pelo tick**
   (KO/tempo): o guarda `if (room.game.over) return` barrava a emissão porque
   `finish()` já tinha marcado `game.over = true`. Corrigido para guardar pelo
   `room.state === 'over'`.
2. **Servidor morria no meio do teste**: processos iniciados com `nohup` simples
   eram encerrados quando a sessão do terminal terminava. Nos testes o servidor
   passou a ser iniciado com `setsid nohup ...` (ver README — em uso normal,
   `npm start` num terminal não tem esse problema).
3. **Teste da arena terminava em empate sem dano**: os bots de teste andavam
   sempre em linha reta e o dash da habilidade atravessava o oponente — os dois
   terminavam em paredes opostas sem lutar. Não era bug do jogo (o dash
   atravessar é mecânica legítima); o teste passou a perseguir o adversário
   pela posição do último `state`. Depois da correção: 40/40 PASS.

## O que NÃO foi testado (honesto)

- **2 celulares Android reais**: não foi possível aqui (sem aparelhos). O APK
  foi gerado e validado por assinatura/estrutura (`apksigner verify`, `aapt`),
  mas a instalação em aparelho e a partida entre 2 celulares ainda precisam
  ser feitas pelo Robert seguindo o roteiro do README (seção "Teste em 2
  celulares"). É o passo final obrigatório antes de considerar o jogo pronto.
- **Servidor público no Render**: o `render.yaml` + `Dockerfile` foram criados,
  mas nenhum deploy foi feito (não há conta/servidor público configurado).
  O README explica o deploy passo a passo; a URL padrão do jogo é vazia
  (mesma origem no navegador / obrigatória no APK).
- **WebView real do Android**: o cliente foi validado no protocolo real e
  estaticamente (HTML/CSS/JS), mas não dentro de uma WebView de aparelho.
- **Partida com latência real de internet móvel**: os testes rodaram em
  localhost (latência ~0ms). O netcode é o mesmo, mas o comportamento com
  100–300ms de latência só será visto no teste em 2 celulares.
- **W.O. aguardando os 20s completos de relógio**: o aviso imediato foi
  testado; o timer de 20s em si foi verificado por leitura de código.
