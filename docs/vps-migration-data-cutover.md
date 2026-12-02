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
