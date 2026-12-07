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
  public.apply_legacy_freight_override(p_intake uuid, p_actor uuid),
  public.approve_fulfillment_intake(p_intake uuid, p_attempt integer, p_record jsonb),
  public.confirm_google_review_sent(p_record_id uuid, p_message text),
  public.edit_fulfillment_intake(p_intake uuid, p_patch jsonb, p_reason_code text, p_reason_note text),
  public.save_product_size_fit_compatibilities(payload jsonb),
  public.save_product_with_variants(payload jsonb),
  public.set_customer_review_outcome(p_customer_id uuid, p_outcome text, p_sale_id uuid)
TO authenticated, service_role;
