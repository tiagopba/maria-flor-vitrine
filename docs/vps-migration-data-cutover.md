# Migração de dados Cloud → VPS — registro da carga inicial (homologação)

## Contexto

Carga inicial de dados da Supabase Cloud (produção) para o Postgres
self-hosted na VPS, executada em 2026-12-02 na branch
`feat/mariaflor-vps-migration`. A Cloud permaneceu em produção, recebendo
escritas reais, durante toda a execução — por isso há um "ponto de corte"
por tabela, e qualquer registro criado/alterado/excluído na Cloud **depois**
do horário abaixo precisa ser capturado numa sincronização incremental final,
antes do corte definitivo de produção (ainda não realizado nesta sessão).

Método: não havia senha do banco Postgres da Cloud disponível nesta sessão
(pooler-url em cache sem senha; Docker Desktop local indisponível). Seguindo
autorização do usuário, a carga foi feita via `supabase db query --remote
--read-only` (JSON, sem senha) em lotes de até 10.000 linhas por tabela,
paginação por cursor (PK), import no destino via
`jsonb_populate_record` + `COPY ... FROM STDIN` (nunca INSERT individual).
pg_dump nativo não foi necessário.

## Tabelas migradas (contagem + hash MD5 idênticos Cloud × VPS, verificado)

Todas as ~35 tabelas de `public`, mais `auth.users`, `auth.identities` e
`storage.buckets`/`storage.objects`, bateram 100% (contagem e hash
`md5(string_agg(row(t.*)::text, '|' order by pk))` idênticos) no momento da
verificação — script `scratchpad/verify-table.js`. Exceções conhecidas (ver
abaixo): `analytics_events` e `shared_selections`, que continuaram recebendo
escrita ao vivo durante a verificação.

## Pontos de corte por tabela "viva" (growth durante a migração)

- **analytics_events**: snapshot inicial com 214.650 linhas (cursor final
  `ffffbef2-7eb4-4f07-aeb9-8bdcb594af8b`); 22 linhas criadas na Cloud durante
  a janela da carga (14:37–14:41 UTC) tinham UUID "atrás" do cursor já
  avançado e por isso não entraram no primeiro passe — foram identificadas
  por diff completo de IDs e inseridas manualmente nesta sessão. Corte final
  real verificado: **2026-12-02 16:05 UTC**, destino com 214.648 linhas,
  Cloud com 214.650 (2 linhas a mais, escritas na janela da própria
  verificação). **Lição para a sincronização incremental definitiva:**
  paginação por cursor em coluna UUID aleatória não é segura para capturar
  um snapshot 100% consistente de tabela com escrita concorrente — preferir
  paginar por `created_at` (monotônico) ou fazer a captura final com a
  aplicação em modo de leitura/gravação pausada.
- **shared_selections**: mesma situação, 2 linhas criadas na Cloud durante a
  janela da carga (14:33 UTC) ainda não replicadas (baixo risco/impacto —
  carrinhos compartilhados temporários).

## Storage (arquivos binários)

2.793 objetos (metadados + arquivo físico), ~4,5 GB, em 4 buckets
(`products` 2.707, `fulfillment-documents` 85, `institutional` 1,
`categories` 0). Transferência via download da Cloud (pública para buckets
públicos, autenticada com service role para `fulfillment-documents`) e
upload via `PUT /object/{bucket}/{name}` direto no `mariaflor-storage`
(service role da própria VPS). Verificado por contagem física de arquivos
(2.793 = 2.793) e por checksum MD5 byte-a-byte em amostra de cada bucket
(idêntico). `id`/`created_at`/`last_accessed_at` originais preservados;
`updated_at` restaurado ao valor original após o upload (o `PUT` do
storage-api o atualiza para "agora" como efeito colateral esperado de
gravar o blob físico).

## Triggers com efeito colateral durante a carga em massa

