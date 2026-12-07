-- Reverte infra/mariaflor-vps/congelar-escrita-cloud.sql — só usar se o
-- corte for abortado/revertido. Depois do corte confirmado estável, a
-- Cloud deve continuar congelada (ver docs/plano-corte-definitivo.md
-- §6.2) até a decisão, separada, de desativar a Vercel/Cloud de verdade.
--
-- Rodar: npx supabase db query --remote --yes -f infra/mariaflor-vps/descongelar-escrita-cloud.sql
--
-- Restaura exatamente os privilégios confirmados antes do congelamento
-- (pg_class.relacl, checado nesta sessão): anon/authenticated/
-- service_role tinham INSERT/UPDATE/DELETE/TRUNCATE em todas as tabelas
-- de public, e anon/authenticated/service_role tinham INSERT/UPDATE/
-- DELETE em storage.objects/storage.buckets.

GRANT INSERT, UPDATE, DELETE, TRUNCATE ON ALL TABLES IN SCHEMA public TO anon, authenticated, service_role;
GRANT INSERT, UPDATE, DELETE ON storage.objects, storage.buckets TO anon, authenticated, service_role;
