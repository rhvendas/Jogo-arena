# ARENA DUEL — Jogo multiplayer online 1v1 para Android

Batalha de arena em tempo real entre dois jogadores, em celulares diferentes,
em cidades/redes diferentes. Um cria uma sala privada com um código de 6
caracteres, o outro digita o código e entra. Os dois jogam ao mesmo tempo,
com o servidor validando tudo (posição, ataque, dano e resultado).

## O que está neste projeto

```
arena-duel/
├── server/                 # Backend autoritativo (Node.js + Express + Socket.IO)
│   ├── index.js            # Salas, lobby, reconexão, W.O., registro de resultado
│   ├── game.js             # Lógica do jogo no servidor (tick 20 Hz, 3 modos)
│   ├── store.js            # Perfis e histórico (server/data/players.json)
│   └── package.json        # npm start
├── client/                 # Jogo (HTML5 Canvas + JS vanilla + socket.io local)
│   ├── index.html          # Menu, criar/entrar em sala, lobby, jogo, resultado,
│   │                       # personalizar, estatísticas, configurações
│   ├── style.css           # Visual neon mobile
│   ├── game.js             # Conexão, joystick touch, renderização, sons WebAudio
│   └── vendor/socket.io.min.js   # socket.io-client (local, sem CDN)
├── android/                # Projeto Android (WebView em tela cheia)
│   ├── app/src/main/java/com/arenaduel/game/MainActivity.java
│   ├── app/src/main/AndroidManifest.xml
│   ├── build.gradle / settings.gradle / gradlew   # build oficial com Gradle
│   └── build-apk-manual.sh  # build alternativo sem Gradle (aapt2+d8)
├── tests/
│   ├── test-two-clients.js # Suíte de integração (2 clientes reais)
│   ├── debug-arena.js      # Diagnóstico de uma partida arena
│   └── repro-arena.js      # Reprodução do caso "dash atravessa oponente"
├── render.yaml             # Deploy grátis no Render
├── Dockerfile              # Imagem do servidor
└── TESTES.md               # Resultados reais dos testes
```

## Modos de jogo (todos online, mesmo netcode)

1. **Batalha de Arena** — arena top-down, HP 100, ataque corpo a corpo, defesa
   (reduz 70% do dano), habilidade (dash + golpe forte, cooldown 8s). Vence quem
   zerar o HP do outro ou tiver mais HP em 90 segundos.
2. **Sobrevivência** — bolas de fogo e meteoros (com aviso no chão) caem na
   arena; a dificuldade aumenta com o tempo. Vence quem viver mais.
3. **Corrida Maluca** — pista com 2 raias; segure para cima para avançar,
   desvie dos obstáculos móveis (batida = -4% de progresso + 1s de atordoamento).
   Vence quem chegar a 100% primeiro.

## Regras do multiplayer (servidor autoritativo)

- O cliente envia só **intenções** (`input`: direção, ataque, defesa, habilidade).
  Posição, colisão, dano, hazards, obstáculos, vitória e resultado são calculados
  **no servidor**, a 20 Hz. O cliente nunca decide o resultado.
- Sala privada: no máximo 2 jogadores; o terceiro é recusado com
  "Sala cheia". Código de 6 caracteres (sem 0/O/1/I para não confundir).
- Lobby com PRONTO nos dois + INICIAR só para o criador.
- Reconexão: se a internet cair, o jogador pode voltar à sala/partida em até
  60s (o jogo reenvia o estado atual). Se o adversário sumir por 20s durante a
  partida, o outro vence por W.O. Sair da sala no meio da partida também é W.O.
- Perfil (nome, avatar, cor, nível, XP, moedas, vitórias/derrotas, histórico)
  salvo **no servidor** (`server/data/players.json`): vitória +50 XP/+20 moedas,
  derrota +15/+5, empate +25/+10. Nível = 1 + XP/200.
- Sem segredos no código e sem chaves no APK. O servidor não usa nenhuma
  credencial.

## Rodar o servidor local (teste no PC)

```bash
cd server
npm install
npm start          # http://localhost:3000  (o cliente é servido em /)
```

Também dá para abrir o jogo no navegador em `http://localhost:3000` — funciona
com teclado (WASD/setas movem, J ataque, K defesa, L habilidade) e com mouse/
touch. Dois navegadores (ou abas anônimas) já jogam entre si.

## Publicar o servidor grátis no Render

