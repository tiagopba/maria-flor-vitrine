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

echo "--- validando handshake público do Realtime (visitantes online) ---"
# Checagem read-only: refaz o mesmo handshake de WebSocket que o navegador
# faz para o canal de presença público (site-presence-v1), mas contra o
# domínio público (não o container interno), confirmando que a correção
# também vale fim-a-fim. Nunca imprime ANON_KEY.
ENV_FILE="/home/mariaflor-deploy/mariaflor/.env.mariaflor"
if [ -f "$ENV_FILE" ]; then
  PUBLIC_URL=$(grep -E '^SUPABASE_PUBLIC_URL=' "$ENV_FILE" | cut -d= -f2-)
  ANON_KEY=$(grep -E '^ANON_KEY=' "$ENV_FILE" | cut -d= -f2-)
  if [ -n "$PUBLIC_URL" ] && [ -n "$ANON_KEY" ]; then
    WS_KEY=$(openssl rand -base64 16)
    HS=$(curl -s -o /dev/null -w "%{http_code}" -N --max-time 5 \
      -H "Connection: Upgrade" -H "Upgrade: websocket" \
      -H "Sec-WebSocket-Version: 13" -H "Sec-WebSocket-Key: $WS_KEY" \
      "${PUBLIC_URL}/realtime/v1/websocket?apikey=${ANON_KEY}&vsn=1.0.0")
    if [ "$HS" = "101" ]; then
      echo "OK: handshake público retornou 101 Switching Protocols — visitantes online deve funcionar."
    else
      echo "ATENÇÃO: handshake público retornou HTTP $HS (esperado 101). Verifique manualmente (abrir o site em duas abas e checar o card 'Visitantes online' no Admin) antes de considerar resolvido." >&2
    fi
  else
    echo "AVISO: não encontrei SUPABASE_PUBLIC_URL/ANON_KEY em $ENV_FILE — pulei a validação automática do handshake público; confira manualmente." >&2
  fi
else
  echo "AVISO: $ENV_FILE não encontrado — pulei a validação automática do handshake público; confira manualmente." >&2
fi
