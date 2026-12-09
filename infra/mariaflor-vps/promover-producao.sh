#!/bin/sh
# Promove este ambiente (hoje servindo só homolog-mariaflor.*) pra
# produção: troca SUPABASE_PUBLIC_URL pro domínio oficial (afeta auth,
# storage e web — ver docker-compose.yml, API_EXTERNAL_URL/GOTRUE_SITE_URL/
# GOTRUE_URI_ALLOW_LIST/STORAGE_PUBLIC_URL/NEXT_PUBLIC_SUPABASE_URL, todos
# derivados dessa única variável), confirma Pixel real + sem Test Event
# Code, e recria auth -> storage -> web nessa ordem usando a imagem já
# pré-buildada por preparar-imagem-producao.sh (NENHUM build acontece
# aqui — de propósito, pra esta etapa ser rápida dentro da janela de
# manutenção), com healthcheck e rollback automático se algo não ficar
# saudável. Nunca um `restart`. Não toca no DeskComm nem em nenhum outro
# container fora do prefixo mariaflor-.
#
# Pré-requisito: já ter rodado preparar-imagem-producao.sh (builda
# "mariaflor-web:producao" antecipadamente, sem afetar o homolog em
# funcionamento) — se a imagem não existir, este script falha rápido no
# passo 4, antes de tocar em qualquer container.
#
# IMPORTANTE SOBRE SEQUÊNCIA (ler antes de rodar):
#   Depois de rodar este script, auth/storage/web passam a responder com
#   base em www.modamariaflor.com.br — mas esse domínio só resolve pra
#   esta VPS DEPOIS da troca de DNS. Entre rodar este script e a troca de
#   DNS, o homolog-mariaflor.* (ainda apontado pra esta mesma stack) vai
#   parar de funcionar corretamente (links de e-mail, SDK do navegador
#   etc. vão apontar pro domínio oficial, que ainda não resolve aqui).
#   Por isso: rode este script só IMEDIATAMENTE ANTES da troca de DNS
#   (mesma janela), nunca dias antes. criar-caddy-producao.sh (que só
#   adiciona o site, não troca nada que já estava funcionando) é seguro
#   rodar bem antes; este aqui não.
#
# Não executa a sincronização final de dados nem ativa o modo manutenção
# da Vercel — isso é feito antes deste script, separadamente (ver
# docs/plano-corte-definitivo.md §6.1-6.2). Não troca o DNS (ação do
# usuário, sempre).
#
# Uso (como mariaflor-deploy, SEM sudo — pede o token CAPI de forma
# oculta, nunca aparece na tela/histórico/log):
#   sh /home/mariaflor-deploy/mariaflor/infra/mariaflor-vps/promover-producao.sh

set -eu

DEPLOY_DIR="/home/mariaflor-deploy/mariaflor"
ENV_FILE="${DEPLOY_DIR}/.env.mariaflor"
PROD_URL="https://www.modamariaflor.com.br"

cleanup() { unset CAPI_TOKEN 2>/dev/null; rm -f "${ENV_FILE}.new."* 2>/dev/null || true; }
trap cleanup EXIT INT TERM

cd "$DEPLOY_DIR"

if [ ! -f "$ENV_FILE" ]; then
  echo "ERRO: não encontrei $ENV_FILE" >&2
  exit 1
fi

echo "=== 1/6: token CAPI (oculto) ==="
if grep -q '^META_CONVERSIONS_API_TOKEN=.\+' "$ENV_FILE"; then
  echo "META_CONVERSIONS_API_TOKEN já preenchido em .env.mariaflor — mantendo o valor atual."
  CAPI_TOKEN=""
else
  stty -echo
  printf "META_CONVERSIONS_API_TOKEN (o mesmo token CAPI já usado em produção na Vercel, Enter pra confirmar): "
  IFS= read -r CAPI_TOKEN
  stty echo
  printf "\n"
  if [ -z "$CAPI_TOKEN" ]; then
    echo "ERRO: token vazio — abortando, nada foi alterado." >&2
    exit 1
  fi
fi

echo "=== 2/6: gravando .env.mariaflor (com backup) ==="
BACKUP="${ENV_FILE}.bak.$(date -u +%Y%m%dT%H%M%SZ)"
cp -p "$ENV_FILE" "$BACKUP"
echo "Backup: $BACKUP"

# IMPORTANTE: este script roda com #!/bin/sh (dash na VPS, não bash) —
# "$'\n'" é sintaxe ANSI-C exclusiva do bash; em dash ela NÃO produz uma
# quebra de linha real, produz os 4 caracteres literais $, \, n (testado
# ao vivo nesta sessão: `X="a"$'\n'"b"` em dash dá "a$\nb", 5 bytes, não
# "a\nb"). Era isso que corrompia .env.mariaflor numa linha só e fazia o
# Docker Compose reportar "variável não definida" em cascata. Por isso
# aqui escreve linha a linha com printf (uma linha real por chamada),
# nunca concatenando em memória com $'\n'.
NEW_ENV_FILE="${ENV_FILE}.new.$$"
: > "$NEW_ENV_FILE"
while IFS= read -r line || [ -n "$line" ]; do
  case "$line" in
    SUPABASE_PUBLIC_URL=*) printf '%s\n' "SUPABASE_PUBLIC_URL=${PROD_URL}" >> "$NEW_ENV_FILE" ;;
    NEXT_PUBLIC_META_PIXEL_ID=*) printf '%s\n' "NEXT_PUBLIC_META_PIXEL_ID=820647316924811" >> "$NEW_ENV_FILE" ;;
    META_TEST_EVENT_CODE=*) printf '%s\n' "META_TEST_EVENT_CODE=" >> "$NEW_ENV_FILE" ;;
    META_CONVERSIONS_API_TOKEN=*)
      if [ -n "$CAPI_TOKEN" ]; then
        printf '%s\n' "META_CONVERSIONS_API_TOKEN=${CAPI_TOKEN}" >> "$NEW_ENV_FILE"
      else
        printf '%s\n' "$line" >> "$NEW_ENV_FILE"
      fi
      ;;
    *) printf '%s\n' "$line" >> "$NEW_ENV_FILE" ;;
  esac