- `fulfillment_records_create_followups` (AFTER INSERT em
  `fulfillment_records`) gerou automaticamente 162 linhas placeholder em
  `fulfillment_followups` (status `OPEN`, id novo) ao inserir os 54 registros
  históricos. Essas linhas placeholder foram apagadas, o trigger foi
  desabilitado temporariamente, os 162 registros históricos reais da Cloud
  foram importados, e o trigger foi reabilitado — sem perda de
  funcionalidade para novas vendas reais no app.
- `fulfillment_records_resolve_customer` (BEFORE INSERT) é no-op quando
  `customer_id` já vem preenchido (sempre o caso nos dados históricos da
  Cloud) — confirmado que não criou clientes duplicados (`customers`
  permaneceu em 49, igual à Cloud).
- Demais triggers de negócio verificados são `BEFORE UPDATE` (não disparam
  em INSERT) ou validações sem efeito de escrita.

## Divergências de schema já documentadas (não bloqueiam a carga de dados)

Ver relatório anterior nesta sessão: `save_product_with_variants` na VPS tem
lógica de slug único mais nova que a Cloud (migration nunca foi realmente
aplicada na Cloud, apesar do cabeçalho); extensão `pg_net` extra na VPS
(inofensiva, resíduo do bootstrap de roles). Todo o resto (policies,
triggers, constraints, índices, views, grants) bate 100% entre Cloud e VPS.

## Pendente para a sincronização incremental final (antes do corte de produção)

1. Recapturar, por tabela, tudo com `created_at`/`updated_at` >= o corte
   desta carga (lista de cortes acima), usando paginação por timestamp, não
   por PK aleatória.
2. Cobrir também exclusões: comparar o conjunto de IDs vivos na Cloud contra
   o destino e remover o que foi excluído na Cloud desde o corte.
3. Repetir a transferência de Storage para objetos novos/alterados desde o
   corte (mesmo mecanismo, idempotente via `PUT`).
4. Re-rodar `scratchpad/verify-table.js` em todas as tabelas até bater 100%.
5. Só então: trocar o app de Vercel+Cloud para a VPS definitivamente.

## Fase 2 — homologação (2026-12-02, após a carga inicial acima)

### 1. Erro 502 em `homolog-mariaflor.modamariaflor.com.br` — causa e correção

Causa real: os containers `mariaflor-web` e `mariaflor-internal-gateway`
simplesmente não existiam (`docker ps -a` não os listava — não eram
containers parados/travados, foram removidos em algum momento anterior do
trabalho de setup desta sessão e nunca recriados antes de começar a carga de
dados). O host da VPS tinha 15 dias de uptime sem reboot, descartando
crash/OOM do host. Corrigido com
`docker compose --env-file .env.mariaflor up -d internal-gateway web` — sem
refazer a migração e sem reiniciar a VPS, conforme exigido. `--env-file` é
obrigatório: `.env.mariaflor` não é o nome padrão que `docker compose`
carrega sozinho, e sem a flag toda variável fica em branco. Validado: HTTP
200, `/api/health` e `/api/ready` OK, imagens carregando, recursos
(CPU/RAM) normais.

### 2. Integridade de dados

- **Sequência `products_internal_code_seq` dessincronizada**: nunca havia
  sido avançada na VPS (`last_value` nulo) apesar de 794 produtos já
  existirem com `internal_code` até 796 (inseridos em lote com valor
  explícito, sem passar por `nextval()`). Bug real que teria colidido/
  reaproveitado um código já usado na próxima criação de produto pelo
  próprio app. Corrigido: `select setval('products_internal_code_seq', 796,
  true);`, igual ao estado da Cloud.
- **RLS**: `relrowsecurity`/`relforcerowsecurity` batem 100% (hash) entre
  Cloud e VPS em todas as tabelas.
- **Bucket privado `fulfillment-documents`**: confirmado protegido em duas
  camadas — allowlist de IP do Caddy e o próprio storage-api recusando
  acesso não autenticado/bucket não-público mesmo vindo do IP liberado.
- **Fluxo de autenticação (Auth/JWT) ponta a ponta**: criar conta
  descartável → login → validar token → excluir conta, pelo domínio público,
  com sucesso.
