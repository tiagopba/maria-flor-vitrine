-- Bloqueia escrita na Cloud (Supabase) de verdade, pro corte definitivo.
-- Rodar: npx supabase db query --remote --yes -f infra/mariaflor-vps/congelar-escrita-cloud.sql
--
-- Por que isso e nao só pausar a Vercel: pausar o projeto Vercel só
-- impede que o APP Next.js receba requisições — qualquer chamada direta
-- à API REST/Storage/Auth da Cloud (curl, Postman, outro cliente com a
-- anon/service_role key) continuaria escrevendo. As três roles abaixo são
-- as únicas com LOGIN na Cloud que importam pra escrita (confirmado via
-- pg_roles/pg_stat_activity nesta sessão, 2026-12-07):
--   - authenticator: é a role de conexão do PostgREST — toda chamada REST
--     (anon, authenticated OU service_role, mesmo direta) passa por ela
--     via SET ROLE. Travar essa trava as três de uma vez.
--   - supabase_storage_admin: conexão da Storage API (upload/delete de
--     arquivo).
--   - supabase_auth_admin: conexão do GoTrue (signup/login/refresh).
--
-- SET default_transaction_read_only = on é a nível de ROLE, não de
-- tabela/permissão — qualquer INSERT/UPDATE/DELETE em qualquer sessão
-- aberta com essas roles passa a dar erro "cannot execute ... in a
-- read-only transaction", sem precisar descobrir/revogar GRANT por
-- tabela (e sem risco de esquecer uma). SELECT continua funcionando —
-- a sincronização final (que só LÊ da Cloud) não é afetada.
--
-- pg_terminate_backend força as conexões JÁ ABERTAS (pool do PostgREST/
-- GoTrue/Storage, que ficam de pé por um tempo) a reconectar AGORA — sem
-- isso, o ALTER ROLE só valeria pra conexões novas, e o pool existente
-- continuaria aceitando escrita até reciclar sozinho. Reconectar é
-- automático e instantâneo pros clientes (pgbouncer/Supabase cuidam
-- disso) — não derruba a Cloud, só bloqueia escrita nela a partir de
-- agora.
--
-- Reversível a qualquer momento com
-- infra/mariaflor-vps/descongelar-escrita-cloud.sql (mesma mecânica, ao
-- contrário) — nunca altera dado nenhum, só esse parâmetro de sessão.

ALTER ROLE authenticator SET default_transaction_read_only = on;
ALTER ROLE supabase_storage_admin SET default_transaction_read_only = on;
ALTER ROLE supabase_auth_admin SET default_transaction_read_only = on;

SELECT pg_terminate_backend(pid)
FROM pg_stat_activity
WHERE usename IN ('authenticator', 'supabase_storage_admin', 'supabase_auth_admin')
  AND pid <> pg_backend_pid();