done < "$ENV_FILE"
chmod 600 "$NEW_ENV_FILE"

# Valida a reescrita ANTES de substituir o arquivo em uso: mesma
# contagem de linhas (nenhuma fundida/perdida) e as 3 chaves não
# secretas com o valor exato esperado — sem nunca imprimir o token.
LINHAS_ANTES=$(wc -l < "$ENV_FILE")
LINHAS_DEPOIS=$(wc -l < "$NEW_ENV_FILE")
if [ "$LINHAS_ANTES" != "$LINHAS_DEPOIS" ]; then
  echo "ERRO: reescrita mudou o nº de linhas ($LINHAS_ANTES -> $LINHAS_DEPOIS) — abortando, nada foi alterado." >&2
  rm -f "$NEW_ENV_FILE"
  exit 1
fi
if ! grep -qxF "SUPABASE_PUBLIC_URL=${PROD_URL}" "$NEW_ENV_FILE" \
  || ! grep -qxF "NEXT_PUBLIC_META_PIXEL_ID=820647316924811" "$NEW_ENV_FILE" \
  || ! grep -qxF "META_TEST_EVENT_CODE=" "$NEW_ENV_FILE" \
  || ! grep -q '^META_CONVERSIONS_API_TOKEN=.\+' "$NEW_ENV_FILE"; then
  echo "ERRO: validação pós-reescrita falhou (uma das chaves não ficou com o valor esperado) — abortando, nada foi alterado." >&2
  rm -f "$NEW_ENV_FILE"
  exit 1
fi

mv "$NEW_ENV_FILE" "$ENV_FILE"
unset CAPI_TOKEN
echo "Confirmado: SUPABASE_PUBLIC_URL=${PROD_URL}, NEXT_PUBLIC_META_PIXEL_ID=820647316924811, META_TEST_EVENT_CODE vazio, META_CONVERSIONS_API_TOKEN preenchido (${LINHAS_DEPOIS} linhas, igual ao original)."

echo "=== 3/6: validando docker-compose ==="
if ! docker compose --env-file "$ENV_FILE" config --quiet; then
  echo "FALHA na validação — restaurando backup, NADA foi alterado." >&2
  cp -p "$BACKUP" "$ENV_FILE"
  exit 1
fi

echo "=== 4/6: usando a imagem já pré-buildada (sem build agora) ==="
if ! docker image inspect mariaflor-web:producao >/dev/null 2>&1; then
  echo "ERRO: imagem mariaflor-web:producao não existe — rode preparar-imagem-producao.sh primeiro." >&2
  cp -p "$BACKUP" "$ENV_FILE"
  exit 1
fi
echo "WEB_IMAGE=mariaflor-web:producao" > "${DEPLOY_DIR}/.deploy.env"

wait_healthy() {
  name="$1"
  for i in $(seq 1 30); do
    h=$(docker inspect --format='{{.State.Health.Status}}' "$name" 2>/dev/null || echo starting)
    if [ "$h" = "healthy" ]; then return 0; fi
    sleep 3
  done
  return 1
}

rollback() {
  echo "FALHOU: restaurando .env.mariaflor anterior e recriando auth/storage/web com ele." >&2
  cp -p "$BACKUP" "$ENV_FILE"
  docker compose --env-file "$ENV_FILE" up -d --no-deps auth storage web
  exit 1
}

echo "=== 5/6: recriando auth -> storage -> web (nessa ordem, nunca restart) ==="
docker compose --env-file "$ENV_FILE" up -d --no-deps auth
wait_healthy mariaflor-auth || rollback

docker compose --env-file "$ENV_FILE" up -d --no-deps storage
wait_healthy mariaflor-storage || rollback

docker compose --env-file "$ENV_FILE" --env-file "${DEPLOY_DIR}/.deploy.env" up -d --no-deps web
if wait_healthy mariaflor-web \
  && docker exec mariaflor-web wget -q -O /dev/null http://127.0.0.1:3000/api/ready \
  && docker exec mariaflor-web wget -q -O /dev/null http://127.0.0.1:3000/; then
  echo "OK: web saudável e servindo a home."
else
  rollback
fi

echo "=== 6/6: resumo ==="
echo "auth, storage e web recriados com SUPABASE_PUBLIC_URL=${PROD_URL}."
echo "Pixel real (820647316924811) ativo no bundle; Test Event Code vazio."
echo "Backup do .env.mariaflor anterior preservado em: $BACKUP"
echo ""
echo "PRÓXIMO PASSO (fora deste script): trocar o DNS oficial pra 187.53.121.88"
echo "agora, o mais rápido possível (a partir deste instante o homolog-mariaflor.*"
echo "está servindo com as variáveis de produção, então quanto antes o DNS virar,"
echo "menor a janela de inconsistência)."
