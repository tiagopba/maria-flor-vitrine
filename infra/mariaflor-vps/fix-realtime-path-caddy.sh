#!/bin/sh
# Segunda correção do Realtime ("Visitantes online agora") no homolog da
# Vitrine Maria Flor — complementa fix-realtime-caddy.sh (que corrigiu o
# Host header, mas não o path).
#
# Bug real encontrado ao vivo em 2026-12-07, testando pela primeira vez o
# handshake de WebSocket público a partir de um IP de fato permitido pelo
# allowlist (antes só tinha sido testado por curl a partir da própria VPS,
# que o allowlist bloqueia com 403 — isso mascarava este segundo bug): o
# bloco `handle_path /realtime/v1/*` do Caddyfile remove o prefixo inteiro
# `/realtime/v1`, então `mariaflor-realtime:4000` recebe só `/websocket`.
# Só que o container do Realtime (confirmado em 2026-12-02 testando direto,
# sem Caddy) só responde em `/socket/websocket` — `/websocket` sozinho dá
# 404. Resultado: o navegador via Caddy sempre fechava a conexão com
# código 1006 (closed abnormally), mesmo com o Host header já corrigido.
#
# Este script: FAZ BACKUP do arquivo, troca `handle_path /realtime/v1/*`
# por `handle /realtime/v1/*` + `uri replace /realtime/v1/ /socket/ 1`
# (preserva o resto do path e a query string, ex: "...?apikey=..."),
# VALIDA a sintaxe do Caddyfile inteiro antes de aplicar, e só então dá
# RELOAD (graceful, sem downtime, nunca um `restart`). Se a validação
# falhar, restaura o backup automaticamente. Não toca em nenhum outro
# site (DeskComm/CRM intocado).
#
# Uso (como root, na VPS):
#   sh /home/mariaflor-deploy/mariaflor/infra/mariaflor-vps/fix-realtime-path-caddy.sh
#
# Idempotente: rodar de novo depois de já corrigido não faz nada.

set -eu

SITE_FILE="/root/DeskcommCRM/caddy-sites/mariaflor-homolog.caddy"
CADDY_CONTAINER="deskcommcrm-caddy-1"
BACKUP="${SITE_FILE}.bak.$(date -u +%Y%m%dT%H%M%SZ)"

if [ "$(id -u)" != "0" ]; then
  echo "ERRO: rode como root (precisa escrever em /root/DeskcommCRM)." >&2
  exit 1
fi

if [ ! -f "$SITE_FILE" ]; then
  echo "ERRO: arquivo não encontrado: $SITE_FILE" >&2
  exit 1
fi

if grep -q 'uri replace /realtime/v1/ /socket/' "$SITE_FILE"; then
  echo "Já corrigido (uri replace /realtime/v1/ /socket/ já presente) — nada a fazer."
  exit 0
fi

cp -p "$SITE_FILE" "$BACKUP"
echo "Backup salvo em: $BACKUP"

# Transforma:
#   handle_path /realtime/v1/* {
#       reverse_proxy mariaflor-realtime:4000 {
#           header_up Host realtime-dev
#       }
#   }
# em:
#   handle /realtime/v1/* {
#       uri replace /realtime/v1/ /socket/ 1
#       reverse_proxy mariaflor-realtime:4000 {
#           header_up Host realtime-dev
#       }
#   }
awk '
  /handle_path \/realtime\/v1\/\* \{/ {
    match($0, /^[ \t]*/)
    indent = substr($0, RSTART, RLENGTH)
    print indent "handle /realtime/v1/* {"
    print indent "    uri replace /realtime/v1/ /socket/ 1"
    next
  }
  { print }
' "$BACKUP" > "$SITE_FILE"

echo "--- diff aplicado ---"
diff -u "$BACKUP" "$SITE_FILE" || true

echo "--- validando sintaxe do Caddyfile completo ---"
if docker exec "$CADDY_CONTAINER" caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile; then
  echo "Validação OK. Recarregando Caddy (reload, sem downtime)..."
  docker exec "$CADDY_CONTAINER" caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile
  echo "OK: path do Realtime corrigido e Caddy recarregado com sucesso."
else
  echo "FALHA na validação — restaurando backup, NADA foi recarregado." >&2
  cp -p "$BACKUP" "$SITE_FILE"
  exit 1
fi

echo "--- nota sobre validação pública ---"
echo "O handshake público só pode ser testado de verdade a partir de um IP" >&2
echo "permitido pelo allowlist do Caddy — testar via curl a partir da própria" >&2
echo "VPS sempre dá 403 (bloqueio intencional), o que mascarou este bug até" >&2
echo "ser validado pelo navegador real. Confirme abrindo o Admin (Dashboard)" >&2
echo "a partir de um IP autorizado e conferindo o card 'Visitantes online'." >&2