1. Suba este projeto para um repositório no GitHub.
2. No [Render](https://dashboard.render.com), **New → Web Service**, conecte o
   repositório. O `render.yaml` já define tudo: plano **free**, `npm install` +
   `npm start` na pasta `server`, Node 20.
   - Ou configure manualmente: Root Directory `server`, Build Command
     `npm install`, Start Command `npm start`.
3. Ao terminar, o Render dá uma URL, ex.: `https://arena-duel.onrender.com`.
   Anote ela — é a URL que os celulares vão usar.
4. Atenção ao plano free: o serviço **dorme após inatividade** e a primeira
   conexão pode demorar ~30–60s para acordar. É normal; espere o jogo
   conectar (o indicador de conexão mostra Online/Offline).

## Instalar o APK em 2 celulares

1. Copie `arena-duel.apk` para os dois celulares (WhatsApp, cabo USB, Drive…).
2. No celular, toque no APK e autorize **"Instalar apps desconhecidos"**
   quando o Android pedir. O app precisa de internet (Wi-Fi ou dados móveis).
3. **Antes de jogar, configure o servidor no jogo** (só precisa fazer uma vez
   por celular): abra o ARENA DUEL → **Configurações → Servidor** e digite a
   URL do servidor publicado, ex.: `https://arena-duel.onrender.com`
   (sem barra no final). Toque em **SALVAR E RECONECTAR** e espere o indicador
   ficar **Online**.
   - Para testar em casa, sem publicar: use a URL do seu PC na mesma rede
     Wi-Fi, ex.: `http://192.168.0.10:3000` (descubra o IP com `ip addr` no PC
     e deixe o servidor rodando). O app aceita `http://` local.
   - Sem URL configurada, o APK **não conecta** (ele roda de `file://`, sem
     origem de servidor) e o jogo avisa isso na tela — não é bug.
4. No celular 1: **CRIAR SALA** → escolha o modo → anote o código de 6 letras
   (botão COPIAR ou COMPARTILHAR).
5. No celular 2: **ENTRAR EM UMA SALA** → digite o código → **ENTRAR**.
6. No lobby, os dois tocam em **PRONTO**; o criador toca em **INICIAR PARTIDA**.
7. Jogue com o joystick virtual (esquerda) e os botões ATAQUE / DEFESA
   (segurar) / HABILIDADE (direita). Ao final aparece o resultado nos dois
   celulares, com **JOGAR NOVAMENTE** (revanche) e **VOLTAR AO MENU**.

## Roteiro de teste dos 10 passos (do pedido)

1. Jogador A cria uma sala no celular 1. → 2. O sistema gera um código. →
   3. Jogador B abre o jogo no celular 2. → 4. B digita o código. →
   5. Os dois aparecem no mesmo lobby. → 6. A inicia a partida. →
   7. Os dois jogam simultaneamente. → 8. As ações aparecem nos dois celulares
   (posição, HP, ataques, efeitos). → 9. Ao terminar, o resultado aparece para
   ambos. → 10. Os dois iniciam outra partida (JOGAR NOVAMENTE).
   Repita com um celular no Wi-Fi e o outro nos dados móveis.

## Gerar o APK novamente (a partir do código)

**Caminho oficial (Gradle)** — precisa de JDK 17 + Android SDK
(platforms;android-34, build-tools;34.0.0):

```bash
cd android
export JAVA_HOME=<JDK 17> ANDROID_HOME=<Android SDK>
./gradlew assembleDebug     # app/build/outputs/apk/debug/app-debug.apk
./gradlew assembleRelease   # assinado com app/arenaduel-release.keystore
```

**Caminho alternativo (sem Gradle)** — mesmo resultado, com as ferramentas do
SDK diretamente (foi assim que o APK entregue foi gerado nesta VM, porque o
daemon do Gradle não despachava o build aqui — ver TESTES.md):

```bash
cd android
export JAVA_HOME=<JDK 17> ANDROID_HOME=<Android SDK>
./build-apk-manual.sh       # android/build-manual/arena-duel-release.apk
```

O keystore `app/arenaduel-release.keystore` (senha `arenaduel`) é um keystore
**local de teste**. Para publicar na Play Store, gere o seu próprio keystore e
troque as senhas em `app/build.gradle`.

Detalhes do APK entregue: pacote `com.arenaduel.game`, versionCode 1,
versionName 1.0, minSdk 24 (Android 7.0+), targetSdk 34, ~150 KB, assinado
(esquemas v2+v3), verificado com `apksigner verify`.

## Testes

```bash
# Terminal 1: servidor
cd server && npm start
# Terminal 2: suíte (2 clientes reais, 3 modos + erros + revanche + desconexão)
node tests/test-two-clients.js
```

Resultado: **40 PASS / 0 FAIL** (ver `TESTES.md`).

## Limites honestos

- **Não testado em 2 celulares reais**: o APK foi gerado e validado por
  assinatura/estrutura, e o multiplayer foi testado com 2 clientes reais
  contra o servidor — mas a instalação em aparelho e a partida entre 2
  celulares ainda precisam ser feitas seguindo o roteiro acima.
- **Sem servidor público no ar**: não há URL pública configurada; o campo de
  servidor vem vazio por padrão. Publique no Render (acima) e configure a URL
  no jogo.
- **Render free dorme**: a primeira conexão após inatividade demora ~1 minuto.
- **Latência**: os testes rodaram em localhost (~0ms). Com 100–300ms de
  internet móvel o jogo continua jogável (o servidor é a autoridade e envia o
  estado a 20 Hz), mas o comportamento real com latência só será visto no
  teste em 2 celulares.
- **Persistência**: perfis e histórico ficam em `server/data/players.json`
  (arquivo JSON no servidor). É suficiente para testes; para produção, troque
  por um banco (o `store.js` é o único arquivo a trocar).
- **Sem matchmaking**: não há fila de adversários aleatórios — o jogo é por
  código de sala privada, como pedido.