- **Storage — checksum completo (não por amostra)**: MD5 dos 2.793 objetos
  físicos recalculado do zero nos dois lados (`scratchpad/checksum-cloud.sh`
  na Cloud, `dest_checksums.tsv` já calculado na VPS) e comparado
  objeto-a-objeto. **2793/2793 batem exatamente** (0 mismatch, 0 só-Cloud, 0
  só-VPS).
- **Bug real encontrado e corrigido: login do painel admin **(`/admin`)
  ** quebrado no self-host.** `src/proxy.ts` (equivalente ao antigo
  `middleware.ts` — esta versão do Next.js renomeou para "Proxy", ver
  `node_modules/next/dist/docs/.../proxy.md`) construía seu próprio client
  Supabase com `process.env.NEXT_PUBLIC_SUPABASE_URL` direto (o domínio
  público) em vez de `supabaseServerUrl()` (que prefere
  `SUPABASE_INTERNAL_URL`, já usado corretamente em
  `src/lib/supabase/server.ts`). No self-host, o domínio público fica atrás
  do allowlist de IP do Caddy; uma chamada do próprio servidor para esse
  domínio volta com o IP da VPS (nunca o IP liberado do admin) e toma 403
  sempre. `getUser()` não lança nesse caso, só devolve `user: null`, e o
  proxy redirecionava pro login mesmo com uma sessão real e válida — por
  isso o login "funcionava" (a Server Action de fato autentica, via
  `supabaseServerUrl()`) e caía de novo no request seguinte. Corrigido em
  `src/proxy.ts` (commit `e9f9852`, branch `feat/mariaflor-vps-migration`),
  rebuild + recreate só do container `web` (sem tocar no resto da stack).
  Validado: dashboard completo carrega, com papel "Master" resolvido
  corretamente. **Bug pré-existente no código do app, não introduzido pela
  migração — a mesma lacuna seria um problema em qualquer self-host, embora
  nunca tenha se manifestado na Vercel** (lá não há allowlist de IP na
  frente do próprio domínio).
