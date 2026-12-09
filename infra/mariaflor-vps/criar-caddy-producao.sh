#!/bin/sh
# Publica o site de produção (www.modamariaflor.com.br + redirect do
# apex) no Caddy que já serve o DeskComm e o homolog da Maria Flor —
# mesmo mecanismo de extensão documentado em
# /root/DeskcommCRM/caddy-sites/README.caddy. Não remove nem altera
# mariaflor-homolog.caddy nem nenhum outro site.
#
# Copia infra/mariaflor-vps/mariaflor-producao.caddy (ver esse arquivo
# pros detalhes/diferenças em relação ao homolog) pra
# /root/DeskcommCRM/caddy-sites/mariaflor-producao.caddy, VALIDA a
# sintaxe do Caddyfile inteiro antes de aplicar, e só então dá RELOAD
# (graceful, sem downtime, nunca restart). Se a validação falhar,
# remove o arquivo novo e não recarrega nada.
#
# Seguro rodar ANTES do corte de DNS: o domínio ainda resolve pra
# Vercel, então nenhum tráfego real chega aqui por este site; o Caddy
# só vai tentar (e por ora falhar) emitir o certificado TLS em segundo
# plano até o DNS apontar pra esta VPS — não afeta DeskComm nem o
# homolog.
#
# Uso (como root, na VPS):
#   sh /home/mariaflor-deploy/mariaflor/infra/mariaflor-vps/criar-caddy-producao.sh
#
# Idempotente: rodar de novo depois de já aplicado só reaplica o mesmo
# conteúdo (sobrescreve, valida, reload) — sem efeito adicional se o
# arquivo fonte não mudou.

set -eu

REPO_FILE="/home/mariaflor-deploy/mariaflor/infra/mariaflor-vps/mariaflor-producao.caddy"
SITE_FILE="/root/DeskcommCRM/caddy-sites/mariaflor-producao.caddy"
CADDY_CONTAINER="deskcommcrm-caddy-1"

if [ "$(id -u)" != "0" ]; then
  echo "ERRO: rode como root (precisa escrever em /root/DeskcommCRM)." >&2
  exit 1
fi

if [ ! -f "$REPO_FILE" ]; then
  echo "ERRO: não encontrei $REPO_FILE" >&2
  exit 1
fi

PREV_EXISTED=0
if [ -f "$SITE_FILE" ]; then
  PREV_EXISTED=1
  BACKUP="${SITE_FILE}.bak.$(date -u +%Y%m%dT%H%M%SZ)"
  cp -p "$SITE_FILE" "$BACKUP"
  echo "Backup do arquivo existente salvo em: $BACKUP"
fi

cp "$REPO_FILE" "$SITE_FILE"
echo "Copiado: $REPO_FILE -> $SITE_FILE"

echo "--- validando sintaxe do Caddyfile completo ---"
if docker exec "$CADDY_CONTAINER" caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile; then
  echo "Validação OK. Recarregando Caddy (reload, sem downtime)..."
  docker exec "$CADDY_CONTAINER" caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile
  echo "OK: site de produção publicado e Caddy recarregado com sucesso."
  echo "DeskComm e homolog não foram tocados."
else
  echo "FALHA na validação." >&2
  if [ "$PREV_EXISTED" = "1" ]; then
    cp -p "$BACKUP" "$SITE_FILE"
    echo "Arquivo anterior restaurado. Nada foi recarregado." >&2
  else
    rm -f "$SITE_FILE"
    echo "Arquivo novo removido. Nada foi recarregado." >&2
  fi
  exit 1
fi

echo ""
echo "--- próximo passo ---"
echo "O certificado TLS só é emitido quando o DNS oficial apontar pra esta" >&2
echo "VPS (187.53.121.88). Até lá, é normal ver tentativas de emissão" >&2
echo "falhando no log do Caddy para www.modamariaflor.com.br — não é um" >&2
echo "problema a corrigir agora." >&2
