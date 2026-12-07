import "server-only";
import * as http from "node:http";
import * as https from "node:https";
import { createAdminClient } from "@/lib/supabase/admin";
import { generateSelectionToken } from "@/lib/selections/token";
import { supabaseServerUrl, supabaseServiceRoleKey } from "@/lib/supabase/env";

/**
 * POST via `node:http`/`node:https` cru, nunca `fetch` — ver comentário
 * grande abaixo em `createSharedSelection` sobre o porquê.
 */
function postJson(url: string, serviceRoleKey: string, payload: unknown): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    const lib = target.protocol === "https:" ? https : http;
    const body = JSON.stringify(payload);
    const req = lib.request(
      target,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(body),
          apikey: serviceRoleKey,
          Authorization: `Bearer ${serviceRoleKey}`,
          Prefer: "return=minimal",
        },
        timeout: 8000,
      },
      (res) => {
        let data = "";
        res.on("data", (chunk) => (data += chunk));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: data }));
      }
    );
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", reject);
    req.write(body);
    req.end();
  });
}

export interface SharedSelectionItem {
  product_id: string;
  selected_size: string | null;
}

const EXPIRES_IN_DAYS = 30;

/**
 * Cria uma seleção compartilhável (só product_id + tamanho — nunca nome,
 * preço ou foto: isso é sempre resolvido ao vivo por getProductsByIdsPublic
 * quando a página /selecao/[token] carrega). Retorna null se a gravação
 * falhar — ex: enquanto a migration da tabela não for aprovada e aplicada
 * — sem lançar, porque quem chama (o envio da seleção pro WhatsApp) nunca
 * pode ficar bloqueado por causa disso; a mensagem simplesmente sai sem o
 * link de fotos até a tabela existir.
 *
 * Usa `fetch` direto (não o client @supabase/supabase-js) deliberadamente:
 * no self-host da VPS, essa chamada especificamente vinha falhando sempre
 * (token sempre null) sem nenhum erro aparecer nos logs do container nem
 * no Postgres — nunca chegava a sair do processo Next.js. As outras
 * chamadas supabase-js na mesma Server Action (produtos, vendedora)
 * funcionavam normalmente. Trocar só esta por fetch cru elimina qualquer
 * interação específica do client/patch de fetch do Next com esta chamada,
 * e garante (via timeout + log explícito do status/corpo da resposta) que
 * uma falha real sempre fica visível nos logs.
 */
export async function createSharedSelection(
  items: SharedSelectionItem[],
  sessionId: string | null
): Promise<string | null> {
  if (items.length === 0) return null;

  const token = generateSelectionToken();
  const expiresAt = new Date(Date.now() + EXPIRES_IN_DAYS * 24 * 60 * 60 * 1000).toISOString();

  try {
    const serviceRoleKey = supabaseServiceRoleKey();
    const response = await fetch(`${supabaseServerUrl()}/rest/v1/shared_selections`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        apikey: serviceRoleKey,
        Authorization: `Bearer ${serviceRoleKey}`,
        Prefer: "return=minimal",
      },
      body: JSON.stringify({ token, items, session_id: sessionId, expires_at: expiresAt }),
      cache: "no-store",
      signal: AbortSignal.timeout(8000),
    });

    if (!response.ok) {
      const body = await response.text().catch(() => "");
      console.error(
        `[createSharedSelection] falha ao criar seleção compartilhável (HTTP ${response.status}):`,
        body
      );
      return null;
    }

    return token;
  } catch (error) {
    console.error(
      "[createSharedSelection] falha ao criar seleção compartilhável:",
      error instanceof Error ? error.message : String(error)
    );
    return null;
  }
}

export interface SharedSelectionRow {
  token: string;
  items: SharedSelectionItem[];
  expires_at: string;
}

/**
 * null cobre "token não existe" e "expirou" com o mesmo tratamento — quem
 * chama mostra o mesmo estado elegante de "não disponível" nos dois casos.
 */
export async function getSharedSelection(token: string): Promise<SharedSelectionRow | null> {
  const supabase = createAdminClient();

  const { data, error } = await supabase
    .from("shared_selections")
    .select("token, items, expires_at")
    .eq("token", token)
    .maybeSingle();

  if (error || !data) return null;
  if (new Date(data.expires_at).getTime() < Date.now()) return null;

  return data;
}
