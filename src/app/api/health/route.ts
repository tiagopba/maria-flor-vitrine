import { NextResponse } from "next/server";

/**
 * Liveness check do container Docker na VPS (infra/mariaflor-vps/) — só
 * confirma que o processo Next.js está respondendo, de propósito nunca
 * consulta Supabase: um Postgres/Auth/Storage lento não deve derrubar o
 * healthcheck do próprio app (os containers deles têm seus próprios
 * healthchecks, no docker-compose.yml). Sem efeito na Vercel, que não usa
 * esta rota.
 */
export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json({ status: "ok" }, { headers: { "Cache-Control": "no-store" } });
}