- **Gap real encontrado, ainda não corrigido: Realtime ("Visitantes online
  agora" no Dashboard) não conecta no self-host.** O handshake de WebSocket
  pra `/realtime/v1/websocket` chega no container `mariaflor-realtime`
  (confirmado via `curl` com headers de upgrade — resposta vem do próprio
  Cowboy/Phoenix do Realtime) mas recebe `404`. Causa provável: o
  `handle_path /realtime/v1/*` do Caddy tira o prefixo `/realtime/v1` e
  encaminha `/websocket` puro, mas o Realtime self-hosted espera
  `/socket/websocket`. Correção provável: ajustar o site Caddy
  (`/root/DeskcommCRM/caddy-sites/mariaflor-homolog.caddy`, fora do meu
  acesso de escrita — pertence ao `root`/DeskComm) pra reescrever o caminho
  antes do `reverse_proxy`. Não bloqueia o resto do Dashboard (o card é
  isolado e cai graciosamente em "Tempo real indisponível").
- **SEO/sitemap — achado menor**: `robots.txt` aponta o `Sitemap:` para
  `http://localhost:3000/sitemap.xml` em vez do domínio público, porque
  `NEXT_PUBLIC_SITE_URL` não tem `ARG`/`ENV` no `Dockerfile` (só
  `NEXT_PUBLIC_SUPABASE_URL`/`ANON_KEY` são passados como build arg — ver
  `app/Dockerfile`). Sem impacto real no homolog (domínio não-indexado,
  atrás do allowlist de IP), mas precisa entrar no pipeline de build antes
  do domínio oficial entrar no ar. Pelo mesmo motivo,
  `NEXT_PUBLIC_META_PIXEL_ID` também não está no build atual — o Pixel do
  Meta simplesmente não carrega nesta imagem, o que é seguro para os testes
  de homologação (nenhum evento real do Meta pode disparar), mas significa
  que o fluxo de Pixel/CAPI/dedup ainda não foi validado ponta-a-ponta no
  self-host; precisa de um rebuild controlado com Pixel ID + Test Event
  Code do Meta (nunca o Pixel de produção "ao vivo") antes do corte
  definitivo.

### 3. Testes funcionais (parcial)

Validado via Chrome real do usuário (mesmo IP liberado no allowlist):
home, carrossel de categorias, página de produto (galeria, preço, parcelas,
variantes), busca por termo, listagem de categoria, favoritar produto
("Meu Carrinho"/Minha Seleção) com persistência real em banco
(`/api/favoritos/produtos` resolve por UUID), CEP/escolha de tamanho no
carrinho, `sitemap.xml`/`robots.txt`, bloqueio de `/admin` para quem não
está logado, e o Dashboard administrativo completo (métricas, funil,
dispositivos, produtos mais vistos — todos calculados a partir do
`analytics_events` migrado). Não disparado nenhum evento real do Meta,
mensagem ou e-mail a cliente. Ainda pendentes: OTP do Master
(`/admin/login/master`, exige inbox de e-mail real), CRUD de produto
completo, upload/exclusão de imagem, clientes/leads, faturamento/envios,
Pixel/CAPI (ver acima).

## Fase 2 — continuação (2026-12-02, mesma sessão)

### Realtime — causa raiz confirmada (corrige a hipótese acima)

A hipótese de path-stripping acima **não era a causa real** — testado
diretamente contra o container `mariaflor-realtime` com e sem o caminho
`/socket/websocket`: ambos devolvem 404. A causa real é **resolução de
tenant por `Host` header**: o Realtime self-hosted roda em modo
multi-tenant (`SEED_SELF_HOST: "true"`) e sempre semeia um tenant com
`external_id` fixo `"realtime-dev"` (confirmado via
`select external_id from _realtime.tenants`). O Caddyfile do site
(`mariaflor-homolog.caddy`) encaminha pra `mariaflor-realtime:4000` sem
sobrescrever o `Host`, então o Realtime recebe `Host:
homolog-mariaflor.modamariaflor.com.br` (não bate com nenhum tenant) e
responde 404 "Tenant not found" — confirmado testando o mesmo handshake
direto no container com e sem `Host: realtime-dev` (sem = 404 JSON "Tenant
not found"; com = 101 Switching Protocols). Correção preparada em
`infra/mariaflor-vps/fix-realtime-caddy.sh` (commit `818278a`): adiciona
`header_up Host realtime-dev` dentro do `reverse_proxy` do bloco
`/realtime/v1/*`, com backup automático, validação de sintaxe antes do
reload e rollback automático se a validação falhar. Não toca em nenhum
outro site (DeskComm intocado). Requer root — script entregue, aguardando
o usuário executar.

### Testes funcionais de produto — CRUD, duplicação, slug e código automáticos

Testado com conta admin descartável (`role = 'master'`), produto real
duplicado ("VESTIDO POLIAMIDA ALGODÃO MARROM" → cópia), e criação de
produto do zero:

- **Duplicação**: categoria, preço, descrição, cor, tamanho e numeração
  copiados corretamente; código interno gerado automaticamente de forma
  sequencial (`00000796` → `00000797`); slug recalculado ao vivo a partir
  do nome digitado (`qa-teste-duplicacao-apagar`, sem colidir com o slug
  original) — confirmado tanto na tela de edição quanto na vitrine pública
  (`/produto/qa-teste-duplicacao-apagar` renderizou preço, parcelas,
  tamanho e "você também pode gostar" corretamente).
- **Criação do zero**: ao escolher uma cor, o slug já nasce com o sufixo da
  cor (`qa-teste-criacao-imagem-apagar-marrom`) — comportamento esperado
  para produtos multi-cor.
- **Exclusão permanente bloqueada corretamente**: o botão "Excluir
  permanentemente" do produto duplicado foi recusado pelo próprio app
  ("Este produto possui histórico e não pode ser excluído. Arquive-o para
  preservar os dados.") — a limpeza foi feita via "Arquivar" em vez de
  excluir, confirmando que essa proteção (histórico/analytics já
  vinculado) está funcionando no self-host.
- **Clientes/Leads**: `/admin/clientes` devolve 404 — a seção ainda não
  existe nesta build (item do menu lateral aparece desabilitado); não é um
  bug da migração, é funcionalidade ainda não implantada aqui.
- **Faturamento e Envios**: lista e tela de detalhe renderizam corretamente
  com dados reais migrados (vendas, CPF mascarado, rastreio J&T Express,
  templates de WhatsApp de aviso/pós-venda/avaliação). Nenhum botão de
  envio real (`ABRIR WHATSAPP`, `REENVIAR PELO WHATSAPP`, `CONFIRMAR QUE
  ENVIEI`) foi clicado — apenas leitura, conforme restrição de não enviar
  mensagem real a cliente durante a homologação.
- **Master OTP (`/admin/login/master`)**: a tela renderiza e oferece
  "Enviar código" (8 dígitos por e-mail), mas o fluxo completo não foi
  executado porque exigiria disparar um e-mail real e ler uma caixa de
  entrada real para o código — fora do que esta sessão pode fazer sozinha.
  Pendente de validação com o usuário.

### Bug real encontrado e CORRIGIDO — upload de imagem de produto falhava por RLS

> **Atualização (2026-12-02, mesma sessão, após restabelecer o acesso SSH):**
> a causa raiz real foi encontrada e corrigida — ver detalhe completo abaixo.
> As hipóteses descritas originalmente (função `is_catalog_editor_or_admin()`
> sem `'master'`; divergência Storage API × PostgREST no segredo JWT) foram
> **ambas descartadas** por investigação mais profunda. A causa real nunca
> teve relação com RLS, roles, JWT secret, ou configuração do `storage-api` —
> era um bug de nome de cookie no código do app, específico do self-host.

Ao tentar anexar uma foto a um produto novo (conta `master`), o upload
falhava com `Falha no upload: new row violates row-level security policy`
(erro genuíno do Postgres, não bloqueio de rede/Caddy), via
`products_bucket_admin_insert` (`20260827150000_storage_admin_write_policies.sql`).

**Causa raiz confirmada**: `@supabase/ssr` deriva o nome do cookie de sessão
a partir do host da URL do Supabase recebida, quando nenhum
`cookieOptions.name` explícito é passado. `src/lib/supabase/client.ts`
(usado só por `uploadImageDirect()`, o único fluxo que fala com o Supabase
direto do navegador) passava `supabaseUrl()` — o domínio público. Já
`src/lib/supabase/server.ts` e `src/proxy.ts` passavam `supabaseServerUrl()`
(`SUPABASE_INTERNAL_URL`, um hostname Docker interno). Essas duas URLs só
divergem no self-host (no Vercel, `SUPABASE_INTERNAL_URL` nunca existiu, e
as duas sempre bateram) — então os nomes de cookie derivados também
divergiam: o servidor gravava a sessão num cookie, e o client do navegador
procurava por outro nome e nunca encontrava nada, caindo pra `anon` em
qualquer chamada direta ao Supabase. Confirmado via log do
`mariaflor-storage` mostrando a request real como `"role":"anon"` e via
inspeção do cookie real do navegador (`document.cookie`), que só tinha
`sb-mariaflor-internal-gateway-auth-token` — um JWT válido e autenticado
(`role: authenticated`), provando que a sessão em si estava correta; só a
busca pelo nome do cookie no navegador estava quebrada. A hipótese inicial
(função sem reconhecer `master`) foi descartada porque a mesma função é
usada pela RPC `save_product_with_variants`, que funcionou normalmente pro
mesmo usuário.

**Correção**: fixar um nome de cookie explícito e idêntico
(`sb-mariaflor-auth-token`) nos três call sites de
`createBrowserClient`/`createServerClient` (`src/lib/supabase/env.ts`,
`client.ts`, `server.ts`, `src/proxy.ts`) via `cookieOptions.name` — commit
`03f1120` (`fix(auth): usa nome de cookie de sessao fixo entre client e
server`), implantado na VPS (`docker compose build web` + `up -d --no-deps
web`). **Zero mudança em RLS, policies, grants ou permissões** — só nome de
cookie no código do app, conforme instrução de não desabilitar RLS nem
liberar permissões excessivas. Sem efeito no Vercel (lá as duas URLs
sempre foram iguais). Sessões logadas antes do deploy precisam logar de
novo uma vez.

**Validado end-to-end**: upload de foto nova funciona; criação completa de
produto com imagem funciona (código interno sequencial automático, slug
automático, imagem renderizando na vitrine pública); **exclusão de imagem**
também validada. Proteção de documentos privados (`fulfillment-documents`,
bucket `public = false`) reconfirmada depois da correção: uma chamada à
Storage API com a anon key (sem sessão autenticada) contra um documento
real (`danfe.pdf`) devolve `404 NoSuchKey` — a RLS continua ocultando o
objeto de qualquer papel que não seja o dono/admin autenticado, exatamente
como antes da correção (a correção não tocou em nenhuma policy).

### Acesso SSH à VPS — não era uma queda real (engano de host/chave nesta sessão)

O que o relatório anterior descreveu como "acesso SSH parou de responder"
foi um engano desta sessão, não um problema da VPS: `177.155.229.105` —
IP usado em tentativas anteriores — é na verdade o **IP público do próprio
usuário/admin**, liberado no allowlist do Caddy (`@bloqueado not remote_ip
177.155.229.105`), **não o IP da VPS**. O IP real da VPS é `187.53.121.88`
(confirmado via `nslookup homolog-mariaflor.modamariaflor.com.br`). A
tentativa anterior pediu senha porque usou esse IP certo mas sem passar a
chave dedicada (`~/.ssh/mariaflor_vps`) explicitamente — `ssh` não tenta
chaves com nome não padrão automaticamente. Com IP e chave corretos
(`ssh -i ~/.ssh/mariaflor_vps mariaflor-deploy@187.53.121.88`), a conexão
funcionou de primeira — o servidor (`srv2170581`) estava de pé o tempo
todo, sem nenhuma interrupção real. Nenhuma reinicialização de VPS foi
necessária ou realizada.

Com o acesso restabelecido nesta mesma sessão: a causa exata do bug de
upload foi confirmada e corrigida (acima), a conta de teste descartável
`qa-homolog-admin-test2@example.invalid` foi removida (`DELETE FROM
auth.users ... RETURNING`, cascade correto pra `profiles`, confirmado sem
linhas remanescentes), e o trabalho de backup/restore e CI/CD pôde
continuar.

### Comparação da branch da VPS com a produção Vercel (nenhuma funcionalidade perdida)

Via Vercel MCP (`list_projects` + `list_deployments`, projeto
`maria-flor-vitrine`), confirmado que o deployment de produção atual no
Vercel está no commit `efe105abffdc55231c398d76cc6bcd1c5388b909` — **o
mesmo HEAD de `origin/main`**. `git merge-base feat/mariaflor-vps-migration
origin/main` devolve exatamente esse mesmo SHA, e `git log
feat/mariaflor-vps-migration..origin/main --oneline` não lista nenhum
commit — ou seja, **zero commits de produção estão faltando** na branch da
VPS. A branch da VPS tem 14 commits adicionais por cima desse ponto,
todos específicos da migração (infra, correções de self-host como a de
cookie acima, etc.), confirmando tanto "nenhuma funcionalidade existente em
produção foi perdida" quanto "nenhuma funcionalidade inacabada de outra
branch foi incorporada" (nenhum commit de `feature/nova-venda-cliente-recorrente`
ou qualquer outra branch em andamento está presente). `/admin/clientes`
devolvendo 404 também foi confirmado presente igualmente em `origin/main`
(`git ls-tree -r origin/main --name-only` sem nenhuma rota
`admin/clientes`) — não é uma regressão da migração, é uma seção que ainda
não existe em produção.

### CI/CD finalizado como proposta (não ativado — falta decisão do usuário)

`infra/mariaflor-vps/github-workflows-proposed/deploy-mariaflor-vps.yml`
finalizado: build externo (GitHub Actions, nunca na VPS), push pra
`ghcr.io`, deploy via SSH com `docker compose pull` por tag de imagem,
gate de saúde combinando healthcheck Docker + chamada real a
`/api/ready`, e rollback automático pra imagem anterior se o gate falhar.
`docker-compose.yml` da VPS atualizado (aditivo, sem reiniciar nada) com
`image: ${WEB_IMAGE:-mariaflor-web:latest}` pra suportar os dois modos
(build local manual, que continua funcionando, ou pull por tag vindo do
CI). **Para ativar** (decisão do usuário, não feita aqui): cadastrar os 4
secrets de SSH no GitHub (`MARIAFLOR_SSH_HOST/USER/KEY/PORT`) e mover o
arquivo de `github-workflows-proposed/` pra `.github/workflows/`.

### Backup criptografado + teste de restauração isolado (concluído e validado)

Implantado `infra/mariaflor-vps/backup.sh` (dump do banco + arquivos do
bucket de Storage + `.env.mariaflor`/`docker-compose.yml`, tudo
criptografado com GPG simétrico AES-256, passphrase fora do git) e
`infra/mariaflor-vps/restore-test.sh` (restauração isolada, nunca no
`mariaflor-db` real). Rodado de ponta a ponta nesta sessão:

- Backup real gerado: `mariaflor-backup-20261202-192515.tar.gpg` (4,68 GB).
- Cron instalado no próprio usuário `mariaflor-deploy` (sem root):
  `0 3 * * * .../backup.sh` com retenção de 14 dias.
- Cópia externa (fora da VPS) feita por `scp` pra máquina do usuário —
  sem contratar nenhum serviço novo, conforme instrução.
- Teste de restauração isolado: **duas tentativas falharam e foram
  corrigidas ao vivo** antes de validar de verdade (não só "rodou sem
  erro" — os dados restaurados foram confirmados com contagem real):
  1. A imagem `supabase/postgres` faz bootstrap do próprio schema
     `auth`/`storage`/etc no boot (dono `supabase_admin`, não `postgres`
     — a role real com superusuário nessa imagem é `supabase_admin`).
     Restaurar por cima sem limpar antes colidia com `CREATE
     TABLE`/`COMMENT ON` já existentes. Corrigido limpando os schemas
     antes do restore, conectando como `supabase_admin`.
  2. O bootstrap da imagem continua rodando migrações em segundo plano
     **mesmo depois do Postgres já aceitar conexão** (`pg_isready`
     retornando OK não significa que o bootstrap terminou) — um `DROP
     SCHEMA` nosso no meio dessas migrações derrubou o container duas
     vezes. Corrigido esperando o log do container ficar 15s sem
     nenhuma linha nova antes de tocar em qualquer schema.
  - Resultado final, validado: `products` = 796, `profiles` = 2,
    `auth.users` = 38, `fulfillment_records` = 54, 2.793 arquivos no tar
    de Storage — ambiente de teste destruído ao final, sem resíduo,
    sem nenhum impacto no `mariaflor-db`/`mariaflor-storage` reais.

### Desempenho — Vercel × VPS (resumo; comparação completa feita por
sub-agente em paralelo)

VPS consistentemente mais rápida que Vercel em TTFB de página (home,
produto, categoria) — diferença de ~2 a 4x, fria e morna. Entrega de imagem
(`/_next/image`) ficou equivalente entre os dois ambientes. Sob burst de 25
requisições concorrentes contra a home do homolog, `mariaflor-web` e
`mariaflor-db` tiveram picos de CPU de 37–41% e o tempo de resposta
degradou de ~0,3–0,4s para até ~2,8s (quase 10x) na segunda rodada — sem
impacto observado no DeskComm CRM (respondeu 200 em 0,58s logo depois do
burst). Recomendação (não aplicada): revisar limites de CPU/memória do
`docker-compose` pra `mariaflor-web`/`mariaflor-db` e rodar um teste de
carga mais realista antes do corte definitivo.
