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
- **OTP do Master**: tela funciona, fluxo completo precisa de inbox real.
- **Pixel/CAPI/catálogo Meta**: Pixel não carrega nesta build (de
  propósito, por segurança) — precisa rebuild controlado com Pixel ID de
  teste + Test Event Code.

## 6. Backup criptografado + restauração — implementado e validado

`infra/mariaflor-vps/backup.sh`: dump do banco inteiro (public + auth +
storage, via `pg_dump -Fc`) + arquivos do bucket de Storage (volume
Docker) + config (`.env.mariaflor`, `docker-compose.yml`) — tudo
empacotado e criptografado com **GPG simétrico AES-256** (passphrase
gerada na própria VPS, fora do git, permissão 600). Cron diário instalado
no usuário `mariaflor-deploy` (sem root: `0 3 * * *`, retenção de 14
dias). Uma cópia está sendo trazida pra fora da VPS (máquina local do usuário,
via `scp`, ~4,68 GB) nesta mesma sessão, sem contratar nenhum serviço
novo — réplica rsync pra um destino externo que o usuário já controle
está pronta como opção (`MARIAFLOR_BACKUP_OFFSITE_RSYNC`), mas desativada
por padrão (não assumi nenhuma conta/credencial externa em nome do
usuário).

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

## 7. CI/CD — pipeline finalizado como proposta (não ativado)

`infra/mariaflor-vps/github-workflows-proposed/deploy-mariaflor-vps.yml`:
build externo (GitHub Actions, nunca na VPS) → push pra `ghcr.io` → deploy
via SSH com `docker compose pull` pela tag da imagem → gate de saúde
(healthcheck Docker **+** chamada real a `/api/ready`) → rollback
automático pra imagem anterior se o gate falhar. `docker-compose.yml` da
VPS atualizado de forma aditiva (`image: ${WEB_IMAGE:-mariaflor-web:latest}`,
build local manual continua funcionando sem nenhuma env var nova) —
aplicado e validado na VPS sem reiniciar nenhum container.

**Decisão do usuário, não feita aqui** (ativação muda o comportamento do
repositório/CI, por isso não decidi sozinho): cadastrar os 4 secrets de
SSH no GitHub (Settings → Secrets and variables → Actions:
`MARIAFLOR_SSH_HOST`, `MARIAFLOR_SSH_USER`, `MARIAFLOR_SSH_KEY`,
`MARIAFLOR_SSH_PORT`) e mover o arquivo de `github-workflows-proposed/`
pra `.github/workflows/`.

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
   precisa de privilégio que esta sessão não tem.
2. **Disponibilizar** inbox real (OTP) e Pixel ID de teste + Test Event
   Code (Meta) pra validar os dois últimos itens funcionais pendentes
   (§5).
3. **Decidir e ativar** o CI/CD (§7) — cadastrar secrets e mover o
   workflow, quando quiser.
4. **Revisar** os limites de CPU/memória do `docker-compose.yml` antes
   de qualquer teste de carga mais realista (§9) — não aplicado, só
   recomendado.
5. **Aprovar** (ou não) cada etapa do plano de corte definitivo (§8)
   quando os itens acima estiverem resolvidos — nenhuma execução
   acontece sem essa aprovação explícita.

Nenhum outro item depende de mim nesta frente agora — o restante do
trabalho tecnicamente possível sem root/credenciais externas foi
concluído e validado nesta sessão.

---

Documentação técnica detalhada: [`docs/vps-migration-data-cutover.md`](vps-migration-data-cutover.md) ·
Plano de corte: [`docs/plano-corte-definitivo.md`](plano-corte-definitivo.md).
