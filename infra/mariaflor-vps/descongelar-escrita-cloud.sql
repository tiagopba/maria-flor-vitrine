-- Reverte infra/mariaflor-vps/congelar-escrita-cloud.sql — só usar se o
-- corte for abortado/revertido. Depois do corte confirmado estável, a
-- Cloud deve continuar congelada (ver docs/plano-corte-definitivo.md
-- §6.2) até a decisão, separada, de desativar a Vercel/Cloud de verdade.
--
-- Rodar: npx supabase db query --remote --yes -f infra/mariaflor-vps/descongelar-escrita-cloud.sql
--
-- Restaura exatamente os privilégios confirmados antes do congelamento
-- (pg_class.relacl / has_function_privilege, checados nesta sessão), e
-- também reseta a tentativa anterior (ALTER ROLE authenticator SET
-- default_transaction_read_only, sem efeito prático mas deixada de
-- resíduo).

ALTER ROLE authenticator RESET default_transaction_read_only;

GRANT INSERT, UPDATE, DELETE, TRUNCATE ON ALL TABLES IN SCHEMA public TO anon, authenticated, service_role;
GRANT INSERT, UPDATE, DELETE ON storage.objects, storage.buckets TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION
  public.apply_legacy_freight_override,
  public.approve_fulfillment_intake,
  public.confirm_google_review_sent,
  public.edit_fulfillment_intake,
  public.save_product_size_fit_compatibilities,
  public.save_product_with_variants,
  public.set_customer_review_outcome
TO authenticated, service_role;
