#!/bin/bash
# Procedimento administrativo único (rodar como root na VPS):
#   1. Pede a senha SMTP de forma oculta (nunca aparece na tela, no
#      histórico do bash ou em qualquer log — só fica em memória do
#      processo, nunca é passada como argumento de linha de comando pra
#      nenhum programa externo).
#   2. Grava só essa senha em .env.mariaflor (os outros campos SMTP_* já
#      foram preenchidos antes, sem segredo nenhum) — com backup antes.
#   3. Valida a sintaxe do docker-compose antes de tocar em qualquer
#      container; se falhar, restaura o backup e aborta sem reiniciar nada.
#   4. Recria SÓ o serviço "auth" (único que lê SMTP) — nunca o
#      DeskComm, nunca os outros serviços da Maria Flor.
#   5. Testa a relay SMTP de verdade (Hostinger) com um e-mail de teste
#      de cadastro@ pra cadastro@ — você pode confirmar abrindo a própria
#      caixa.
#   6. Testa o fluxo de OTP do app (GoTrue) contra a conta Master já
#      existente (admin@modamariaflor.com.br, sem criar usuário novo).
#   7. Corrige o Realtime (script já existente, com seu próprio backup +
#      validação de sintaxe do Caddy + reload sem downtime + checagem do
#      handshake público — nunca um restart).
#
# Não altera o SMTP da Vercel/Supabase Cloud (produção oficial) — só o
# .env.mariaflor deste homolog self-hosted. Não reinicia nem interrompe
# nenhum container do DeskComm em nenhum passo.
#
# Uso (como root):
#   bash /home/mariaflor-deploy/mariaflor/infra/mariaflor-vps/configurar-smtp-e-realtime.sh

set -euo pipefail

MARIAFLOR_DIR="/home/mariaflor-deploy/mariaflor"
ENV_FILE="${MARIAFLOR_DIR}/.env.mariaflor"
REALTIME_SCRIPT="${MARIAFLOR_DIR}/infra/mariaflor-vps/fix-realtime-caddy.sh"
NETRC_FILE="/root/.smtp_test_netrc.$$"

cleanup() {
  rm -f "$NETRC_FILE"
  unset SMTP_PASS NEW_CONTENT 2>/dev/null || true
}
trap cleanup EXIT INT TERM

if [ "$(id -u)" != "0" ]; then
  echo "ERRO: rode como root." >&2
  exit 1
fi

if [ ! -f "$ENV_FILE" ]; then
  echo "ERRO: não encontrei $ENV_FILE" >&2
  exit 1
fi

echo "=== 1/6: senha SMTP (oculta) ==="
stty -echo
printf "Senha SMTP de cadastro@modamariaflor.com.br (Enter pra confirmar): "
IFS= read -r SMTP_PASS
stty echo
printf "\n"

if [ -z "$SMTP_PASS" ]; then
  echo "ERRO: senha vazia — abortando, nada foi alterado." >&2
  exit 1
fi

echo "=== 2/6: gravando em .env.mariaflor (com backup) ==="
BACKUP="${ENV_FILE}.bak.$(date -u +%Y%m%dT%H%M%SZ)"
cp -p "$ENV_FILE" "$BACKUP"
echo "Backup: $BACKUP"

NEW_CONTENT=""
while IFS= read -r line || [ -n "$line" ]; do
  case "$line" in
    SMTP_PASS=*) NEW_CONTENT="${NEW_CONTENT}SMTP_PASS=${SMTP_PASS}"$'\n' ;;
    *) NEW_CONTENT="${NEW_CONTENT}${line}"$'\n' ;;
  esac
done < "$ENV_FILE"
printf '%s' "$NEW_CONTENT" > "$ENV_FILE"
unset NEW_CONTENT
chown mariaflor-deploy:mariaflor-deploy "$ENV_FILE"
chmod 600 "$ENV_FILE"

echo "=== 3/6: validando docker-compose e recriando só o serviço auth ==="
cd "$MARIAFLOR_DIR"
if ! docker compose --env-file "$ENV_FILE" config --quiet; then
  echo "FALHA na validação — restaurando backup, NADA foi reiniciado." >&2
  cp -p "$BACKUP" "$ENV_FILE"
  exit 1
