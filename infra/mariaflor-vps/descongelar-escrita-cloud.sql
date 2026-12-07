-- Reverte infra/mariaflor-vps/congelar-escrita-cloud.sql — só usar se o
-- corte for abortado/revertido. Depois do corte confirmado estável, a
-- Cloud deve continuar congelada (ver docs/plano-corte-definitivo.md
-- §6.2) até a decisão, separada, de desativar a Vercel/Cloud de verdade.
--
-- Rodar: npx supabase db query --remote --yes -f infra/mariaflor-vps/descongelar-escrita-cloud.sql

ALTER ROLE authenticator RESET default_transaction_read_only;
ALTER ROLE supabase_storage_admin RESET default_transaction_read_only;
ALTER ROLE supabase_auth_admin RESET default_transaction_read_only;

SELECT pg_terminate_backend(pid)
FROM pg_stat_activity
WHERE usename IN ('authenticator', 'supabase_storage_admin', 'supabase_auth_admin')
  AND pid <> pg_backend_pid();
