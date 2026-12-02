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
