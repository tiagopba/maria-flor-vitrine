-- Bloqueia escrita na Cloud (Supabase) de verdade, pro corte definitivo.
-- Rodar: npx supabase db query --remote --yes -f infra/mariaflor-vps/congelar-escrita-cloud.sql
--
-- SUBSTITUI a tentativa anterior deste arquivo (ALTER ROLE ...
-- default_transaction_read_only). Testado ao vivo nesta sessão
-- (2026-12-07) DEPOIS do usuário ter rodado o ALTER ROLE + terminado as
-- conexões: uma escrita de teste via REST (service_role) ainda passou.
-- O GUC de sessão não é reaplicado de forma confiável pelas conexões da
-- Cloud (pooler) mesmo após reconectar — não deu pra confirmar a causa
-- exata, mas o teste real é o que importa, e ele reprovou. REVOKE de
-- GRANT de tabela, por outro lado, é checado pelo Postgres a cada
-- execução de query, não depende de GUC de sessão — mais confiável.
--
-- Por que isso e não só pausar a Vercel: pausar o projeto Vercel só
-- impede que o APP Next.js receba requisições — uma chamada direta à
-- API REST/Storage da Cloud (curl, Postman, outro cliente com a anon/
-- service_role key) continuaria escrevendo.
--
-- auth.users/auth.identities: confirmado via pg_class.relacl nesta
-- sessão que anon/authenticated/service_role NÃO têm grant nenhum
-- nessas tabelas (só supabase_auth_admin/dashboard_user/postgres) — ou
-- seja, já é impossível escrever lá via REST direto, com qualquer key;
-- só o próprio GoTrue escreve, via signup/login real. Nada a revogar
-- aqui — residual aceito (novo signup/login durante a janela, sem risco
-- de dado de negócio).
--
-- SELECT continua liberado em tudo — a sincronização final só lê da
-- Cloud, nunca é afetada.
--
-- Funções SECURITY DEFINER: achado real nesta sessão (apontado pelo
-- usuário) — essas rodam com o privilégio do OWNER (postgres), não do
-- chamador, então o REVOKE de tabela acima NÃO as bloqueia. Confirmado
-- via pg_proc.prosecdef + grep no código (src/**/*.ts, chamadas
-- .rpc(...)) quais são SECURITY DEFINER e escrevem dado de negócio —
-- revogadas abaixo. is_admin/is_catalog_editor_or_admin (também
-- SECURITY DEFINER, só leitura, usadas dentro de policy de RLS) e
-- try_claim_otp_send/try_claim_email_otp_send/
-- try_claim_otp_verify_attempt (escrevem só em otp_rate_limits, estado
-- efêmero já fora do escopo da sincronização) ficam de fora de propósito
-- — revogá-las quebraria leitura via RLS e login/OTP pra todo mundo,
-- inclusive pra quem só for acompanhar a loja durante a janela.

REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON ALL TABLES IN SCHEMA public FROM anon, authenticated, service_role;
REVOKE INSERT, UPDATE, DELETE ON storage.objects, storage.buckets FROM anon, authenticated, service_role;
REVOKE EXECUTE ON FUNCTION
  public.apply_legacy_freight_override(p_intake uuid, p_actor uuid),
  public.approve_fulfillment_intake(p_intake uuid, p_attempt integer, p_record jsonb),
  public.confirm_google_review_sent(p_record_id uuid, p_message text),
  public.edit_fulfillment_intake(p_intake uuid, p_patch jsonb, p_reason_code text, p_reason_note text),
  public.save_product_size_fit_compatibilities(payload jsonb),
  public.save_product_with_variants(payload jsonb),
  public.set_customer_review_outcome(p_customer_id uuid, p_outcome text, p_sale_id uuid)
FROM anon, authenticated, service_role;
