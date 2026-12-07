/**
 * IMPORTANTE: cada variável precisa ser lida como `process.env.NOME_LITERAL`
 * (nunca `process.env[variavel]`). O Next.js só consegue substituir
 * variáveis `NEXT_PUBLIC_*` pelo valor real dentro do bundle do navegador
 * quando a referência é estática/literal — acesso dinâmico por string
 * sempre resulta em `undefined` no client, mesmo com a env var configurada.
 */
function requireEnv(value: string | undefined, name: string): string {
  if (!value) {
    throw new Error(
      `Variável de ambiente ${name} não configurada. Copie .env.example para .env.local e preencha as chaves do Supabase.`
    );
  }
  return value;
}

export const supabaseUrl = () =>
  requireEnv(process.env.NEXT_PUBLIC_SUPABASE_URL, "NEXT_PUBLIC_SUPABASE_URL");

/**
 * URL do Supabase pro lado do SERVIDOR — nunca usar em código de cliente
 * (browser): `SUPABASE_INTERNAL_URL` não é `NEXT_PUBLIC_*`, então nunca é
 * inlinada no bundle, e não existe nenhum lugar fora do servidor onde
 * faria sentido usá-la mesmo que existisse.
 *
 * Opcional, de propósito: só setada no self-host da VPS (ver
 * infra/mariaflor-vps/docker-compose.yml), onde o servidor Next.js e o
 * gateway do Supabase são containers no mesmo host — falar direto pela
 * rede Docker interna evita um round-trip inteiro saindo e voltando pela
 * internet pública (DNS, Caddy, TLS) só pra chegar num container vizinho,
 * e CONTINUA funcionando mesmo se o domínio público ainda não estiver no
 * ar (DNS/certificado pendente). Sem essa env var (Vercel, ou qualquer
 * ambiente sem backend na mesma rede), cai de volta pra `supabaseUrl()` —
 * zero mudança de comportamento fora do self-host.
 */
export const supabaseServerUrl = () => process.env.SUPABASE_INTERNAL_URL || supabaseUrl();

export const supabaseAnonKey = () =>
  requireEnv(process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY, "NEXT_PUBLIC_SUPABASE_ANON_KEY");

export const supabaseServiceRoleKey = () =>
  requireEnv(process.env.SUPABASE_SERVICE_ROLE_KEY, "SUPABASE_SERVICE_ROLE_KEY");

/**
 * Nome fixo do cookie de sessão — sem isso, `@supabase/ssr` deriva o nome
 * do cookie a partir do host da URL recebida (`sb-<host>-auth-token`). No
 * self-host, o servidor usa `supabaseServerUrl()` (`SUPABASE_INTERNAL_URL`,
 * ex: `mariaflor-internal-gateway`) pra criar/renovar a sessão, enquanto
 * qualquer client direto do navegador (`src/lib/supabase/client.ts`) usa
 * `supabaseUrl()` (domínio público) — hosts diferentes geram nomes de
 * cookie diferentes, e o client do navegador nunca encontra a sessão que o
 * servidor gravou. Bug real encontrado na homologação da VPS (2026-12-02):
 * upload de imagem (único fluxo que fala com o Supabase direto do
 * navegador) sempre caía pra `anon` e tomava 403 de RLS, mesmo logada.
 * Mesmo nome aqui elimina a divergência; sem efeito no Vercel (lá as duas
 * URLs sempre foram iguais, então o nome derivado também já batia).
 */
export const supabaseAuthCookieName = "sb-mariaflor-auth-token";

/**
 * Checagem não-lançante, para telas que precisam se comportar bem antes do
 * projeto Supabase existir (ex: página de login não deve quebrar com um
 * erro genérico só porque .env.local ainda está vazio).
 */
export const isSupabaseConfigured = () =>
  Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY);
