#!/usr/bin/env bash
# Instalação de uma vez só. Pode ser rodada por uma pessoa ou por um agente, quantas vezes for preciso.
#   ./setup.sh             instala o que faltar e mostra o estado
#   ./setup.sh --check     só mostra o estado, em JSON (não muda nada)
#   ./setup.sh --uninstall desfaz (os dados em ~/.local/share/kipa ficam)
# Não pede senha, não usa sudo, não instala programa no sistema. Só escreve na pasta do usuário.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DATA="${XSC_DATA_DIR:-$HOME/.local/share/kipa}"
UNIT="$HOME/.config/systemd/user/kipa.service"
PORT=4977
OLD_DATA="$HOME/.local/share/salvos-canvas"
OLD_UNIT="$HOME/.config/systemd/user/salvos-canvas.service"
# Quem instalou antes da troca de nome: os dados mudam de pasta e o serviço antigo sai.
migrate_old() {
  if [[ -z "${XSC_DATA_DIR:-}" && -d "$OLD_DATA" && ! -e "$DATA" ]]; then mv "$OLD_DATA" "$DATA"; echo "    dados levados de $OLD_DATA para $DATA"; fi
  if [[ -f "$DATA/salvos.json" && ! -e "$DATA/kipa.json" ]]; then mv "$DATA/salvos.json" "$DATA/kipa.json"; echo "    arquivo de dados agora é $DATA/kipa.json"; fi
  if [[ -f "$OLD_UNIT" ]]; then
    have systemctl && systemctl --user disable --now salvos-canvas 2>/dev/null || true
    unlink "$OLD_UNIT"
    have systemctl && systemctl --user daemon-reload || true
    echo "    serviço antigo (salvos-canvas) desligado"
  fi
  return 0
}
MODE="${1:-install}"

have() { command -v "$1" >/dev/null 2>&1; }
host_registered() {
  for d in "$HOME/.config/google-chrome" "$HOME/.config/chromium" "$HOME/.config/BraveSoftware/Brave-Browser" \
           "$HOME/Library/Application Support/Google/Chrome" "$HOME/Library/Application Support/Chromium"; do
    [[ -f "$d/NativeMessagingHosts/com.kipa.host.json" ]] && return 0
  done
  return 1
}
server_up() { curl -fsS --max-time 2 "http://127.0.0.1:$PORT/ping" 2>/dev/null | grep -q kipa; }
named_url_up() { curl -fsSk --max-time 3 "https://kipa.localhost/ping" 2>/dev/null | grep -q kipa; }
posts() { python3 -c "import json,sys; print(json.load(open(sys.argv[1]))['count'])" "$DATA/kipa.json" 2>/dev/null || echo 0; }
updated() { python3 -c "import json,sys; print(json.load(open(sys.argv[1]))['updatedAt'])" "$DATA/kipa.json" 2>/dev/null || echo ""; }

state() {
  local url="chrome-extension (página interna)"
  if named_url_up; then url="https://kipa.localhost"; elif server_up; then url="http://kipa.localhost:$PORT"; fi
  cat <<JSON
{
  "pasta_da_extensao": "$HERE",
  "node": $(have node && echo true || echo false),
  "python3": $(have python3 && echo true || echo false),
  "host_nativo_registrado": $(host_registered && echo true || echo false),
  "cli_kipa": $(have kipa && echo true || echo false),
  "skill_agentes": $([[ -L "$HOME/.claude/skills/kipa" || -L "$HOME/.agents/skills/kipa" ]] && echo true || echo false),
  "servidor_local": $(server_up && echo true || echo false),
  "endereco_do_canvas": "$url",
  "posts_no_arquivo": $(posts),
  "arquivo_atualizado_em": "$(updated)",
  "arquivo_de_dados": "$DATA/kipa.json"
}
JSON
}

if [[ "$MODE" == "--check" ]]; then state; exit 0; fi

