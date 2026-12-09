# Handoff — Migração Vitrine Maria Flor para VPS própria

> Documento de retomada. Objetivo: uma nova sessão continuar exatamente de
> onde esta parou, sem repetir auditorias, testes ou trabalho já concluído.
> Gerado em 2026-12-07, a ~92% da janela de contexto da sessão anterior.

## 0. Onde estamos (resumo de 1 parágrafo)

A migração (Vercel+Supabase Cloud → VPS Hostinger própria, que já roda o
DeskComm CRM em produção) está com **todos os bugs reais conhecidos
corrigidos e validados ao vivo**: SMTP, template de e-mail OTP (8 dígitos,
PT-BR, identidade visual), login Master, e Realtime ("Visitantes online
agora", dois bugs de Caddy corrigidos). O script de rollback
VPS→Cloud foi estendido (auth.users + detecção de exclusões) e testado de
ponta a ponta num ambiente **isolado e descartável**, nunca tocando dados
reais. Falta **apenas** a validação de Pixel/CAPI do Meta (dados de teste
já recebidos do usuário, validação ainda não iniciada) e, depois disso,
executar a sincronização final + corte real — que **não deve ser
executado sem aprovação explícita, separada, do usuário**, e **nunca**
envolve alterar o DNS oficial ou cancelar Vercel/Supabase Cloud.

## 1. Branch e localização dos arquivos

- **Branch de trabalho:** `feat/mariaflor-vps-migration`
  (remoto: `https://github.com/tiagopba/maria-flor-vitrine.git`)
- **Worktree local:** `C:\Users\Tiago\Desktop\CURSO IA\mariaflor-vps-migration-worktree`
  (⚠️ **não** é o mesmo diretório da sessão principal, que fica em
  `C:\Users\Tiago\Desktop\CURSO IA\VITRINE MARIA FLOR` na branch
  `feature/nova-venda-cliente-recorrente` — trabalho não relacionado e
  não tocado por esta migração).
- Working tree da branch de migração está **limpo** (sem pendências não
  commitadas) neste momento.
- PR [#1](https://github.com/tiagopba/maria-flor-vitrine/pull/1) (CI/CD)
  já foi mergeado em `main` em sessão anterior.

### Últimos commits relevantes (mais recente primeiro)

```
fd90d13 fix(vps): corrige path do Realtime no Caddy (handle_path cortava demais)
70d479d fix(vps): reproduz template de e-mail OTP do Supabase Cloud no GoTrue self-hosted
5b5a2e8 feat(rollback): adiciona sync de auth.users, deteccao de exclusoes e checklist de corte
c703a87 feat(rollback): prepara automacao de sincronizacao reversa VPS -> Cloud
f43b83a feat(vps): script unico para configurar SMTP e corrigir Realtime
6070e8f feat(vps): permite SMTP_SENDER_NAME configuravel pro GoTrue
7a49a22 perf(vps): persiste o cache de otimizacao de imagem do Next.js em volume
```

## 2. Etapas concluídas e validadas (não repetir)

| # | Item | Status | Evidência / commit |
|---|---|---|---|
| 1 | Bug de upload de imagem | ✅ | commit `03f1120`; upload/delete/proteção validados |
| 2 | Backup criptografado + restore | ✅ | `backup.sh`/`restore-test.sh`; backup real + restore isolado validados |
| 3 | CI/CD com rollback automático | ✅ | PR #1 mergeado; 6 bugs reais corrigidos; deploy real + rollback validados ponta a ponta |
| 4 | SMTP (envio real de e-mail) | ✅ | Confirmado por recebimento real na caixa do usuário |
| 5 | Template de e-mail OTP (8 dígitos, PT-BR, visual Maria Flor) | ✅ | commit `70d479d` + sidecar `mail-templates`; e-mail real recebido com código correto (84672105, depois 88272573) |
| 6 | Login Master (OTP) | ✅ | Validado ao vivo no navegador, duas vezes |
| 7 | Realtime — bug 1 (Host header) | ✅ | `fix-realtime-caddy.sh`, aplicado em sessão anterior |
| 8 | Realtime — bug 2 (path: `handle_path` cortava `/realtime/v1` inteiro) | ✅ | commit `fd90d13`, `fix-realtime-path-caddy.sh`; validado com teste real de 2 abas (0→1→0) |
| 9 | Painel admin (Dashboard) funcionando no homolog | ✅ | Validado ao vivo no navegador |
| 10 | DeskComm CRM intocado durante todas as mudanças | ✅ | Containers `healthy`, uptime de 2 semanas inalterado após cada `caddy reload` |
| 11 | Script de rollback VPS→Cloud estendido (`auth.users` + detecção de exclusões) | ✅ | commit `5b5a2e8`; testado em ambiente Docker isolado e descartável na própria VPS, com dados fictícios — nunca tocou dados reais |
| 12 | Checklist definitivo de corte (sync, escrita concorrente, DNS, HTTPS, monitoramento) | ✅ | `docs/plano-corte-definitivo.md` §6 |

**Não repetir:** nenhum destes testes precisa ser refeito. Se algo parecer
quebrado, suspeitar primeiro de regressão nova, não assumir que o item
antigo falhou.

## 3. Arquitetura atual da VPS (homolog)

Stack Docker Compose em `infra/mariaflor-vps/docker-compose.yml`, serviços:

- `db` — Postgres (Supabase self-hosted)
- `mail-templates` — sidecar Caddy estático (interno, só em `mariaflor_net`,
  **nunca exposto publicamente**) servindo o HTML do template de e-mail
  OTP em `http://mariaflor-mail-templates/magic-link.html`. Criado porque
  GoTrue só aceita template de e-mail via HTTP(S) em tempo de envio (sem
  suporte a `file://`), confirmado no código-fonte do GoTrue.
- `auth` — GoTrue (Supabase Auth self-hosted), com env vars de template/
  assunto/expiração/tamanho de OTP configuradas para reproduzir exatamente
  o comportamento do Supabase Cloud (8 dígitos, 1h de expiração, assunto
  em PT-BR).
- `rest` / `rest-healthcheck` — PostgREST
- `storage` — Supabase Storage self-hosted
- `realtime` — Supabase Realtime (Presence/WebSocket)
- `internal-gateway` — roteamento interno
- `web` — app Next.js (imagem `mariaflor-web`, build via `Dockerfile.web`)

**Caddy de borda** (não faz parte deste compose — é o Caddy que já serve o
DeskComm, container `deskcommcrm-caddy-1`, arquivo de site em
`/root/DeskcommCRM/caddy-sites/mariaflor-homolog.caddy`, só legível via
`docker exec deskcommcrm-caddy-1 cat ...`, pois `mariaflor-deploy` não tem
root). Site homolog: `homolog-mariaflor.modamariaflor.com.br`, com
**allowlist de IP** (bloqueia acesso público — é assim que o homolog fica
"invisível" sem precisar de noindex). Rotas: `/rest/v1/*`, `/auth/v1/*`,
`/storage/v1/*` (com exceção pública em `/storage/v1/object/public/*`),
`/realtime/v1/*` (agora `handle` + `uri replace /realtime/v1/ /socket/ 1`,
**não** `handle_path`, e com `header_up Host realtime-dev`).

**Padrão crítico para qualquer rebuild/recriação de serviço:**
```
docker compose --env-file .env.mariaflor --env-file .deploy.env up -d --no-deps <service>
```
Omitir `.deploy.env` recria com imagem local desatualizada — erro já
cometido e corrigido em sessão anterior.

Scripts de correção na VPS (idempotentes, com backup+validação+reload
automáticos, nunca `restart`):
- `infra/mariaflor-vps/fix-realtime-caddy.sh` (Host header — já aplicado)
- `infra/mariaflor-vps/fix-realtime-path-caddy.sh` (path — já aplicado)
- `infra/mariaflor-vps/configurar-smtp-e-realtime.sh`
- `infra/mariaflor-vps/backup.sh` / `restore-test.sh`

## 4. Configurações e integrações existentes (sem credenciais)

- **SMTP**: configurado e confirmado funcionando (envio real recebido).
- **Template de e-mail OTP**: idêntico ao do Supabase Cloud, servido pelo
  sidecar `mail-templates`. Arquivo fonte:
  `infra/mariaflor-vps/email-templates/magic-link.html`. Assunto via env
  var `GOTRUE_MAILER_SUBJECTS_MAGIC_LINK`. Comprimento/expiração via
  `GOTRUE_MAILER_OTP_LENGTH=8` / `GOTRUE_MAILER_OTP_EXP=3600`.
- **Realtime**: Presence channel público (`SitePresenceTracker.tsx` nas
  páginas públicas, `RealtimeVisitorsCard.tsx` no Dashboard), validado
  funcionando ponta a ponta via WebSocket real.
- **Meta Pixel/CAPI**: hoje **vazio/no-op** na imagem do homolog, de
  propósito (`src/lib/analytics/meta-capi.ts`, `meta-pixel.ts`,
  `capi-actions.ts`, `meta-hash.ts` — implementação já existe no código,
  inclusive dedupe por `event_id` e parâmetros `fbp`/`fbc`/`external_id`
  hasheado). Env vars relevantes (`infra/mariaflor-vps/.env.mariaflor.example`
  linhas 35-44): `NEXT_PUBLIC_META_PIXEL_ID`, `META_CONVERSIONS_API_TOKEN`,
  `META_TEST_EVENT_CODE` — todas vazias hoje no homolog.
- **Rollback VPS→Cloud**: `scripts/rollback-sync-vps-to-cloud.mts`,
  sempre dry-run por padrão, exige `--apply --confirm <rótulo>` pra
  gravar. Credenciais só em `.env.rollback` local (gitignored), criado na
  hora, nunca preenchido de antemão.

## 5. Estado atual dos testes Pixel e CAPI (em andamento, não concluído)

**O usuário já autorizou e enviou os dados de teste nesta sessão**, mas a
validação em si **ainda não foi iniciada** (sessão interrompida para gerar
este handoff antes do limite de contexto).

Dados recebidos (não são segredo — Pixel ID é público por natureza, é o
mesmo Pixel real de produção; Test Event Code é efêmero e só serve para
marcar eventos de teste no Meta):
- `NEXT_PUBLIC_META_PIXEL_ID=820647316924811` (Pixel **real** de produção
  da Maria Flor — deve ser preservado, catálogo/histórico/campanhas
  intocados)
- `META_TEST_EVENT_CODE=TEST87488`
- Token CAPI: **reaproveitar o existente** (não foi passado em texto —
  presumivelmente já está configurado em algum lugar seguro na VPS/CI;
  **confirmar onde antes de prosseguir** — não estava nas env vars lidas
  nesta sessão, que estavam vazias)

Itens a validar (pedido explícito do usuário, nenhum feito ainda):
- [ ] PageView
- [ ] ViewContent
- [ ] Search
- [ ] AddToCart (favoritos)
- [ ] Lead ("Quero essa peça" / WhatsApp)
- [ ] Pixel do navegador
- [ ] Conversions API (servidor)
- [ ] Deduplicação pelo `event_id` (pixel vs. CAPI)
- [ ] Parâmetros `fbp`, `fbc` e `external_id`
- [ ] Correspondência dos IDs de produto com o catálogo Meta

**⚠️ Ponto técnico crítico levantado pelo próprio usuário, ainda sem
solução aplicada:** `META_TEST_EVENT_CODE` isola automaticamente os
eventos do **servidor** (CAPI) na aba "Test events" do Meta — mas **não**
isola sozinho os eventos do **navegador** (Pixel), porque o Pixel ID
continua sendo o real de produção. Marcar eventos de pixel de navegador
como teste no Meta Events Manager normalmente requer usar a própria
sessão de "Test Events" do Events Manager (abrir o site through o link/
sessão que o Events Manager fornece naquela aba, o que correlaciona os
disparos do pixel daquele navegador como teste) — isso **ainda não foi
pesquisado/confirmado em profundidade nesta sessão**, é a @primeira
coisa a decidir na retomada@ antes de tocar em qualquer env var ou
rebuildar a imagem. Alternativa que o usuário já autorizou se necessário:
"utilizar uma fonte de dados separada para os testes do navegador" (ex.:
um Dataset/Pixel de teste separado só para o Pixel do navegador, mantendo
o Pixel real só no lado CAPI/servidor) — **decisão ainda não tomada**.

Nenhuma env var foi alterada, nenhuma imagem foi rebuilded, nenhum
container foi recriado para este item ainda.

## 6. Plano de sincronização definitiva e corte

Documentado por completo em
[`docs/plano-corte-definitivo.md`](plano-corte-definitivo.md) — **ler
esse arquivo inteiro antes de prosseguir com o corte**, ele já tem tudo
isso. Resumo das seções:

- **§1** — tabela de pré-requisitos bloqueantes (ver §7 deste handoff pra
  status atualizado).
- **§2** — sincronização incremental final Cloud→VPS (paginação por
  `created_at`/`updated_at`, não por PK; reverificar exclusões; re-rodar
  `scratchpad/verify-table.js` nas ~35 tabelas).
- **§3** — configuração de produção a preparar (Caddyfile de produção sem
  allowlist, variáveis de ambiente reais, efeito esperado de logout em
  massa por troca de JWT secret — não é bug).
- **§4** — rollback sem perda de dados (manter Vercel ativo por período de
  observação; `scripts/rollback-sync-vps-to-cloud.mts` só se um rollback
  real for acionado).
- **§5** — sequência de execução de alto nível.
- **§6** — checklist definitivo de execução (6.1 sincronização, 6.2
  controle de escrita concorrente via modo manutenção da Vercel, 6.3 DNS/
  HTTPS, 6.4 monitoramento, 6.5 confirmação de prontidão).

## 7. Pendências reais restantes (ordem de execução)

1. **Pixel/CAPI (bloqueante, em andamento)** — decidir a estratégia de
   isolamento do navegador (§5 acima), configurar env vars de teste no
   homolog, rebuildar a imagem `mariaflor-web` com o build-arg
   `NEXT_PUBLIC_META_PIXEL_ID`, validar os 10 itens listados no §5, depois
   **remover `META_TEST_EVENT_CODE` da config de teste** (deixar vazio de
   novo) antes de qualquer uso real.
2. **Teste de carga realista + ajuste de limites de CPU/memória** —
   pendente desde sessão anterior; sob burst de 25 requisições
   concorrentes, tempo de resposta chegou a ~2,8s; recomendação de revisar
   `deploy.resources.limits` no `docker-compose.yml` ainda não aplicada.
   **Instrução permanente do usuário: não contratar upgrade de VPS** — só
   ajustar limites/configuração se necessário.
3. **Sincronização incremental final Cloud→VPS** (`plano-corte-definitivo.md`
   §2) — ainda não executada (só a carga inicial e os testes isolados
   foram feitos).
4. **Caddyfile de produção** (sem allowlist, domínio oficial) — ainda não
   criado, só o de homolog existe.
5. **Corte real** (troca de DNS, rebuild com env vars de produção) — só
   com aprovação explícita e separada do usuário, seguindo o checklist
   §6 do `plano-corte-definitivo.md` à risca.

## 8. Restrições e autorizações já concedidas (vigentes, não expiram)

**Restrições permanentes (nunca fazer sem aprovação explícita separada):**
- Nunca alterar o DNS oficial (`modamariaflor.com.br`/`www.modamariaflor.com.br`).
- Nunca cancelar ou pausar o projeto Vercel ou o Supabase Cloud.
- Nunca modificar ou comprometer o DeskComm CRM (outro site/stack na mesma
  VPS, em produção).
- Nunca expor credenciais/segredos em logs, commits ou chat.
- Nunca criar novas credenciais de acesso ou contas cloud sem confirmação
  explícita no chat.
- Usar exclusivamente valores do Supabase self-hosted (homolog) — nunca
  credenciais da Cloud — em qualquer trabalho de homolog/teste.
- Preservar o mecanismo de rollback automático já validado.
- Não contratar upgrade de VPS.
- Não repetir testes já aprovados (ver §2 deste documento).
- Não realizar novas otimizações/refatorações/alterações desnecessárias —
  entregar só as pendências indispensáveis.
- Para o Pixel/CAPI especificamente: preservar o Pixel atual, catálogo,
  histórico e campanhas existentes; não contaminar indicadores reais de
  produção; remover o Test Event Code da configuração de produção depois
  da validação.

**Autorizações já concedidas (não precisam ser repedidas):**
- Fazer qualquer correção técnica reversível sem pedir aprovação a cada
  passo (mas **pedir antes de**: merge em `main`, alterar Secrets/Variables
  do GitHub, gerar chaves SSH, alterar configurações da Vercel).
- Usar o Docker da VPS Hostinger para testes isolados (nunca mais insistir
  em corrigir o Docker Desktop local do Windows — instrução explícita do
  usuário, já cumprida e não deve ser revisitada).
- Testar o script de rollback em ambiente temporário/isolado na VPS, com
  dados fictícios, nunca contra bancos reais — já feito, não repetir.
- Validar Pixel/CAPI em homolog usando o Pixel real de produção + Test
  Event Code de teste (`TEST87488`), com cuidado de isolamento do
  navegador (ver §5) — "AUTORIZADO PROSSEGUIR" (texto literal do usuário).

## 9. Próximos passos em ordem de execução (para a nova sessão)

1. Ler este documento inteiro + `docs/plano-corte-definitivo.md` inteiro.
2. Decidir e documentar a estratégia de isolamento de eventos de navegador
   do Meta Pixel (§5 acima) antes de tocar em qualquer configuração.
3. Confirmar onde está o `META_CONVERSIONS_API_TOKEN` existente (CI? env
   da VPS? não localizado nesta sessão) e reaproveitar sem expor o valor.
4. Configurar env vars de teste no homolog, rebuildar `mariaflor-web` com
   `NEXT_PUBLIC_META_PIXEL_ID=820647316924811` como build-arg.
5. Validar via navegador (Claude in Chrome) os 10 itens do checklist do §5,
   usando duas fontes de evidência: Meta Events Manager (aba Test Events)
   e logs do servidor (CAPI).
6. Remover `META_TEST_EVENT_CODE` da configuração depois de validar.
7. Reportar resultado consolidado ao usuário e perguntar se pode avançar
   para o item 2 do §7 (teste de carga) ou direto para a sincronização
   final (§7 item 3) — **não iniciar a sincronização final ou o corte sem
   essa confirmação explícita**.
8. Seguir a ordem do §7 deste documento até a confirmação final de
   prontidão — o corte em si só acontece com aprovação explícita e
   separada do usuário, nunca como consequência de uma aprovação anterior.

## 10. Incidente pós-corte (2026-12-07) — causa raiz: DNS, não VPS

**Contexto:** após o corte de produção para a VPS, o usuário reportou quatro
falhas no painel admin: link de seleção/favoritos (fotos do carrinho) não
gerava; arquivar produto retornava "permission denied for table products";
confirmação de envio retornava "Não foi possível confirmar o envio"; e
alterar a situação do objeto (entregas) falhava.

**Investigação (resumo):** horas de diagnóstico direto na VPS (Server
Actions, `pg_stat_statements`, GRANTs, RLS, `is_admin()`, segredos JWT)
não encontraram nenhum problema real — `pg_stat_statements` nunca
registrava as tentativas de escrita chegando ao Postgres da VPS, e os
GRANTs/RLS confirmados diretamente no banco (`information_schema.role_table_grants`,
`pg_policies`) estavam corretos para `products` e `fulfillment_records`.

**Causa raiz confirmada:** `www.modamariaflor.com.br` estava resolvendo,
em resolvedores DNS recursivos (tanto no ambiente de teste quanto no
computador do próprio usuário), para o IP antigo da Vercel (`76.76.21.21`)
em vez do IP da VPS (`187.53.121.88`) — cache desatualizado (TTL ~4h)
pós-corte. O registro autoritativo (Hostinger) já estava correto desde o
corte; confirmado via `nslookup www.modamariaflor.com.br 8.8.8.8` (correto)
vs. resolvedor local (desatualizado). Ou seja: **todo navegador afetado
estava caindo silenciosamente na Vercel/Supabase Cloud abandonados**, não
na VPS — por isso as quatro funcionalidades pareciam quebradas sem nenhum
erro correspondente no lado da VPS.

**Resolução:** nenhuma. Não havia nada a corrigir no código, GRANTs, RLS
ou configuração da VPS — confirmado em produção real, direto no domínio
oficial, após a propagação do DNS terminar (usuário testou as quatro
funcionalidades via `hosts` file apontando para `187.53.121.88` e depois
no fluxo normal, todas funcionando). Nenhum código, GRANT ou política RLS
foi alterado por esta investigação; os únicos commits deste período
(`bb7ba1d`, `e30fc79` em `shared-selections.ts`) foram tentativas
exploratórias revertidas para a implementação original simples — o código
final é idêntico, em efeito, ao que existia antes da investigação.

**Lição para futuras sessões:** diante de um "funcionava antes da migração
e agora não funciona" logo após um corte de DNS, **verificar propagação
de DNS primeiro** (`nslookup <dominio> 8.8.8.8` vs. resolvedor local, ou
`curl --resolve <dominio>:443:<ip-novo> https://...`) antes de qualquer
hipótese de código/GRANT/RLS — evita horas de diagnóstico server-side
sobre um sintoma puramente client-side de cache de DNS.

**Pendência identificada nesta sessão:** o único workflow de deploy
(`.github/workflows/deploy-mariaflor-vps.yml`) era disparo manual
(`workflow_dispatch`), não automático em push/merge, e seus comentários de
cabeçalho ainda descreviam o ambiente da VPS como "homologação". **Resolvida
no mesmo dia — ver §12.**

## 11. Incidente Pixel/CAPI pós-corte (2026-12-09) — causa raiz: Dockerfile desatualizado fora do Git

**Contexto:** após o corte de produção, o Pixel Meta (`820647316924811`) e a
Conversions API pararam de disparar — confirmado que funcionavam antes da
migração (Vercel).

**Causa raiz confirmada:** `/home/mariaflor-deploy/mariaflor/app/Dockerfile`
na VPS é uma cópia manual (scp), **não rastreada no Git**, que ficou
desatualizada em relação ao `infra/mariaflor-vps/Dockerfile.web` canônico —
faltavam as linhas `ARG NEXT_PUBLIC_META_PIXEL_ID` / `ENV
NEXT_PUBLIC_META_PIXEL_ID=${NEXT_PUBLIC_META_PIXEL_ID}` (adicionadas ao
arquivo do Git no commit `2c3e264`, nunca sincronizadas pra VPS). O Docker
**ignora em silêncio** um `--build-arg` sem `ARG` correspondente no
Dockerfile (nenhum erro, nenhum warning no log padrão) — então o Pixel ID
nunca foi inlinado em nenhum build de produção desde o corte, quebrando ao
mesmo tempo o Pixel do navegador (`MetaPixel.tsx` retorna `null` sem
`pixelId`) e a CAPI server-side (`sendCapiEvent` sai sem fazer nada sem
`pixelId`) — mesmo mecanismo, duas superfícies.

**Resolução:**
1. `infra/mariaflor-vps/Dockerfile.web` (correto, do Git) copiado por cima do
   `app/Dockerfile` divergente da VPS; imagem rebuildada; container
   recriado.
2. Comprovação real, não assumida: Pixel ID confirmado no bundle compilado
   (`.next/static`); `window.fbq` ativo e tag de config do Facebook com o ID
   correto injetada no DOM real; eventos `ViewContent` e `Lead` confirmados
   **aceitos pela própria Meta** (HTTP 200, `events_received:1`,
   `fbtrace_id` real) via log de diagnóstico temporário, depois revertido e
   confirmado ausente da imagem final.
3. Guarda permanente em `infra/mariaflor-vps/preparar-imagem-producao.sh`:
   falha alto, antes do build, se `app/Dockerfile` não declarar o `ARG` do
   Pixel.
4. Correção estrutural definitiva: ver §12 — com o build passando a
   acontecer só no GitHub Actions (nunca lendo o `app/Dockerfile` da VPS),
   essa classe de divergência fica estruturalmente impossível no caminho
   normal de deploy.

**Nenhum Pixel novo foi criado, nenhuma campanha/catálogo alterado, nenhum
evento duplicado** — o `event_id` de dedupe já existia e não foi tocado.

## 12. CI/CD definitivo de produção (2026-12-09)

**Autorizado pelo usuário** a configurar o pipeline definitivo, reaproveitando
o workflow e os secrets já existentes (`deploy-mariaflor-vps.yml`, que já
tinha build no GitHub Actions + push pro ghcr.io + deploy via SSH +
healthcheck + rollback automático desde a fase de homologação).

**Mudanças feitas:**
- **Gatilho automático**: `on: push: branches: [main]`, mantendo também
  `workflow_dispatch` manual. Só `main` vira produção.
- **Concorrência**: `concurrency: group: deploy-mariaflor-vps-producao,
  cancel-in-progress: false` — uma segunda execução (push ou manual) espera
  a primeira terminar em vez de rodar em paralelo contra o mesmo container.
- **Build-arg do Pixel** (`NEXT_PUBLIC_META_PIXEL_ID`) adicionado ao `docker
  build` e ao `npm run build` de validação — faltava antes (causa raiz do
  §11).
- **Gate do Pixel**: novo passo entre o build e o push que extrai
  `.next/static` da imagem recém-buildada e falha o job (antes de publicar
  no ghcr.io ou disparar o deploy) se o Pixel ID não estiver presente —
  impede a regressão do §11 de se repetir silenciosamente.
- **Token CAPI preservado**: `META_CONVERSIONS_API_TOKEN` nunca entra no
  pipeline — continua só no `.env.mariaflor` da VPS, como antes.
- **Healthcheck + rollback automático**: já existiam, mantidos sem alteração
  de lógica (deploy via SSH testa `/api/health`, `/api/ready` e a home real;
  reverte pra imagem anterior se não ficar saudável em ~100s).
- **Comentários de cabeçalho** reescritos — não descrevem mais o ambiente
  como "homologação" nem "produção continua em Vercel".
- **GitHub Variable nova**: `NEXT_PUBLIC_META_PIXEL_ID=820647316924811`
  (pública de propósito — mesmo valor já exposto no bundle do navegador).
- **Script manual** (`preparar-imagem-producao.sh`) marcado como
  fallback/emergência — o caminho normal agora é o GitHub Actions, que nunca
  lê o `app/Dockerfile` fora do Git da VPS, eliminando a dependência
  estrutural que causou o §11.
- **PR #3** (`feat/mariaflor-vps-migration` → `main`, com toda a migração e
  a correção do Pixel) resolvido/mergeado pra `main` ser de fato a versão
  definitiva de produção antes de ligar o deploy automático nela.

**Preservados sem alteração:** banco, volumes, Storage, Caddy, DeskComm
(outro docker-compose/host, nunca tocado por este pipeline).
