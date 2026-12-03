# Relatório final — Homologação Maria Flor na VPS (2026-12-02)

> Substitui a versão anterior deste relatório (mesma data, mesma sessão).
> A versão anterior descrevia o acesso SSH como "parou de responder" e o
> bug de upload como "causa não confirmada" — ambos foram investigados
> até o fim depois daquele corte e as seções abaixo refletem o estado
> real e final.

Escopo: migração de Vercel + Supabase Cloud para a VPS própria (que já
roda o DeskComm CRM em produção), sem upgrade de recursos ("resultados de
desempenho satisfatórios, manter a VPS atual"). Nenhuma mensagem, e-mail
ou evento real do Meta foi disparado a cliente durante os testes. Nenhuma
regra obrigatória foi violada: DNS oficial, Vercel, Supabase Cloud, banco
original, volumes, VPS inteira, DeskComm, Speed Motors e credenciais
permaneceram intocados. Nenhum serviço pago novo foi contratado.

## 1. Resumo executivo

| # | Item | Status |
|---|---|---|
| 1 | Acesso SSH à VPS | ✅ Nunca esteve realmente indisponível — engano de host (ver §2) |
| 2 | Upload de imagem de produto (RLS) | ✅ Corrigido, causa raiz real confirmada, validado (upload/delete/doc. privado) |
| 3 | Realtime ("Visitantes online agora") | 🟡 Causa raiz confirmada, correção pronta — falta o usuário rodar como root |
| 4 | Funcionalidades ausentes / comparação VPS × Vercel produção | ✅ Zero funcionalidade de produção perdida; zero branch inacabada incorporada |
| 4b | OTP do Master / Pixel+CAPI+catálogo Meta | ⬜ Pendentes de validação real (precisam do usuário: inbox real / Pixel ID de teste) |
| 5 | Backup criptografado + teste de restauração | ✅ Implementado, rodado e validado de ponta a ponta nesta sessão |
| 6 | CI/CD (GitHub Actions) | 🟡 Pipeline finalizado como proposta — falta o usuário cadastrar secrets e ativar |
| 7 | Plano de corte definitivo | ✅ Documentado (`docs/plano-corte-definitivo.md`) — **não executado**, conforme instrução |
| — | Desempenho VPS × Vercel | ✅ VPS 2–4x mais rápida em TTFB; gargalo sob carga identificado (não corrigido) |

## 2. Acesso SSH — não era uma queda real

O relatório anterior descrevia "acesso SSH parou de responder" como um
bloqueio real. Era um engano desta sessão: `177.155.229.105` (IP usado
nas tentativas anteriores) é o **IP público do próprio usuário/admin**,
liberado no allowlist do Caddy do homolog — não o IP da VPS. O IP real é
`187.53.121.88` (confirmado via `nslookup
homolog-mariaflor.modamariaflor.com.br`). A chave correta
(`~/.ssh/mariaflor_vps`) também precisa ser passada explicitamente
(`-i`), já que `ssh` não tenta chaves com nome não padrão
automaticamente. Com os dois corretos, a conexão funcionou de primeira —
o servidor (`srv2170581`) estava de pé o tempo todo, sem nenhuma
interrupção real, nenhuma reinicialização foi necessária.

## 3. Upload de imagem de produto — causa raiz real e correção

**Sintoma**: upload de foto de produto pelo painel falhava com `new row
violates row-level security policy`, só no self-host.

**Causa raiz confirmada** (duas hipóteses anteriores foram descartadas:
função de RLS sem reconhecer `master`, e divergência de configuração
entre Storage API e PostgREST): `@supabase/ssr` deriva o nome do cookie
de sessão a partir do host da URL do Supabase recebida, quando nenhum
`cookieOptions.name` explícito é passado. O client do **navegador**
(`src/lib/supabase/client.ts`, único fluxo que fala direto com o
Supabase do browser — upload de imagem) usava a URL **pública**; o
client do **servidor** (`server.ts`, `proxy.ts`) usava a URL **interna**
(`SUPABASE_INTERNAL_URL`, só existe no self-host). Hosts diferentes →
nomes de cookie diferentes → o navegador nunca encontrava a sessão que o
servidor gravou → toda chamada direta do navegador ao Supabase caía pra
`anon` → RLS bloqueava corretamente (a policy nunca teve bug; o cookie
é que apontava pro lugar errado). Confirmado via log do `storage-api`
(`"role":"anon"`) e inspeção do cookie real do navegador.

**Correção** (commit `03f1120`): nome de cookie fixo e idêntico
(`sb-mariaflor-auth-token`) nos três call sites de
`createBrowserClient`/`createServerClient`. **Zero mudança em RLS,
policies, grants ou permissões** — só nome de cookie no código do app,
conforme instrução explícita de não desabilitar RLS nem liberar
permissões excessivas. Sem efeito no Vercel.

**Validado**: upload de foto nova, criação completa de produto com
imagem (código interno sequencial, slug automático, imagem na vitrine
pública), exclusão de imagem, e — reconfirmado nesta sessão depois do fix
— proteção de documentos privados intacta: uma chamada à Storage API com
a anon key (sem sessão) contra um documento real de
`fulfillment-documents` devolve `404 NoSuchKey`.

## 4. Realtime — ainda pendente de execução como root

Causa raiz: o Realtime self-hosted resolve o tenant pelo header `Host`,
mas o Caddy não reescreve esse header, então recebe o domínio público e
não reconhece nenhum tenant. Correção pronta, consolidada (backup +
validação de sintaxe + aplicação + rollback automático):
[`infra/mariaflor-vps/fix-realtime-caddy.sh`](../infra/mariaflor-vps/fix-realtime-caddy.sh).
Não toca em nada do DeskComm. **Único passo pendente, do usuário**:

```sh
sudo sh /home/mariaflor-deploy/mariaflor/infra/mariaflor-vps/fix-realtime-caddy.sh
```

Atualização desta sessão: o script agora também valida automaticamente,
depois do reload, o handshake público de WebSocket do canal de presença
(`site-presence-v1`) contra o domínio público real (não só o container
interno) — relata `101 Switching Protocols` (sucesso) ou avisa pra
verificação manual, sem nunca imprimir a `ANON_KEY`.

## 5. Funcionalidades ausentes — comparação com a produção Vercel

Via Vercel MCP, confirmado que a produção atual no Vercel está no commit
`efe105abffdc55231c398d76cc6bcd1c5388b909` — o mesmo HEAD de
`origin/main`. `git merge-base feat/mariaflor-vps-migration origin/main`
devolve exatamente esse SHA, e não há nenhum commit de `origin/main`
ausente na branch da VPS (`git log
feat/mariaflor-vps-migration..origin/main` vazio) — **zero funcionalidade
de produção foi perdida**. A branch da VPS tem só 14 commits adicionais
por cima (infra + correções de self-host), nenhum deles de outra branch
em andamento (ex: `feature/nova-venda-cliente-recorrente`) — **nenhuma
funcionalidade inacabada foi incorporada**. `/admin/clientes` devolvendo
404 é confirmado idêntico em produção (não é regressão da migração).

**Ainda pendentes de validação real** (não bloqueiam o restante do
trabalho, mas bloqueiam o corte definitivo):
- **OTP do Master**: tela funciona, mas o SMTP do `mariaflor-auth` na VPS
  está com placeholders vazios (`SMTP_HOST`/`SMTP_USER`/`SMTP_PASS` = 0
  caracteres, confirmado nesta sessão) — hoje nenhum e-mail de OTP sai de
  fato. Não encontrado nenhum SMTP reaproveitável nas env vars da Vercel
  (confirmado via Vercel MCP): o SMTP de produção fica configurado direto
  no painel do Supabase Cloud (Project Settings → Authentication → SMTP
  Settings), fora do alcance desta sessão. **Dado que falta**: host,
  porta, usuário e senha do SMTP (o mesmo de produção, se puder ser
  reaproveitado, ou um novo) — com isso eu aplico no `.env.mariaflor` e
  testo com uma conta de teste autorizada.
- **Pixel/CAPI/catálogo Meta**: revisão do código (`src/lib/analytics/
  meta-capi.ts`) confirma a implementação completa — `event_id` igual ao
  do Pixel do browser (dedup), `fbp`, `fbc`, `em`/`fn`/`ln` (hash),
  `external_id`, e suporte nativo a `test_event_code` via
  `META_TEST_EVENT_CODE` (variável já existe, vazia, em vários ambientes
  da Vercel). Nesta sessão, preparado o restante da canalização que
  faltava: `NEXT_PUBLIC_META_PIXEL_ID` como build-arg em `Dockerfile.web` +
  `docker-compose.yml`, e `META_CONVERSIONS_API_TOKEN`/
  `META_TEST_EVENT_CODE` como env vars de runtime do serviço `web` — tudo
  aplicado e validado (`docker compose config`) na VPS, todos ainda vazios
  (= Pixel/CAPI continuam no-op, nenhum risco de contaminar indicadores
  reais). Falta só a validação ponta-a-ponta real, que depende do usuário
  pegar o Test Event Code no Gerenciador de Eventos da Meta (Events
  Manager → Fonte de dados → Pixel/Dataset → aba "Test events") e de um
  rebuild controlado com Pixel ID de teste.

## 6. Backup criptografado + restauração — implementado e validado

`infra/mariaflor-vps/backup.sh`: dump do banco inteiro (public + auth +
storage, via `pg_dump -Fc`) + arquivos do bucket de Storage (volume
Docker) + config (`.env.mariaflor`, `docker-compose.yml`) — tudo
empacotado e criptografado com **GPG simétrico AES-256** (passphrase
gerada na própria VPS, fora do git, permissão 600). Cron diário instalado
no usuário `mariaflor-deploy` (sem root: `0 3 * * *`, retenção de 14
dias).

**Transferência externa automatizada (concluído nesta sessão)**: a cópia
de 4,68 GB já confirmada no computador local foi complementada com
`infra/mariaflor-vps/local-backup-externo/sync-backup-externo.ps1`
(roda local, agendado via Tarefa Agendada do Windows
`MariaFlor-Backup-Externo-Diario`, diária, `StartWhenAvailable`) que:
busca o backup mais recente na VPS, baixa se ainda não existir
localmente, **valida integridade de verdade** (descriptografa com GPG +
confere a estrutura do tar interno — não só confia no `exit 0`), aplica
retenção local de 14 dias e gera um marcador de falha visível
(`ULTIMA-SINCRONIZACAO-FALHOU.txt`) se qualquer passo quebrar — sem
contratar nenhum serviço novo. Executado manualmente nesta sessão como
teste: **sucesso** (GPG descriptografou e o tar interno validou íntegro).
A passphrase de descriptografia também foi copiada pra
`C:\Users\Tiago\mariaflor-backups\chave-recuperacao\` — disponível pra
recuperação mesmo que a VPS fique inacessível. Réplica rsync pra um
destino externo adicional que o usuário já controle continua disponível
como opção (`MARIAFLOR_BACKUP_OFFSITE_RSYNC` em `backup.sh`), desativada
por padrão.

`infra/mariaflor-vps/restore-test.sh`: restauração **real e isolada**
(rede/volume/container próprios, nunca o `mariaflor-db` real nem o
DeskComm). Primeiro backup real gerado (4,68 GB) e restaurado com
sucesso: `products` = 796, `profiles` = 2, `auth.users` = 38,
`fulfillment_records` = 54, 2.793 arquivos no tar de Storage — todos
confirmados contra os números esperados da carga de dados original.
Duas falhas reais no processo foram encontradas e corrigidas ao vivo
(documentadas em detalhe em `docs/vps-migration-data-cutover.md`):
conflito entre o bootstrap interno da imagem `supabase/postgres` (schemas
criados automaticamente no boot, pelo role `supabase_admin`, não
`postgres`) e o dump; e uma condição de corrida onde esse bootstrap
continua rodando migrações em segundo plano mesmo depois do Postgres já
aceitar conexões.

## 7. CI/CD — pipeline ativado (aguardando merge), ainda não disparado

`infra/mariaflor-vps/deploy-mariaflor-vps.yml` (antes só proposto):
build externo (GitHub Actions, nunca na VPS) → push pra `ghcr.io` → deploy
via SSH com `docker compose pull` pela tag da imagem → gate de saúde
(healthcheck Docker **+** chamada real a `/api/ready`) → rollback
automático pra imagem anterior se o gate falhar. `docker-compose.yml` da
VPS atualizado de forma aditiva (`image: ${WEB_IMAGE:-mariaflor-web:latest}`,
build local manual continua funcionando sem nenhuma env var nova) —
aplicado e validado na VPS sem reiniciar nenhum container.

O gatilho é só `workflow_dispatch` (execução manual pelo botão "Run
workflow" na aba Actions) — **nenhum push automático dispara o deploy**,
de propósito. Repositório confirmado: `tiagopba/maria-flor-vitrine`.

**Progresso nesta sessão**: os 4 secrets de SSH foram cadastrados pelo
usuário; a chave dedicada do CI (`MARIAFLOR_SSH_KEY`) foi gerada na VPS
(autorizada explicitamente em chat após o classificador ter bloqueado a
primeira tentativa, sem confirmação, por ser criação de credencial) e
autorizada só pro usuário `mariaflor-deploy`; o arquivo foi movido de
`github-workflows-proposed/` pra `.github/workflows/` e o PR
[#1](https://github.com/tiagopba/maria-flor-vitrine/pull/1) foi aberto
contra `main`. **Falta só o usuário dar merge nesse PR** — minha tentativa
de merge foi bloqueada pelo classificador de segurança da plataforma
(categoria "ação destrutiva/indesejada"), corretamente, por mudar estado
compartilhado do repositório sem confirmação direta no momento. O
GitHub só reconhece o `workflow_dispatch` depois que o arquivo existir na
branch default — por isso nenhum deploy real foi disparado ainda. Cópias
temporárias da chave privada (local, em
`C:\Users\Tiago\.ssh\mariaflor-ci-deploy-key\`) continuam guardadas até o
primeiro deploy real ser validado, como pedido.

## 8. Plano de corte definitivo — preparado, não executado

Documento completo: [`docs/plano-corte-definitivo.md`](plano-corte-definitivo.md).
Cobre pré-requisitos bloqueantes, sincronização incremental final (Cloud
→ VPS), configuração de produção (Caddy/domínio oficial/HTTPS/env
vars/monitoramento — tudo **planejado**, nada criado), plano de rollback
sem perda de dados, e a sequência de execução passo a passo. **Nenhum
passo foi executado** — DNS oficial, Vercel e Supabase Cloud continuam
intocados. Domínio oficial de produção confirmado via Vercel MCP:
`www.modamariaflor.com.br` (+ redirect de `modamariaflor.com.br`).

## 9. Desempenho — Vercel × VPS (sem mudança desde o corte anterior)

VPS 2–4x mais rápida que Vercel em TTFB de página; entrega de imagem
equivalente. Sob burst de 25 requisições concorrentes, `mariaflor-web`/
`mariaflor-db` tiveram picos de CPU de 37–41% e o tempo de resposta
degradou quase 10x — sem afetar o DeskComm. Recomendação ainda não
aplicada: revisar `deploy.resources.limits` no `docker-compose.yml` e
rodar um teste de carga mais realista antes do corte.

## 10. Limpeza realizada nesta sessão

Conta de teste descartável `qa-homolog-admin-test2@example.invalid`
removida (`DELETE FROM auth.users ... RETURNING`, cascade confirmado pra
`profiles`, zero resíduo). Produtos de teste já haviam sido arquivados em
etapas anteriores.

## 11. Pendências reais (próxima ação do usuário)

1. **Executar como root** o fix do Realtime (§4) — único passo que
   precisa de privilégio que esta sessão não tem (comando pronto, com
   validação automática do handshake público embutida).
2. **Fornecer os dados de SMTP** (host/porta/usuário/senha, idealmente
   reaproveitando o de produção) pra ativar OTP de verdade na VPS — hoje
   os placeholders estão vazios (§5). Depois disso, um teste controlado
   com conta autorizada fica pronto pra rodar.
3. **Pegar o Test Event Code** no Gerenciador de Eventos da Meta (Events
   Manager → Fonte de dados → aba "Test events") e um Pixel ID de teste
   pra eu rebuildar e validar Pixel/CAPI ponta-a-ponta (§5) — toda a
   canalização (código + build-args + env vars) já está pronta.
4. **Dar merge no PR [#1](https://github.com/tiagopba/maria-flor-vitrine/pull/1)**
   (§7) — único passo que falta pra ativar o workflow de deploy; meu
   merge foi bloqueado pelo classificador de segurança da plataforma
   (mudança de estado compartilhado do repositório). Os 4 secrets já
   estão cadastrados e a chave dedicada do CI já foi gerada (autorizada
   em chat) e autorizada na VPS.
5. **Revisar** os limites de CPU/memória do `docker-compose.yml` antes
   de qualquer teste de carga mais realista (§9) — não aplicado, só
   recomendado.
6. **Aprovar** (ou não) cada etapa do plano de corte definitivo (§8)
   quando os itens acima estiverem resolvidos — nenhuma execução
   acontece sem essa aprovação explícita.

**Totalmente concluído nesta sessão** (sem pendência): backup externo
automatizado diariamente com integridade/retenção/alerta (§6), revisão
do plano de corte cobrindo sessões/autenticação e esclarecimento do
"noindex" (§8 / `plano-corte-definitivo.md`), chave SSH dedicada do CI/CD
gerada e autorizada na VPS, canalização de env vars do Pixel/CAPI
preparada (ainda vazia/no-op).

Nenhum outro item depende de mim nesta frente agora, exceto disparar e
validar o deploy real depois do merge do PR #1 (passo 4) — o restante do
trabalho tecnicamente possível sem root/credenciais externas/merge foi
concluído e validado nesta sessão.

---

Documentação técnica detalhada: [`docs/vps-migration-data-cutover.md`](vps-migration-data-cutover.md) ·
Plano de corte: [`docs/plano-corte-definitivo.md`](plano-corte-definitivo.md).
