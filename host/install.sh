#!/usr/bin/env bash
# Registra o host nativo do Kipa para o Chrome/Chromium DESTE usuário e põe a CLI `kipa` no PATH.
# Rode depois de deixar a pasta da extensão no lugar definitivo (o registro guarda o caminho absoluto).
# Desfazer: host/install.sh --remove
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
NAME="com.kipa.host"
# Um id por linha: o da Chrome Web Store e o da cópia de desenvolvimento.
ORIGINS="$(grep -oE '^[a-p]{32}' "$HERE/extension-id.txt" | sed 's|.*|"chrome-extension://&/"|' | paste -sd, - | sed 's/,/, /g')"
[[ -n "$ORIGINS" ]] || { echo "host/extension-id.txt sem id válido"; exit 1; }
# Linux (Chrome, Chromium, Brave) e macOS (Chrome, Chromium). Só registra onde o navegador existe.
DIRS=("$HOME/.config/google-chrome/NativeMessagingHosts" "$HOME/.config/chromium/NativeMessagingHosts"
      "$HOME/.config/BraveSoftware/Brave-Browser/NativeMessagingHosts"
      "$HOME/Library/Application Support/Google/Chrome/NativeMessagingHosts"
      "$HOME/Library/Application Support/Chromium/NativeMessagingHosts")
BIN="$HOME/.local/bin/kipa"
# Nomes de antes da troca para Kipa: o registro e o link antigos saem na instalação e na remoção.
OLD_NAME="com.salvos_canvas.host"
OLD_BIN="$HOME/.local/bin/salvos"
drop_old() {
  for d in "${DIRS[@]}"; do
    [[ -f "${d:?}/$OLD_NAME.json" ]] && unlink "${d:?}/$OLD_NAME.json"
  done
  if [[ -L "$OLD_BIN" && "$(readlink "$OLD_BIN")" == */tools/salvos ]]; then unlink "$OLD_BIN"; fi
  return 0
}

if [[ "${1:-}" == "--remove" ]]; then
  drop_old
  for d in "${DIRS[@]}"; do
    [[ -f "${d:?}/${NAME:?}.json" ]] && unlink "${d:?}/${NAME:?}.json"
  done
  [[ -L "$BIN" ]] && unlink "$BIN"
  echo "Removido. Os dados em ~/.local/share/kipa ficaram intactos."
  exit 0
fi

drop_old
chmod +x "$HERE/kipa_host.py" "$HERE/../tools/kipa"
for d in "${DIRS[@]}"; do
  [[ -d "$(dirname "$d")" ]] || continue
  mkdir -p "$d"
  cat > "$d/$NAME.json" <<JSON
{
  "name": "$NAME",
  "description": "Kipa: grava os salvos do X em arquivo local",
  "path": "$HERE/kipa_host.py",
  "type": "stdio",
  "allowed_origins": [$ORIGINS]
}
JSON
  echo "Host registrado em $d/$NAME.json"
done
mkdir -p "$(dirname "$BIN")"
if [[ ! -e "$BIN" || -L "$BIN" ]]; then ln -sfn "$HERE/../tools/kipa" "$BIN"; echo "CLI: $BIN"; else echo "Já existe $BIN que não é link; não mexi."; fi
echo "Pronto. Recarregue a extensão em chrome://extensions; o arquivo aparece em ~/.local/share/kipa/kipa.json"
