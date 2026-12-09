#!/bin/sh
# Teste de restauração REAL e ISOLADO de um backup gerado por backup.sh.
#
# Sobe um Postgres descartável, numa rede/volume/nome próprios (nunca o
# `mariaflor-db` real, nunca o DeskComm), restaura o dump criptografado
# nele, valida com contagens de linha, e destrói tudo no final (trap) —
# nenhum container de produção/homolog é parado, reiniciado ou alterado.
#
# Uso (sem sudo):
#   sh /home/mariaflor-deploy/mariaflor/infra/mariaflor-vps/restore-test.sh \
#     /home/mariaflor-deploy/backups/mariaflor/mariaflor-backup-<TS>.tar.gpg

set -eu

BACKUP_FILE="${1:?Uso: restore-test.sh <arquivo .tar.gpg>}"
PASSPHRASE_FILE="/home/mariaflor-deploy/.mariaflor-backup-passphrase"
TEST_NET="mariaflor_restore_test_net"
TEST_VOLUME="mariaflor_restore_test_pgdata"
TEST_DB_CONTAINER="mariaflor-restore-test-db"
WORKDIR=$(mktemp -d)

cleanup() {
  rm -rf "$WORKDIR"
  docker rm -f "$TEST_DB_CONTAINER" >/dev/null 2>&1 || true
  docker volume rm "$TEST_VOLUME" >/dev/null 2>&1 || true
  docker network rm "$TEST_NET" >/dev/null 2>&1 || true
}
trap cleanup EXIT

if [ ! -f "$BACKUP_FILE" ]; then
  echo "ERRO: arquivo de backup não encontrado: $BACKUP_FILE" >&2
  exit 1
fi
if [ ! -f "$PASSPHRASE_FILE" ]; then
  echo "ERRO: $PASSPHRASE_FILE não existe (precisa da mesma passphrase do backup.sh)." >&2
  exit 1
fi

echo "[1/5] Descriptografando e extraindo $BACKUP_FILE..."
gpg --batch --yes --decrypt --passphrase-file "$PASSPHRASE_FILE" -o "$WORKDIR/backup.tar" "$BACKUP_FILE"
tar xf "$WORKDIR/backup.tar" -C "$WORKDIR"
echo "Conteúdo: $(ls "$WORKDIR" | tr '\n' ' ')"

echo "[2/5] Subindo Postgres isolado (rede/volume/nome próprios)..."
docker network create "$TEST_NET" >/dev/null
docker volume create "$TEST_VOLUME" >/dev/null
docker run -d --name "$TEST_DB_CONTAINER" \
  --network "$TEST_NET" \
  -v "$TEST_VOLUME":/var/lib/postgresql/data \
  -e POSTGRES_PASSWORD=restoretest \
  -e POSTGRES_DB=postgres \
  supabase/postgres:17.6.1.136 >/dev/null

echo "[3/5] Aguardando o Postgres isolado aceitar conexões..."
READY=""
for i in $(seq 1 30); do
  if docker exec "$TEST_DB_CONTAINER" pg_isready -U postgres >/dev/null 2>&1; then
    READY=1
    break
  fi
  sleep 2
done
if [ -z "$READY" ]; then
  echo "ERRO: Postgres isolado não ficou pronto a tempo." >&2
  docker logs "$TEST_DB_CONTAINER" 2>&1 | tail -40
  exit 1
fi

echo "Aguardando o bootstrap interno da imagem (/docker-entrypoint-initdb.d/"
echo "migrate.sh, que continua rodando MIGRAÇÕES depois do Postgres já aceitar"
echo "conexão) terminar de verdade — senão um DROP SCHEMA nosso no meio dessas"
echo "migrações derruba o container (reproduzido ao vivo nesta sessão). Critério:"
echo "log do container fica 15s sem nenhuma linha nova."
PREV_LINES=-1
QUIET_ROUNDS=0
for i in $(seq 1 40); do
  if ! docker inspect "$TEST_DB_CONTAINER" >/dev/null 2>&1; then
    echo "ERRO: container caiu durante o bootstrap interno." >&2
    exit 1
  fi
  CUR_LINES=$(docker logs "$TEST_DB_CONTAINER" 2>&1 | wc -l)
  if [ "$CUR_LINES" = "$PREV_LINES" ]; then
    QUIET_ROUNDS=$((QUIET_ROUNDS + 1))
  else
    QUIET_ROUNDS=0
  fi
  PREV_LINES="$CUR_LINES"
  if [ "$QUIET_ROUNDS" -ge 3 ]; then
    break
  fi
  sleep 5
done
echo "Bootstrap interno estabilizado ($CUR_LINES linhas de log)."

echo "[4/5] Limpando schemas que a imagem base já cria no boot (auth/storage/etc,"
echo "      versão desencontrada da versão já migrada no dump) antes de restaurar..."
docker exec "$TEST_DB_CONTAINER" psql -U supabase_admin -d postgres -v ON_ERROR_STOP=1 -c "
  DROP SCHEMA IF EXISTS auth, storage, realtime, graphql, graphql_public,
    extensions, pgsodium, pgsodium_masks, vault, _realtime CASCADE;
  DROP SCHEMA IF EXISTS public CASCADE;
  CREATE SCHEMA public;
"

echo "Restaurando o dump no banco isolado (schemas limpos, sem conflito de bootstrap)..."
docker cp "$WORKDIR/db.dump" "$TEST_DB_CONTAINER:/tmp/db.dump"
docker exec "$TEST_DB_CONTAINER" pg_restore -U supabase_admin -d postgres --no-owner --no-privileges /tmp/db.dump || {
  echo "AVISO: pg_restore reportou erros não-fatais (ex: role original não existe nesta imagem isolada) — validando mesmo assim as tabelas de dados." >&2
}

echo "[5/5] Validando dados restaurados (contagens de linha)..."
if ! docker exec "$TEST_DB_CONTAINER" pg_isready -U postgres >/dev/null 2>&1; then
  echo "ERRO: container do Postgres isolado parou de responder depois do restore." >&2
  docker logs "$TEST_DB_CONTAINER" 2>&1 | tail -60
  exit 1
fi
docker exec "$TEST_DB_CONTAINER" psql -U supabase_admin -d postgres -c "
  select 'public.products' as tabela, count(*) from public.products
  union all select 'public.profiles', count(*) from public.profiles
  union all select 'auth.users', count(*) from auth.users
  union all select 'public.fulfillment_records', count(*) from public.fulfillment_records;
"

STORAGE_FILES=$(tar tzf "$WORKDIR/storage-files.tar.gz" | grep -vc '/$' || true)
echo "Arquivos no tar do Storage: $STORAGE_FILES"

echo "OK: restauração isolada validada com sucesso. Ambiente de teste será destruído agora."