if [[ "$MODE" == "--uninstall" ]]; then
  if have systemctl && [[ -f "$UNIT" ]]; then
    systemctl --user disable --now kipa 2>/dev/null || true
    unlink "${UNIT:?}"
    systemctl --user daemon-reload || true
  fi
  if [[ -f "$OLD_UNIT" ]]; then systemctl --user disable --now salvos-canvas 2>/dev/null || true; unlink "$OLD_UNIT"; fi
  "$HERE/host/install.sh" --remove
  for d in "$HOME/.claude/skills" "$HOME/.agents/skills"; do
    [[ -L "$d/kipa" && "$(readlink "$d/kipa")" == "$HERE/skills/kipa" ]] && unlink "$d/kipa"
  done
  echo "Desinstalado. Remova a extensão em chrome://extensions. Dados preservados em $DATA."
  exit 0
fi

have python3 || { echo "Falta python3 (necessário para o arquivo que os agentes leem)."; exit 1; }
have node || echo "Aviso: sem node o canvas abre só pela página interna da extensão (funciona, mas sem endereço próprio)."

echo "1/3 Host nativo e comando 'kipa'"
migrate_old
"$HERE/host/install.sh"

host_registered || echo "    Aviso: nenhum Chrome, Chromium ou Brave encontrado nesta conta. Abra o navegador uma vez e rode ./setup.sh de novo."

echo "    skill 'kipa' para agentes"
for d in "$HOME/.claude/skills" "$HOME/.agents/skills"; do
  [[ -d "$d" ]] || continue
  if [[ -L "$d/kipa" && "$(readlink "$d/kipa")" == "$HERE/skills/kipa" ]]; then echo "      $d/kipa já ligada"
  elif [[ -e "$d/kipa" ]]; then echo "      $d/kipa já existe e não é do Kipa; deixei como está"
  else ln -s "$HERE/skills/kipa" "$d/kipa" && echo "      ligada em $d/kipa"; fi
done

echo "2/3 Servidor local do canvas"
if server_up; then
  echo "    já está no ar"
elif have node && have systemctl; then
  mkdir -p "$(dirname "$UNIT")"
  NODE="$(command -v node)"
  if have portless; then
    START="$(command -v portless) kipa --app-port $PORT $NODE $HERE/server/serve.mjs --port $PORT"
  else
    START="$NODE $HERE/server/serve.mjs --port $PORT"
  fi
  cat > "$UNIT" <<UNITFILE
# Kipa: serve o canvas e o arquivo de dados só em 127.0.0.1. Gerado por setup.sh.
# Desligar: systemctl --user disable --now kipa
[Unit]
Description=Kipa
After=network.target

[Service]
Type=simple
WorkingDirectory=$HERE
Environment=PORTLESS_SYNC_HOSTS=0
ExecStart=$START
SuccessExitStatus=143
Nice=5
Restart=on-failure
RestartSec=3

[Install]
WantedBy=default.target
UNITFILE
  systemctl --user daemon-reload
  systemctl --user enable --now kipa
  for _ in 1 2 3 4 5 6; do server_up && break; sleep 1; done
  server_up && echo "    no ar" || echo "    não subiu; veja: journalctl --user -u kipa -n 20"
else
  echo "    pulado (sem node ou sem systemd): a extensão usa a página interna dela."
  have node && echo "    Para subir à mão: node $HERE/server/serve.mjs"
fi

echo "3/3 Estado"
state
cat <<TXT

Falta só o passo que o navegador não deixa automatizar:
  1. Abra chrome://extensions
  2. Ligue "Modo do desenvolvedor"
  3. "Carregar sem compactação" e escolha: $HERE
Com a sessão do X aberta nesse navegador, a extensão lê os salvos sozinha (leva de 1 a 3 minutos).
Depois rode: ./setup.sh --check   (posts_no_arquivo deve passar de zero)
TXT
