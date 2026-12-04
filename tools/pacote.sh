#!/usr/bin/env bash
# Gera o zip da Chrome Web Store só com o que a extensão executa.
# Uso: tools/pacote.sh  ->  loja/kipa-<versão>.zip
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$ROOT/loja"
TMP="$(mktemp -d)"
trap 'rm -r "$TMP"' EXIT
VER="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["version"])' "$ROOT/manifest.json")"
mkdir -p "$OUT" "$TMP/kipa"
cp -r "$ROOT/src" "$ROOT/canvas" "$ROOT/icons" "$TMP/kipa/"
# Sobras locais que não entram: cópias de segurança, folha de estudo, dados de teste.
find "$TMP/kipa" \( -name '*.bak-*' -o -name '_folha.png' -o -name 'dev-seed.jsonl' -o -name '__pycache__' \) -prune -exec rm -r {} +
# A loja assina o pacote com a chave dela: o campo "key" só serve para fixar o id em desenvolvimento.
python3 - "$ROOT/manifest.json" "$TMP/kipa/manifest.json" <<'PY'
import json, sys
m = json.load(open(sys.argv[1]))
m.pop("key", None)
json.dump(m, open(sys.argv[2], "w"), ensure_ascii=False, indent=2)
PY
ZIP="$OUT/kipa-$VER.zip"
[ -e "$ZIP" ] && unlink "$ZIP"
(cd "$TMP/kipa" && zip -qr "$ZIP" .)
echo "$ZIP"
unzip -l "$ZIP" | tail -1
