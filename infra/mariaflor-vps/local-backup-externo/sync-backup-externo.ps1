# Traz diariamente, para este computador, a copia do backup criptografado
# mais recente gerado pelo backup.sh na VPS (cron 03:00 na VPS) e valida a
# integridade do arquivo. So LE a VPS (scp de download) - nunca apaga, altera
# ou sobrescreve nada la. Roda via Tarefa Agendada do Windows, uma vez por
# dia, so quando este computador esta ligado (limitacao conhecida e
# documentada: nao e um servidor 24/7).
#
# Local de execucao: C:\Users\Tiago\mariaflor-backups\scripts\sync-backup-externo.ps1
# Agendado por: Tarefa Agendada do Windows "MariaFlor-Backup-Externo-Diario"
#
# ASCII-only de proposito (sem acentos/travessoes) neste arquivo: Windows
# PowerShell 5.1 le .ps1 sem BOM usando o codepage ANSI do sistema, e
# caracteres multi-byte (UTF-8) quebram o parser de forma imprevisivel.
#
# ErrorActionPreference fica em "Continue" de proposito: com "Stop", uma
# linha de stderr de um programa nativo (ssh/scp/gpg/tar) - mesmo so
# informativa, exit code 0 - e promovida a excecao terminating e vira o
# $_.Exception.Message capturado no catch, mascarando o erro real
# (reproduzido ao vivo nesta sessao com o aviso do gpg "diretorio
# .gnupg criado"). Cada chamada nativa abaixo checa $LASTEXITCODE
# explicitamente, que e o sinal confiavel de sucesso/falha.
$ErrorActionPreference = "Continue"

$SshKey       = "C:\Users\Tiago\.ssh\mariaflor_vps"
$VpsHost      = "mariaflor-deploy@187.53.121.88"
$VpsBackupDir = "/home/mariaflor-deploy/backups/mariaflor"
$LocalDir     = "C:\Users\Tiago\mariaflor-backups"
$LogDir       = "C:\Users\Tiago\mariaflor-backups\logs"
$PassphraseFile = "C:\Users\Tiago\mariaflor-backups\chave-recuperacao\mariaflor-backup-passphrase.txt"
$RetentionDays  = 14
$GpgExe = "C:\Program Files\Git\usr\bin\gpg.exe"

$Timestamp = Get-Date -Format "yyyyMMdd-HHmmss"
$LogFile   = Join-Path $LogDir "sync-$Timestamp.log"
$FailMarker = Join-Path $LocalDir "ULTIMA-SINCRONIZACAO-FALHOU.txt"

New-Item -ItemType Directory -Force -Path $LogDir | Out-Null

function Log($msg) {
    $line = "[$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')] $msg"
    Add-Content -Path $LogFile -Value $line -Encoding utf8
    Write-Host $line
}

try {
    Log "Iniciando sincronizacao do backup externo..."

    # 1) Descobre o backup mais recente na VPS (nome do arquivo .tar.gpg mais novo)
    $remoteList = & ssh -i $SshKey $VpsHost "ls -t $VpsBackupDir/mariaflor-backup-*.tar.gpg 2>/dev/null | head -1"
    if ([string]::IsNullOrWhiteSpace($remoteList)) {
        throw "Nao encontrei nenhum backup em $VpsBackupDir na VPS."
    }
    $remoteFile = $remoteList.Trim()
    $fileName   = Split-Path $remoteFile -Leaf
    $localFile  = Join-Path $LocalDir $fileName
    Log "Backup mais recente na VPS: $fileName"

    if (Test-Path $localFile) {
        Log "Ja existe localmente ($fileName) - pulando download, so revalidando integridade."
    } else {
        Log "Baixando $fileName para $LocalDir ..."
        & scp -i $SshKey "${VpsHost}:${remoteFile}" $localFile
        if ($LASTEXITCODE -ne 0) { throw "scp falhou (exit $LASTEXITCODE) ao baixar $fileName." }
        Log "Download concluido."
    }

    # 2) Verifica integridade: descriptografa de verdade e confirma que o tar interno e valido
    if (-not (Test-Path $PassphraseFile)) {
        throw "Arquivo de passphrase nao encontrado em $PassphraseFile - nao e possivel validar integridade."
    }
    if (-not (Test-Path $GpgExe)) {
        throw "gpg.exe nao encontrado em $GpgExe - instale o Git for Windows ou ajuste o caminho no script."
    }
    Log "Validando integridade (descriptografando e checando estrutura do tar)..."
    $tmpTar = Join-Path $env:TEMP "mariaflor-verify-$Timestamp.tar"
    & $GpgExe --batch --yes --decrypt --passphrase-file $PassphraseFile -o $tmpTar $localFile 2>> $LogFile
    if ($LASTEXITCODE -ne 0) { throw "gpg --decrypt falhou (exit $LASTEXITCODE) - arquivo pode estar corrompido." }

    & tar -tf $tmpTar > $null
    if ($LASTEXITCODE -ne 0) { throw "tar -tf falhou (exit $LASTEXITCODE) - tar interno corrompido." }

    Remove-Item -Force $tmpTar
    Log "Integridade OK: GPG descriptografou e o tar interno esta valido."

    # 3) Retencao local: mantem so os ultimos RetentionDays dias de backups
    $cutoff = (Get-Date).AddDays(-$RetentionDays)
    Get-ChildItem -Path $LocalDir -Filter "mariaflor-backup-*.tar.gpg" |
        Where-Object { $_.LastWriteTime -lt $cutoff } |
        ForEach-Object {
            Log "Removendo backup local antigo (> $RetentionDays dias): $($_.Name)"
            Remove-Item -Force $_.FullName
        }

    # 4) Limpa logs e marcador de falha de execucoes anteriores
    Get-ChildItem -Path $LogDir -Filter "sync-*.log" |
        Where-Object { $_.LastWriteTime -lt $cutoff } |
        Remove-Item -Force
    if (Test-Path $FailMarker) { Remove-Item -Force $FailMarker }

    Log "Sincronizacao do backup externo concluida com sucesso."
    exit 0
}
catch {
    $errMsg = $_.Exception.Message
    Log "ERRO: $errMsg"
    $alertBody = @"
FALHA na sincronizacao diaria do backup externo da Vitrine Maria Flor.
Data/hora: $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')
Erro: $errMsg
Log completo: $LogFile

Este arquivo existe porque a ultima execucao falhou. Ele e removido
automaticamente na proxima execucao bem-sucedida. Enquanto ele existir,
significa que o backup externo NAO foi confirmado atualizado/integro.
"@
    Set-Content -Path $FailMarker -Value $alertBody -Encoding utf8
    exit 1
}
