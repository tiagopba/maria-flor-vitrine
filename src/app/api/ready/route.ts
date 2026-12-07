import { NextResponse } from "next/server";

/**
 * Prontidão (readiness) — SEPARADA de /api/health de propósito: esta
 * aqui consulta o Supabase (Auth) de verdade, então um banco fora do ar
 * derruba SÓ esta checagem, nunca o liveness. Isso é intencional: se o
 * Postgres cair, reiniciar o container do Next.js não resolve nada (o
 * processo em si está saudável) — só pioraria, derrubando conexões em
 * andamento sem motivo. Quem decide o que fazer com "not ready" é quem
 * chama esta rota (ex.: o pipeline de deploy, antes de considerar um
 * release saudável), nunca o healthcheck do Docker.
 *
 * Mesma lógica de SUPABASE_INTERNAL_URL de src/lib/supabase/env.ts (fala
 * pela rede Docker interna no self-host; cai pra NEXT_PUBLIC_SUPABASE_URL
 * fora dele, ex. Vercel).
 */
export const dynamic = "force-dynamic";

const TIMEOUT_MS = 3000;

async function checkAuth(baseUrl: string): Promise<boolean> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${baseUrl}/auth/v1/health`, { signal: controller.signal, cache: "no-store" });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timeout);
  }
}

export async function GET() {
  const baseUrl = process.env.SUPABASE_INTERNAL_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (!baseUrl) {
    return NextResponse.json(
      { status: "not_ready", reason: "NEXT_PUBLIC_SUPABASE_URL não configurada" },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    );
  }

  const authOk = await checkAuth(baseUrl);
  if (!authOk) {
    return NextResponse.json(
      { status: "not_ready", reason: "Supabase Auth inalcançável" },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    );
  }

  return NextResponse.json({ status: "ready" }, { headers: { "Cache-Control": "no-store" } });
}