fi

docker compose --env-file "$ENV_FILE" up -d --no-deps auth

OK=""
for i in $(seq 1 15); do
  H=$(docker inspect --format="{{.State.Health.Status}}" mariaflor-auth 2>/dev/null || echo starting)
  if [ "$H" = "healthy" ]; then OK=1; break; fi
  sleep 2
done
if [ -z "$OK" ]; then
  echo "AVISO: mariaflor-auth não ficou 'healthy' a tempo — confira 'docker logs mariaflor-auth'." >&2
else
  echo "OK: mariaflor-auth healthy."
fi

echo "=== 4/6: teste direto da relay SMTP (Hostinger) — e-mail real cadastro@ -> cadastro@ ==="
umask 077
cat > "$NETRC_FILE" <<EOF
machine smtp.hostinger.com login cadastro@modamariaflor.com.br password ${SMTP_PASS}
EOF
SMTP_TEST_OK=""
if curl --silent --show-error --ssl-reqd \
  --url "smtps://smtp.hostinger.com:465" \
  --mail-from "cadastro@modamariaflor.com.br" \
  --mail-rcpt "cadastro@modamariaflor.com.br" \
  --netrc-file "$NETRC_FILE" \
  --upload-file - <<MAIL
From: Cadastro Moda Maria Flor <cadastro@modamariaflor.com.br>
To: cadastro@modamariaflor.com.br
Subject: Teste SMTP - homolog Maria Flor
Date: $(date -R)

Teste de validacao do SMTP (Hostinger) do homolog da Maria Flor. Pode ignorar esta mensagem.
MAIL
then
  SMTP_TEST_OK=1
  echo "OK: servidor SMTP aceitou o e-mail de teste — confira a caixa de cadastro@modamariaflor.com.br."
else
  echo "FALHA: a relay SMTP recusou a conexão/autenticação (ver mensagem do curl acima)." >&2
fi
rm -f "$NETRC_FILE"

echo "=== 5/6: teste do fluxo de OTP do app (GoTrue, conta Master existente) ==="
OTP_RESP=$(docker exec mariaflor-auth wget -S -q -O - \
  --post-data='{"email":"admin@modamariaflor.com.br","create_user":false}' \
  --header="Content-Type: application/json" \
  http://localhost:9999/otp 2>&1) || true
echo "Resposta do GoTrue: $OTP_RESP"
echo "--- últimas linhas relevantes do log do auth (sem segredos) ---"
docker logs mariaflor-auth --since 30s 2>&1 | grep -iv "pass\|secret\|key=" | tail -10 || true

unset SMTP_PASS

echo ""
echo "=== 6/6: corrigindo o Realtime (visitantes online) ==="
REALTIME_LABEL="pulado (script não encontrado)"
if [ -x "$REALTIME_SCRIPT" ]; then
  if sh "$REALTIME_SCRIPT"; then
    REALTIME_LABEL="OK"
  else
    REALTIME_LABEL="FALHOU - ver mensagens acima"
  fi
fi

if [ -n "$OK" ]; then AUTH_LABEL="OK"; else AUTH_LABEL="VERIFICAR (docker logs mariaflor-auth)"; fi
if [ -n "$SMTP_TEST_OK" ]; then SMTP_LABEL="OK, confira a caixa de cadastro@"; else SMTP_LABEL="FALHOU, ver mensagem do curl acima"; fi

echo ""
echo "===================== RESUMO ====================="
echo "SMTP gravado em .env.mariaflor:           OK"
echo "auth (GoTrue) recriado e saudável:        $AUTH_LABEL"
echo "Teste de relay SMTP (cadastro->cadastro): $SMTP_LABEL"
echo "Teste de OTP (GoTrue /otp, admin@):       ver resposta/log do passo 5/6 acima"
echo "Realtime (visitantes online):             $REALTIME_LABEL"
echo "DeskComm: não foi tocado em nenhum passo deste procedimento."
echo "===================================================="
