# Plano de corte definitivo — Vercel+Supabase Cloud → VPS própria

> **Este documento é só planejamento.** Nenhum passo aqui foi executado.
> DNS oficial (`modamariaflor.com.br`/`www.modamariaflor.com.br`), Vercel e
> Supabase Cloud continuam intocados e em produção. Execução real só
> acontece com aprovação explícita do usuário, item por item — conforme
> instrução "Não executar a migração definitiva ainda" / "AUTORIZADO
> PROSSEGUIR" (exceto o corte em si).

## 1. Pré-requisitos bloqueantes (precisam estar ✅ antes de agendar o corte)

| # | Item | Status nesta sessão |
|---|---|---|
| 1 | Bug de upload de imagem corrigido e validado | ✅ Corrigido (commit `03f1120`), upload/delete/proteção de documento privado validados |
| 2 | Realtime ("Visitantes online agora") funcionando | 🟡 Causa raiz confirmada, script pronto (`fix-realtime-caddy.sh`) — falta o usuário executar como root |
| 3 | Backup criptografado + restore testado | ✅ `backup.sh`/`restore-test.sh` implantados, primeiro backup real gerado e restauração isolada validada nesta sessão |
| 4 | CI/CD com rollback automático | ✅ PR [#1](https://github.com/tiagopba/maria-flor-vitrine/pull/1) mergeado, pipeline ativado, 6 bugs reais corrigidos, deploy real + rollback automático validados ponta-a-ponta com build-args do Supabase self-hosted corretos (home 200, DB/Storage/DeskComm intactos) — ver `relatorio-consolidado-homologacao-2026-12-02.md` §7 |
| 5 | Pixel/CAPI/catálogo Meta validados ponta-a-ponta | 🟡 Build-args/env vars já preparados (Dockerfile.web, docker-compose.yml, `.env.mariaflor` na VPS, todos vazios/no-op) — falta só o usuário informar um Pixel ID e Test Event Code de TESTE pra eu rebuildar e validar ponta-a-ponta, sem contaminar indicadores reais |
| 6 | OTP do Master validado com inbox real | ⬜ Pendente — precisa do usuário ler o código no e-mail real |
| 7 | Sincronização incremental final (Cloud → VPS) | ⬜ Ainda não executada — ver §2 |
| 8 | Teste de carga realista + ajuste de limites de CPU/memória | ⬜ Pendente — sob burst de 25 requisições concorrentes, tempo de resposta chegou a ~2,8s; recomendação de revisar `deploy.resources.limits` no `docker-compose.yml` ainda não aplicada |

**Nenhum destes bloqueia trabalho local/preparatório** — só bloqueiam a
execução do corte em si (item 8 do pedido original: "não executar a
migração definitiva ainda").

## 2. Sincronização incremental final (Cloud → VPS)

A carga inicial (`docs/vps-migration-data-cutover.md`) tem pontos de corte
registrados por tabela. Antes do corte real, repetir com paginação por
`created_at`/`updated_at` (não por PK aleatória — lição já documentada):

1. Recapturar em `analytics_events` e `shared_selections` (as únicas
   tabelas "vivas" identificadas) tudo criado na Cloud após o corte
   registrado (`2026-12-02 16:05 UTC` para `analytics_events`).
2. Verificar exclusões: comparar o conjunto de IDs vivos na Cloud contra o
   destino, tabela por tabela, e remover da VPS o que foi excluído na
   Cloud desde o corte.
3. Repetir a transferência de Storage (download Cloud → upload VPS,
   mesmo mecanismo idempotente via `PUT /object/{bucket}/{name}`) para
   objetos novos/alterados desde o corte.
4. Re-rodar `scratchpad/verify-table.js` em todas as ~35 tabelas até
   bater 100% (contagem + hash).
5. **Histórico de analytics preservado por construção**: a carga inicial já
   trouxe todo o histórico de `analytics_events`/`shared_selections` da
   Cloud; este passo só recaptura o que foi criado *depois* do corte
   registrado — não há gap nem reprocessamento do que já existe. Nenhuma
   ação extra além da sincronização incremental acima.
6. Se o intervalo entre a sincronização final e a troca de DNS for curto
   (minutos), considerar pausar escritas na Cloud (ex: página de
   manutenção temporária) só durante essa janela, pra garantir consistência
   total — decisão do usuário, não assumida aqui.

## 3. Configuração de produção (preparar, não aplicar)

### 3.1 Caddy — site de produção (requer root, ainda não criado)

Hoje só existe `Caddyfile.mariaflor.snippet` para o **homolog**
(`homolog-mariaflor.modamariaflor.com.br`, com allowlist de IP). Para
produção, propor um novo arquivo (mesmo mecanismo de
`/root/DeskcommCRM/caddy-sites/`, nunca tocando no `DeskcommCRM` nem em
outro site):

- Domínio: `www.modamariaflor.com.br` (+ redirect de `modamariaflor.com.br`
  — replicando o que já existe hoje na Vercel).
- **Sem** o bloco de allowlist de IP (`@bloqueado not remote_ip ...`) do
  homolog — produção precisa ser pública.
- Incluir desde o início o `header_up Host realtime-dev` no bloco do
  Realtime (a correção do `fix-realtime-caddy.sh`), em vez de aplicar
  depois.
- HTTPS automático via Caddy (Let's Encrypt) — mesmo mecanismo já usado
  pelo DeskComm nesta VPS, nenhuma configuração manual de certificado.
- Exceção de Storage público (`/storage/v1/object/public/*`) mantida, pelo
  mesmo motivo do homolog (otimização de imagem do Next.js).

### 3.1.1 Remoção das restrições de homologação (= "remoção do noindex")

Não existe um toggle de `noindex` separado no app — `src/app/robots.ts` já
é agnóstico de domínio (só bloqueia `/admin`, `/selecao/`, `/favoritos`,
igual em qualquer ambiente) e não há `X-Robots-Tag`/meta noindex
condicional em nenhuma rota, nem no Caddyfile do homolog (confirmado por
grep nesta sessão). O único mecanismo que hoje impede indexação/acesso
público ao homolog é o **allowlist de IP no Caddy**
(`@bloqueado not remote_ip ...`) — motores de busca nem conseguem alcançar
o homolog pra indexar. Por isso "remover o noindex em produção" = o mesmo
passo já previsto no §3.1 acima (não incluir o bloco de allowlist no
Caddyfile de produção). Nenhuma mudança de código é necessária.

### 3.2 DNS (ação do usuário — nunca eu)

`www.modamariaflor.com.br`/`modamariaflor.com.br` hoje apontam pra Vercel
(domínios verificados no projeto `maria-flor-vitrine`). Corte real =
trocar o registro A/CNAME pra `187.53.121.88` (IP da VPS). **Regra
inquebrável desta sessão: eu nunca altero DNS oficial** — só documento o
passo pro usuário executar na hora aprovada.

Recomendação: baixar o TTL do registro (ex: pra 300s) **dias antes** do
corte, pra reduzir o tempo de propagação caso precise reverter.

### 3.3 Variáveis de ambiente de produção

- `NEXT_PUBLIC_SITE_URL` e `NEXT_PUBLIC_SUPABASE_URL` →
  `https://www.modamariaflor.com.br` / domínio real da API (hoje
  apontam pro domínio de homolog nesse ambiente).
- `NEXT_PUBLIC_META_PIXEL_ID` real (hoje ausente na imagem do homolog, de
  propósito) — só entra na imagem de produção, depois do item 5 da tabela
  acima estar validado com Test Event Code.
- Reconfirmar `robots.txt`/`sitemap.xml` com `NEXT_PUBLIC_SITE_URL` real
  (hoje aponta `localhost:3000` no homolog, sem impacto por não ser
  indexado).

### 3.4 Sessões e autenticação (efeito colateral esperado, não é bug)

O corte troca o provedor de Auth (Supabase Cloud → self-hosted GoTrue na
VPS), que usa um **JWT secret diferente**. Nenhum JWT emitido pela Cloud
antes do corte vai validar contra o GoTrue da VPS depois do corte — ou
seja, **toda cliente/Admin logada no momento exato da troca de DNS será
deslogada** na primeira requisição que bater na VPS, e vai precisar
entrar de novo (login normal — nenhum dado de conta se perde, é só a
sessão ativa no navegador). Isso é esperado, não uma falha a corrigir.

Mitigação (nenhuma ação de código necessária, só operacional):
- Fazer o corte em horário de menor tráfego (já é convenção comum nesse
  tipo de migração).
- Avisar no próprio site (ex.: banner temporário) ou por canal direto que,
  por manutenção, pode ser necessário entrar novamente.
- Observar ativamente por erros de autenticação nas primeiras horas
  (`/api/health`, logs do `mariaflor-auth`) — se o volume de "sessão
  expirada" for muito acima do normal, é esse efeito esperado, não uma
  regressão.

### 3.5 Monitoramento

Já existe: healthcheck Docker (`/api/health`) + readiness (`/api/ready`)
em todos os serviços, usados pelo pipeline de CI/CD (§ do CI/CD). Para
produção, falta (não crítico pro corte, mas recomendado logo depois):
alerta externo (ex: um ping HTTP simples de fora da VPS pra
`/api/health`, com notificação se cair) — não configurado nesta sessão por
envolver decidir um canal de alerta (e-mail/SMS/webhook) com o usuário.

## 4. Rollback sem perda de dados

O corte é **DNS**, não dados — enquanto o TTL antigo não expirar em todo
lugar, tráfego pode continuar chegando nos dois lados por um tempo. Plano:

1. **Antes de trocar o DNS**: Vercel/Supabase Cloud continuam no ar,
   recebendo tráfego normalmente — nenhuma mudança até o DNS virar.
2. **Depois de trocar o DNS**: manter o projeto Vercel **ativo e não
   pausado** (nunca cancelar, por instrução explícita) por um período de
   observação (sugestão: 7 dias) — rollback = trocar o DNS de volta pra
   Vercel, efeito em minutos (mesmo TTL baixo do §3.2).
3. **Dados criados na VPS depois do corte** (vendas/clientes/imagens
   reais, pós virada): se precisar reverter o DNS, esses dados **não
   existem na Cloud** — ficariam temporariamente só na VPS. Mitigação
   com automação pronta (preparada em 2026-12-07, ainda não executada):
   [`scripts/rollback-sync-vps-to-cloud.mts`](../scripts/rollback-sync-vps-to-cloud.mts)
   — exporta da VPS tudo criado/alterado desde o instante exato do corte
   (`--since`) e grava na Cloud via upsert (tabelas de negócio +
   Storage), sempre em **dry-run por padrão** (só relatório; exige
   `--apply --confirm <rótulo>` pra gravar de verdade) e **nunca apaga
   nada na Cloud automaticamente** — exclusões feitas na VPS depois do
   corte continuam exigindo revisão manual. Credenciais (service role da
   VPS e da Cloud) vão só num `.env.rollback` local, fora do git, criado
   na hora — nunca preenchido de antemão. Só deve ser rodado se um
   rollback real for de fato acionado pelo usuário, depois do corte.
4. Backup criptografado (§ Seção 5 do relatório, `backup.sh`) continua
   rodando diariamente na VPS durante e depois da janela de observação.

## 5. Sequência de execução (quando aprovado — não antes)

1. Resolver os pré-requisitos pendentes da tabela do §1 (itens 2, 4, 5, 6, 8).
2. Rodar a sincronização incremental final (§2) com a Cloud ainda recebendo
   tráfego normal.
3. Criar e validar o Caddyfile de produção (§3.1) — com o domínio de
   homolog primeiro, depois trocado pro domínio oficial só no passo 5.
4. Rebuild da imagem `mariaflor-web` com as env vars de produção (§3.3).
5. Baixar o TTL do DNS oficial (dias antes).
6. **Aprovação explícita final do usuário** para o corte.
7. Trocar o DNS oficial pra `187.53.121.88`.
8. Observação ativa (healthcheck, logs, Pixel/CAPI real) por pelo menos
   algumas horas.
9. Período de observação estendido (§4, item 2) antes de considerar
   qualquer desativação da Vercel/Cloud (nunca cancelar sem autorização
   nova e separada, mesmo depois do corte confirmado estável).

## 6. Checklist definitivo de corte (execução — só com aprovação final)

Consolida §§1–5 num checklist único de execução, na ordem em que cada
item deve ser marcado. Nenhum item aqui foi executado — é a lista a
seguir literalmente no dia aprovado do corte.

### 6.1 Sincronização completa (antes do corte)

- [ ] Rodar a sincronização incremental final Cloud → VPS (§2, passos 1–4)
      com a Cloud ainda recebendo tráfego normal.
- [ ] Confirmar 100% de paridade (contagem + hash) nas ~35 tabelas via
      `scratchpad/verify-table.js` (mesmo script já usado na carga inicial).
- [ ] Confirmar paridade de Storage (os 4 buckets: `products`,
      `fulfillment-documents`, `institutional`, `categories`).
- [ ] Confirmar que `.env.rollback` (credenciais VPS/Cloud pro script de
      rollback, §4 item 3) está pronto pra ser criado na hora, se precisar
      — nunca preenchido de antemão.

### 6.2 Controle de escritas concorrentes (janela do corte)

O risco real não é a sincronização em si — é alguém escrever (nova venda,
cadastro, upload) na Cloud **depois** do instante da sincronização final
e **antes** do DNS propagar totalmente para a VPS, criando um dado que a
VPS nunca recebe por carga incremental. Mitigação, na ordem:

- [ ] Imediatamente antes de rodar a sincronização final do §2, colocar a
      Vercel em **modo manutenção** (página estática substituindo a app —
      mecanismo reversível, sem alterar DNS nem desativar o projeto: ex.
      `maintenanceMode` do próprio Vercel ou uma rota catch-all temporária)
      — bloqueia **novas escritas** na Cloud a partir deste instante exato
      (= o `--since` a registrar para o script de rollback, §4 item 3).
- [ ] Só então rodar a sincronização final (§2) — com a Cloud já somente
      leitura, não há mais escrita concorrente possível nesse lado.
- [ ] Trocar o DNS (§3.2) com a Vercel ainda em modo manutenção.
- [ ] Depois que o healthcheck/readiness da VPS confirmar tráfego real
      chegando (§6.4), **manter a Vercel em modo manutenção** (não
      reativar a app) durante toda a janela de observação (§4 item 2) —
      isso garante que nenhuma escrita nova aconteça na Cloud por engano
      enquanto a VPS é a fonte de verdade. Reativar a app na Vercel só
      seria necessário num rollback real.
- [ ] Se o rollback for acionado durante a janela de observação: reverter
      o DNS (minutos, TTL baixo) e **só depois** tirar a Vercel do modo
      manutenção — nessa ordem, pra nunca ter os dois lados aceitando
      escrita ao mesmo tempo.

### 6.3 DNS e HTTPS

- [ ] TTL do registro A/CNAME já reduzido (ex. 300s) dias antes (§3.2).
- [ ] Caddyfile de produção criado e validado (`caddy validate`) com o
      domínio oficial, sem allowlist de IP, com `header_up Host
      realtime-dev` já incluído (§3.1).
- [ ] Confirmar HTTPS automático (Let's Encrypt via Caddy) emitido e
      válido para `www.modamariaflor.com.br` **antes** de apontar o DNS
      de verdade (testável apontando o Caddy pro domínio com o DNS ainda
      na Vercel, via `curl --resolve` local, sem afetar usuários reais).
- [ ] Trocar o registro A/CNAME oficial pra `187.53.121.88` (ação do
      usuário — nunca eu, regra inquebrável desta migração).
- [ ] Confirmar propagação (`dig`/`nslookup` de fora da VPS) e certificado
      servido corretamente no domínio real.

### 6.4 Monitoramento (durante e depois do corte)

- [ ] Observação ativa de `/api/health` e `/api/ready` nos primeiros
      minutos após a troca de DNS.
- [ ] Observação dos logs de `mariaflor-auth` por volume anormal de erro
      de sessão expirada (efeito esperado da troca de JWT secret, §3.4 —
      não é regressão).
- [ ] Confirmar Pixel/CAPI reportando eventos reais (depois do item 5 do
      §1 estar validado com Test Event Code).
- [ ] Confirmar backup diário (`backup.sh`) continua rodando normalmente
      na VPS como único ponto de produção.
- [ ] Alerta externo de healthcheck (§3.5) — recomendado, não bloqueante;
      decidir canal (e-mail/SMS/webhook) com o usuário antes do corte, se
      for configurado.

### 6.5 Confirmação de prontidão

Este documento (§1–6) cobre sincronização, controle de escrita
concorrente, DNS, HTTPS e monitoramento. Os itens que ainda bloqueiam o
corte em si (não o preparo) são exatamente os da tabela do §1 marcados
🟡/⬜ — nenhuma ação adicional de preparo é necessária além de resolvê-los
e, no dia aprovado, seguir os checklists 6.1–6.4 em ordem.

---

Documentação relacionada: [`docs/vps-migration-data-cutover.md`](vps-migration-data-cutover.md) ·
[`docs/relatorio-consolidado-homologacao-2026-12-02.md`](relatorio-consolidado-homologacao-2026-12-02.md).
