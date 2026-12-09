#!/bin/sh
# Corrige sequences do schema "public" que ficaram atrás do maior valor já
# existente na coluna que elas alimentam — mesmo bug real já encontrado e
# corrigido manualmente na carga inicial (products_internal_code_seq, ver
# docs/vps-migration-data-cutover.md "Sequência dessincronizada"): uma
# carga em massa com valor explícito de PK/código (sem passar por
# nextval()) deixa a sequence "atrás", o que colidiria/reaproveitaria um
# valor já usado na próxima vez que o próprio app gerar um novo via
# nextval(). Rodar depois de scripts/final-sync-cloud-to-vps.mts (que
# também faz upsert com valor explícito).
#
# Só LÊ o maior valor de cada coluna e AVANÇA a sequence se estiver atrás
# (setval(..., true) nunca volta uma sequence pra trás, nunca diminui).
# Não altera nenhuma linha de nenhuma tabela. Idempotente: rodar de novo
# sem mudança nos dados não faz nada.
#
# Uso (como mariaflor-deploy, SEM sudo — só docker exec no Postgres):
#   sh /home/mariaflor-deploy/mariaflor/infra/mariaflor-vps/fix-sequences.sh

set -eu

docker exec mariaflor-db psql -U postgres -d postgres -v ON_ERROR_STOP=1 <<'SQL'
do $$
declare
  r record;
  seq_name text;
  max_val bigint;
  cur_val bigint;
begin
  for r in
    select c.table_schema, c.table_name, c.column_name
    from information_schema.columns c
    where c.table_schema = 'public'
      and c.column_default like 'nextval(%'
  loop
    seq_name := pg_get_serial_sequence(format('%I.%I', r.table_schema, r.table_name), r.column_name);
    if seq_name is null then
      continue;
    end if;

    execute format('select max(%I) from %I.%I', r.column_name, r.table_schema, r.table_name) into max_val;
    if max_val is null then
      continue;
    end if;

    select last_value into cur_val from pg_sequences where schemaname = 'public' and sequencename = split_part(seq_name, '.', 2);

    if cur_val is null or cur_val < max_val then
      perform setval(seq_name, max_val, true);
      raise notice 'Avancada: % (estava em %, maior valor em %.% era %)', seq_name, cur_val, r.table_name, r.column_name, max_val;
    end if;
  end loop;
end $$;
SQL

echo "OK: sequences do schema public verificadas/corrigidas (ver mensagens NOTICE acima para o que foi avançado)."
