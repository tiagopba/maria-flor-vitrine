#!/bin/sh
# Backup criptografado (DB + Storage + config) da Vitrine Maria Flor na VPS.
#
# Cobre tudo que o self-host precisa pra reconstruir do zero:
#   - Banco inteiro (schemas public + auth + storage, via pg_dump -Fc) —
#     cobre dados de produto/cliente/venda E as usuárias/sessões do GoTrue
#     (auth.*), já que no self-host tudo vive no mesmo Postgres.
#   - Arquivos do bucket de Storage (volume Docker `mariaflor_storage`,
#     backend "file" — ver STORAGE_BACKEND no docker-compose.yml).
#   - Config (.env.mariaflor com os segredos, docker-compose.yml) — sem
#     isso um dump do banco não é suficiente pra reconstruir o stack.
#
# Tudo empacotado num .tar e criptografado com GPG simétrico (AES-256)
# usando uma passphrase que NUNCA fica no git — gerar uma vez com:
#   umask 077; openssl rand -base64 48 > /home/mariaflor-deploy/.mariaflor-backup-passphrase
#
# Idempotente/seguro pra rodar em cron: não para nenhum container (pg_dump
# é consistente em uma única transação; o volume de Storage é só lido).
# Não toca no DeskComm (só lê os containers mariaflor-*).
#
# Uso (sem sudo, usuário mariaflor-deploy só precisa estar no grupo docker):
#   sh /home/mariaflor-deploy/mariaflor/infra/mariaflor-vps/backup.sh
#
# Agendamento (crontab -e do próprio mariaflor-deploy, sem root):
#   0 3 * * * /home/mariaflor-deploy/mariaflor/infra/mariaflor-vps/backup.sh >> /home/mariaflor-deploy/backups/mariaflor/backup.log 2>&1

set -eu

DEPLOY_DIR="/home/mariaflor-deploy/mariaflor"
BACKUP_DIR="/home/mariaflor-deploy/backups/mariaflor"
PASSPHRASE_FILE="/home/mariaflor-deploy/.mariaflor-backup-passphrase"
RETENTION_DAYS="${MARIAFLOR_BACKUP_RETENTION_DAYS:-14}"
TS=$(date +%Y%m%d-%H%M%S)
WORKDIR=$(mktemp -d)
trap 'rm -rf "$WORKDIR"' EXIT

if [ ! -f "$PASSPHRASE_FILE" ]; then
  echo "ERRO: $PASSPHRASE_FILE não existe." >&2
  echo "Gere uma vez (como mariaflor-deploy, sem sudo):" >&2
  echo "  umask 077; openssl rand -base64 48 > $PASSPHRASE_FILE" >&2
  exit 1
fi

mkdir -p "$BACKUP_DIR"

echo "[1/4] Dump do banco (public + auth + storage)..."
docker exec mariaflor-db pg_dump -U postgres -d postgres -Fc -f /tmp/mariaflor-db.dump
docker cp mariaflor-db:/tmp/mariaflor-db.dump "$WORKDIR/db.dump"
docker exec mariaflor-db rm -f /tmp/mariaflor-db.dump

echo "[2/4] Arquivos do bucket de Storage (volume mariaflor_storage)..."
docker run --rm \
  -v mariaflor_storage:/data:ro \
  -v "$WORKDIR":/backup \
  alpine:3 tar czf /backup/storage-files.tar.gz -C /data .

echo "[3/4] Config (.env.mariaflor + docker-compose.yml)..."
cp "$DEPLOY_DIR/.env.mariaflor" "$WORKDIR/env.mariaflor"
cp "$DEPLOY_DIR/docker-compose.yml" "$WORKDIR/docker-compose.yml"

echo "[4/4] Empacotando e criptografando (AES-256, GPG simétrico)..."
ARCHIVE="$BACKUP_DIR/mariaflor-backup-$TS.tar"
tar cf "$ARCHIVE" -C "$WORKDIR" db.dump storage-files.tar.gz env.mariaflor docker-compose.yml
gpg --batch --yes --symmetric --cipher-algo AES256 --passphrase-file "$PASSPHRASE_FILE" "$ARCHIVE"
rm -f "$ARCHIVE"
chmod 600 "$ARCHIVE.gpg"

echo "OK: $ARCHIVE.gpg ($(du -h "$ARCHIVE.gpg" | cut -f1))"

echo "Removendo backups com mais de $RETENTION_DAYS dias..."
find "$BACKUP_DIR" -name 'mariaflor-backup-*.tar.gpg' -mtime "+$RETENTION_DAYS" -print -delete

# Réplica fora da VPS (opcional, desativada por padrão): se
# MARIAFLOR_BACKUP_OFFSITE_RSYNC apontar para um destino rsync/SSH que o
# usuário já controla (NAS próprio, outro servidor, etc. — nunca criado
# por esta automação), sincroniza o diretório de backups pra lá. Sem essa
# env var definida, o backup fica só localmente na VPS (ainda assim
# criptografado em repouso).
if [ -n "${MARIAFLOR_BACKUP_OFFSITE_RSYNC:-}" ]; then
  echo "Sincronizando pra réplica externa: $MARIAFLOR_BACKUP_OFFSITE_RSYNC"
  rsync -az --delete "$BACKUP_DIR/" "$MARIAFLOR_BACKUP_OFFSITE_RSYNC"
fi
