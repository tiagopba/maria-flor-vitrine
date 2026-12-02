# Réplica externa diária do backup (fora da VPS)

`sync-backup-externo.ps1` roda **no computador local do usuário**, nunca
na VPS — é a cópia-irmã deste script, só pra documentar/versionar o que
foi configurado. O arquivo real que a Tarefa Agendada do Windows executa
é `C:\Users\Tiago\mariaflor-backups\scripts\sync-backup-externo.ps1`.

## O que faz

1. Descobre o backup `.tar.gpg` mais recente em
   `/home/mariaflor-deploy/backups/mariaflor` na VPS (via `ssh`/`scp`, só
   leitura — nunca apaga/altera nada na VPS).
2. Baixa pra `C:\Users\Tiago\mariaflor-backups\` se ainda não existir
   localmente.
3. Valida integridade de verdade: descriptografa com GPG (passphrase de
   `C:\Users\Tiago\mariaflor-backups\chave-recuperacao\mariaflor-backup-passphrase.txt`
   — cópia local da mesma passphrase da VPS, pra recuperação funcionar
   mesmo se a VPS cair) e confirma que o tar interno está íntegro
   (`tar -tf`).
4. Retenção local de 14 dias (mesma política da VPS) — remove backups e
   logs mais antigos.
5. Alerta de falha sem nenhum serviço novo: se qualquer passo falhar, cria
   `C:\Users\Tiago\mariaflor-backups\ULTIMA-SINCRONIZACAO-FALHOU.txt` com
   o motivo — fica lá (visível na pasta) até a próxima execução bem
   sucedida remover.

## Agendamento

Tarefa Agendada do Windows `MariaFlor-Backup-Externo-Diario`, diária às
07:00, `StartWhenAvailable` (se o PC estiver desligado no horário, roda
assim que ligar — limitação conhecida: não é um servidor 24/7).

## Por que não um serviço de nuvem

Instrução explícita: não contratar serviço adicional sem autorização.
Esta solução usa só infraestrutura que o usuário já tem (o próprio PC) +
o mecanismo de rsync offsite já embutido em `backup.sh`
(`MARIAFLOR_BACKUP_OFFSITE_RSYNC`, desativado por padrão) como opção
futura, caso o usuário tenha/queira outro servidor independente.
