#!/bin/sh
# Builda ANTECIPADAMENTE a imagem web de produção (tag local
# "mariaflor-web:producao"), pra não gastar tempo de build durante a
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

echo "Buildando mariaflor-web:producao com:"
echo "  NEXT_PUBLIC_SUPABASE_URL=${PROD_URL}"
echo "  NEXT_PUBLIC_META_PIXEL_ID=${PIXEL_ID}"
echo "  NEXT_PUBLIC_SUPABASE_ANON_KEY=(mesmo ANON_KEY já em uso, não é segredo)"

docker build -f infra/mariaflor-vps/Dockerfile.web \
  --build-arg NEXT_PUBLIC_SUPABASE_URL="${PROD_URL}" \
  --build-arg NEXT_PUBLIC_SUPABASE_ANON_KEY="${ANON_KEY}" \
  --build-arg NEXT_PUBLIC_META_PIXEL_ID="${PIXEL_ID}" \
  -t mariaflor-web:producao \
  .

echo ""
echo "OK: imagem mariaflor-web:producao pronta (docker images | grep mariaflor-web pra confirmar)."
echo "O homolog em funcionamento não foi tocado — nenhum container foi recriado."
echo "Próximo passo (só na janela do corte): promover-producao.sh, que troca pra esta"
echo "imagem já pronta (sem build) e ajusta as variáveis de ambiente."
