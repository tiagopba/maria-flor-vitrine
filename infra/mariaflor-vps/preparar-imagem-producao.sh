#!/bin/sh
# EMERGENCIA/FALLBACK MANUAL — desde que o workflow
# .github/workflows/deploy-mariaflor-vps.yml builda em GitHub Actions e
# publica em ghcr.io (deploy automático a cada push em "main", ou manual
# via workflow_dispatch), este script NÃO é mais o caminho normal de
# deploy. Use-o só se o GitHub Actions estiver indisponível ou numa
# emergência que exija buildar direto na VPS. Builda a imagem web local
# (tag "mariaflor-web:producao"), pra não gastar tempo de build durante a
# janela de manutenção do corte. Não recria nenhum container, não altera
# .env.mariaflor, não afeta o homolog em funcionamento — só builda e
# deixa a imagem pronta, parada, esperando promover-producao.sh (que só
# troca a imagem em uso + variáveis, sem build, bem mais rápido).
#
# Usa os build-args corretos de produção (domínio oficial, Pixel real,
# ANON_KEY já existente) passados explicitamente na linha de comando —
# não lê/altera o .env.mariaflor em uso agora, pra não derrubar o
# homolog atual (que continua precisando do SUPABASE_PUBLIC_URL de
# homolog até o corte de verdade).
#
# Uso (como mariaflor-deploy, SEM sudo):
#   sh /home/mariaflor-deploy/mariaflor/infra/mariaflor-vps/preparar-imagem-producao.sh
#
# Idempotente: rodar de novo rebuilda a mesma tag (sobrescreve).

set -eu

DEPLOY_DIR="/home/mariaflor-deploy/mariaflor"
ENV_FILE="${DEPLOY_DIR}/.env.mariaflor"
PROD_URL="https://www.modamariaflor.com.br"
PIXEL_ID="820647316924811"

cd "$DEPLOY_DIR"

if [ ! -f "$ENV_FILE" ]; then
  echo "ERRO: não encontrei $ENV_FILE" >&2
  exit 1
fi

ANON_KEY=$(grep -E '^ANON_KEY=' "$ENV_FILE" | cut -d= -f2-)
if [ -z "$ANON_KEY" ]; then
  echo "ERRO: ANON_KEY vazio em $ENV_FILE — não dá pra buildar sem ele (mesmo valor, público, já usado no homolog)." >&2
  exit 1
fi

# Guarda contra regressão silenciosa do Pixel: já aconteceu uma vez (2026-12-09)
# a cópia de deploy do Dockerfile ficar desatualizada em relação a
# infra/mariaflor-vps/Dockerfile.web e não ter o ARG/ENV do Pixel — o
# --build-arg abaixo era então silenciosamente ignorado pelo Docker (nenhum
# erro, nenhum warning visível no log padrão) e o Pixel nunca entrava no
# bundle do navegador nem no CAPI (ambos leem a mesma NEXT_PUBLIC_META_PIXEL_ID
# inlinada em build time). Falhar alto aqui ANTES do build, não depois.
if ! grep -q 'ARG NEXT_PUBLIC_META_PIXEL_ID' app/Dockerfile; then
  echo "ERRO: app/Dockerfile não declara ARG NEXT_PUBLIC_META_PIXEL_ID — o" >&2
  echo "--build-arg do Pixel seria ignorado em silêncio pelo Docker. Sincronize" >&2
  echo "app/Dockerfile com infra/mariaflor-vps/Dockerfile.web antes de buildar." >&2
  exit 1
fi

echo "Buildando mariaflor-web:producao com:"
echo "  NEXT_PUBLIC_SUPABASE_URL=${PROD_URL}"
echo "  NEXT_PUBLIC_META_PIXEL_ID=${PIXEL_ID}"
echo "  NEXT_PUBLIC_SUPABASE_ANON_KEY=(mesmo ANON_KEY já em uso, não é segredo)"

docker build -f app/Dockerfile \
  --build-arg NEXT_PUBLIC_SUPABASE_URL="${PROD_URL}" \
  --build-arg NEXT_PUBLIC_SUPABASE_ANON_KEY="${ANON_KEY}" \
  --build-arg NEXT_PUBLIC_META_PIXEL_ID="${PIXEL_ID}" \
  -t mariaflor-web:producao \
  app

echo ""
echo "OK: imagem mariaflor-web:producao pronta (docker images | grep mariaflor-web pra confirmar)."
echo "O homolog em funcionamento não foi tocado — nenhum container foi recriado."
echo "Próximo passo (só na janela do corte): promover-producao.sh, que troca pra esta"
echo "imagem já pronta (sem build) e ajusta as variáveis de ambiente."
