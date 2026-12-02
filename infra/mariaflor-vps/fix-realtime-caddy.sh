#!/bin/sh
# Corrige o Realtime ("Visitantes online agora") no homolog da Vitrine Maria
# Flor: o self-hosted Realtime (supabase/realtime) roda em modo multi-tenant
# e resolve o tenant pelo header Host da conexão, não pela apikey. O
# SEED_SELF_HOST do container sempre cria um tenant com external_id fixo
# "realtime-dev" (confirmado em 2026-11-26 e novamente em 2026-12-02 via
# `select external_id from _realtime.tenants`). O Caddyfile atual do site
# (mariaflor-homolog.caddy) encaminha pra mariaflor-realtime:4000 sem
# sobrescrever o Host, então o Realtime recebe o Host público
# (homolog-mariaflor.modamariaflor.com.br) e responde 404 "Tenant not
# found" pro handshake de WebSocket — confirmado ao vivo testando o mesmo
# handshake direto no container com e sem `Host: realtime-dev` (sem =
# 404 JSON "Tenant not found"; com = 101 Switching Protocols).
#
# Este script: FAZ BACKUP do arquivo, aplica a correção (adiciona
# `header_up Host realtime-dev` dentro do bloco reverse_proxy do Realtime),
# VALIDA a sintaxe do Caddyfile inteiro antes de aplicar, e só então dá
# RELOAD (graceful, sem derrubar conexões ativas, sem reiniciar o
# container) — nunca um `restart`. Se a validação falhar, restaura o
# backup automaticamente e não faz reload nenhum. Não toca em nenhum outro
# site (DeskComm/CRM intocado — só o bloco do Realtime do mariaflor-homolog
# é alterado).
#
# Uso (como root, na VPS):
#   sh /home/mariaflor-deploy/mariaflor/infra/mariaflor-vps/fix-realtime-caddy.sh
#
# Idempotente: rodar de novo depois de já corrigido não faz nada (detecta
# que o header_up já existe e sai sem alterar nada).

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

if grep -q 'header_up Host realtime-dev' "$SITE_FILE"; then
  echo "Já corrigido (header_up Host realtime-dev já presente) — nada a fazer."
  exit 0
fi

cp -p "$SITE_FILE" "$BACKUP"
echo "Backup salvo em: $BACKUP"

# Transforma:
#   handle_path /realtime/v1/* {
#       reverse_proxy mariaflor-realtime:4000
#   }
# em:
#   handle_path /realtime/v1/* {
#       reverse_proxy mariaflor-realtime:4000 {
#           header_up Host realtime-dev
#       }
#   }
awk '
  /handle_path \/realtime\/v1\/\* \{/ { in_block=1 }
  in_block && /reverse_proxy mariaflor-realtime:4000$/ {
    match($0, /^[ \t]*/)
    indent = substr($0, RSTART, RLENGTH)
    print indent "reverse_proxy mariaflor-realtime:4000 {"
    print indent "    header_up Host realtime-dev"
    print indent "}"
    in_block = 0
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
  echo "OK: Realtime corrigido e Caddy recarregado com sucesso."
else
  echo "FALHA na validação — restaurando backup, NADA foi recarregado." >&2
  cp -p "$BACKUP" "$SITE_FILE"
  exit 1
fi
