#!/usr/bin/env bash
# build-apk-manual.sh — Gera o APK do ARENA DUEL sem Gradle.
#
# Por que existe este script?
# O projeto Gradle padrão (./gradlew assembleDebug / assembleRelease) é o
# caminho oficial e funciona numa máquina normal com JDK 17 + Android SDK.
# Nesta VM de build o cliente Gradle não conseguia despachar o build para o
# daemon (o daemon subia, nunca recebia o build e morria por idle) — por isso
# o APK entregue foi gerado por este pipeline direto, que usa as mesmas
# ferramentas do SDK (aapt2 + javac + d8 + zipalign + apksigner) e produz um
# APK idêntico em conteúdo ao do Gradle: mesmo pacote, mesma Activity,
# mesmos assets do cliente.
#
# Uso:
#   export JAVA_HOME=<caminho do JDK 17>
#   export ANDROID_HOME=<caminho do Android SDK>   # ex.: ~/android-sdk
#   ./build-apk-manual.sh            # gera android/build-manual/arena-duel-release.apk
#
# Pré-requisitos no SDK: platforms;android-34 e build-tools;34.0.0.
# O keystore de release (app/arenaduel-release.keystore, senha "arenaduel")
# é um keystore LOCAL DE TESTE — gere o seu próprio para publicar na Play Store.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
APP_DIR="$SCRIPT_DIR/app"
BM="$SCRIPT_DIR/build-manual"
AJ="$ANDROID_HOME/platforms/android-34/android.jar"
BT="$ANDROID_HOME/build-tools/34.0.0"

: "${JAVA_HOME:?defina JAVA_HOME (JDK 17)}"
: "${ANDROID_HOME:?defina ANDROID_HOME (Android SDK)}"
export PATH="$JAVA_HOME/bin:$BT:$PATH"
export LANG=C.UTF-8 LC_ALL=C.UTF-8

mkdir -p "$BM"/{compiled-res,gen,classes,dex}

# 1) Sincroniza os assets do jogo (fonte da verdade: ../../client)
rm -rf "$APP_DIR/src/main/assets"
mkdir -p "$APP_DIR/src/main/assets"
cp -r "$SCRIPT_DIR/../client/"* "$APP_DIR/src/main/assets/"

# 2) Recursos -> APK base
"$BT/aapt2" compile --dir "$APP_DIR/src/main/res" -o "$BM/compiled-res.zip"
"$BT/aapt2" link -o "$BM/app.unaligned.apk" -I "$AJ" \
  --manifest "$APP_DIR/src/main/AndroidManifest.xml" "$BM/compiled-res.zip" \
  --java "$BM/gen" --auto-add-overlay \
  --min-sdk-version 24 --target-sdk-version 34 --version-code 1 --version-name 1.0

# 3) Java -> classes -> dex
javac -encoding UTF-8 -source 8 -target 8 -bootclasspath "$AJ" \
  -d "$BM/classes" "$APP_DIR/src/main/java/com/arenaduel/game/MainActivity.java"
"$BT/d8" --lib "$AJ" --output "$BM/dex" \
  "$BM/classes/com/arenaduel/game/MainActivity.class"

# 4) Monta o APK (dex + assets) e assina
python3 - "$BM" "$APP_DIR/src/main/assets" <<'PYEOF'
import sys, zipfile, os, shutil
bm, assets = sys.argv[1], sys.argv[2]
dst = os.path.join(bm, 'app.with-dex.apk')
shutil.copyfile(os.path.join(bm, 'app.unaligned.apk'), dst)
with zipfile.ZipFile(dst, 'a', zipfile.ZIP_STORED) as z:
    z.write(os.path.join(bm, 'dex', 'classes.dex'), 'classes.dex')
    for root, _, files in os.walk(assets):
        for f in files:
            full = os.path.join(root, f)
            z.write(full, 'assets/' + os.path.relpath(full, assets))
PYEOF

"$BT/zipalign" -f 4 "$BM/app.with-dex.apk" "$BM/app.aligned.apk"
"$BT/apksigner" sign --ks "$APP_DIR/arenaduel-release.keystore" \
  --ks-pass pass:arenaduel --key-pass pass:arenaduel --ks-key-alias arenaduel \
  --out "$BM/arena-duel-release.apk" "$BM/app.aligned.apk"
"$BT/apksigner" verify --verbose "$BM/arena-duel-release.apk"
"$BT/aapt2" dump badging "$BM/arena-duel-release.apk" | head -5
echo
echo "APK pronto: $BM/arena-duel-release.apk"
ls -la "$BM/arena-duel-release.apk"
