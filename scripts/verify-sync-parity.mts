// Verificação de paridade Cloud x VPS depois da sincronização final (ver
// scripts/final-sync-cloud-to-vps.mts) — substitui de forma permanente o
// antigo scratchpad/verify-table.js (vivia numa pasta efêmera de uma
// sessão anterior e não existe mais; daqui em diante esta é a única
// cópia, versionada no repositório).
//
// Para cada tabela: compara contagem nos dois lados e, se a contagem bater
// e a tabela não for grande demais, compara também o conteúdo inteiro
// (hash) — detecta divergência de CONTEÚDO que contagem igual sozinha não
// pegaria (ex: uma linha com o mesmo id mas um campo diferente). Tabelas
// grandes (acima de --hash-limit, default 20000 linhas) só têm a contagem
// comparada, pelo custo de buscar e serializar tudo duas vezes — nessas,
// soma-se a conferência de IDs (conjunto completo, não só contagem), que já
// cobre o caso mais comum (linha faltando/sobrando) sem precisar do
// conteúdo inteiro.
//
//   node scripts/verify-sync-parity.mts [--tables a,b,c] [--hash-limit 20000]
//
// Lê só (nunca grava nada). Credenciais: mesmo .env.final-sync usado por
// final-sync-cloud-to-vps.mts (CLOUD_SUPABASE_URL, CLOUD_SERVICE_ROLE_KEY,
// VPS_SUPABASE_URL, VPS_SERVICE_ROLE_KEY).
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

const TABELAS_PADRAO = [
  "categories",
  "collection_products",
  "collections",
  "colors",
  "consent_records",
  "customer_review_events",
  "customer_review_status",
  "customers",
  "free_shipping_rules",
  "fulfillment_audit_logs",
  "fulfillment_followups",
  "fulfillment_intake_audit_logs",
  "fulfillment_intake_edit_history",
  "fulfillment_intake_legacy_overrides",
  "fulfillment_intakes",
  "fulfillment_records",
  "fulfillment_verification_attempts",
  "lead_interests",
  "leads",
  "product_groups",
  "product_images",
  "product_size_fit_compatibilities",
  "product_sizes",
  "product_slug_redirects",
  "products",
  "profiles",
  "provador_look_products",
  "provador_looks",
  "provadores",
  "sellers",
  "shared_selections",
  "site_settings",
  "size_options",
  "analytics_events",
];

const PK_POR_TABELA: Record<string, string> = {
  customer_review_status: "customer_id",
  shared_selections: "token",
  site_settings: "key",
};
const pkDa = (tabela: string) => PK_POR_TABELA[tabela] ?? "id";

function loadEnvFile(file: string): Record<string, string> {
  const envPath = path.resolve(process.cwd(), file);
  if (!fs.existsSync(envPath)) return {};
  return Object.fromEntries(
    fs
      .readFileSync(envPath, "utf8")
      .split(/\r?\n/)
      .filter((l) => l && !l.startsWith("#") && l.includes("="))
      .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1).replace(/^"|"$/g, "")]),
  );
}

function parseArgs(argv: string[]) {
  const args = { tables: undefined as string | undefined, hashLimit: 20000 };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--tables") args.tables = argv[++i];
    else if (a === "--hash-limit") args.hashLimit = Number(argv[++i]);
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));
const env = { ...loadEnvFile(".env.final-sync"), ...process.env };
const cloudUrl = env.CLOUD_SUPABASE_URL;
const cloudKey = env.CLOUD_SERVICE_ROLE_KEY;
const vpsUrl = env.VPS_SUPABASE_URL;
const vpsKey = env.VPS_SERVICE_ROLE_KEY;
if (!cloudUrl || !cloudKey || !vpsUrl || !vpsKey) {
  console.error(
    "Erro: faltam credenciais — crie .env.final-sync (fora do git) com CLOUD_SUPABASE_URL, CLOUD_SERVICE_ROLE_KEY, VPS_SUPABASE_URL, VPS_SERVICE_ROLE_KEY.",
  );
  process.exit(1);
}

const cloud: SupabaseClient = createClient(cloudUrl, cloudKey, { auth: { persistSession: false } });
const vps: SupabaseClient = createClient(vpsUrl, vpsKey, { auth: { persistSession: false } });

const tabelas = (args.tables ? args.tables.split(",").map((t) => t.trim()) : TABELAS_PADRAO).filter(Boolean);
// 1000 = limite real do PostgREST por request (confirmado ao vivo nesta
// sessao: range() com tamanho maior que isso e silenciosamente truncado
// pelo servidor para 1000 linhas, sem erro - usar um PAGE maior faria o
// loop de paginacao parar cedo demais, pensando que a tabela acabou).
const PAGE = 1000;

async function contar(client: SupabaseClient, tabela: string): Promise<number | { erro: string }> {
  const { count, error } = await client.from(tabela).select("*", { count: "exact", head: true });
  if (error) return { erro: error.message };
  return count ?? 0;
}

async function buscarTudoOrdenado(client: SupabaseClient, tabela: string, pk: string): Promise<Record<string, unknown>[] | { erro: string }> {
  const rows: Record<string, unknown>[] = [];
  let from = 0;
  for (;;) {
    const { data, error } = await client.from(tabela).select("*").order(pk, { ascending: true }).range(from, from + PAGE - 1);
    if (error) return { erro: error.message };
    rows.push(...((data as Record<string, unknown>[]) ?? []));
    if (!data || data.length < PAGE) break;
    from += PAGE;
  }
  return rows;
}

function hashDeLinhas(rows: Record<string, unknown>[]): string {
  const h = crypto.createHash("md5");
  for (const row of rows) h.update(JSON.stringify(row));
  return h.digest("hex");
}

async function buscarIds(client: SupabaseClient, tabela: string, pk: string): Promise<Set<string> | { erro: string }> {
  const ids = new Set<string>();
  let from = 0;
  for (;;) {
    // ORDER BY explícito é obrigatório — sem ele, paginação por range()
    // entre requests separados não tem ordem garantida (achado real nesta
    // sessão: produzia "divergências" fantasmas de centenas de linhas que
    // na verdade existiam nos dois lados).
    const { data, error } = await client.from(tabela).select(pk).order(pk, { ascending: true }).range(from, from + PAGE - 1);
    if (error) return { erro: error.message };
    for (const row of data ?? []) ids.add(String((row as unknown as Record<string, unknown>)[pk]));
    if (!data || data.length < PAGE) break;
    from += PAGE;
  }
  return ids;
}

async function verificarTabela(tabela: string): Promise<void> {
  const pk = pkDa(tabela);
  const [cloudCount, vpsCount] = await Promise.all([contar(cloud, tabela), contar(vps, tabela)]);
  if (typeof cloudCount !== "number") return console.log(`  ${tabela}: ERRO Cloud — ${cloudCount.erro}`);
  if (typeof vpsCount !== "number") return console.log(`  ${tabela}: ERRO VPS — ${vpsCount.erro}`);

  if (cloudCount !== vpsCount) {
    const [cloudIds, vpsIds] = await Promise.all([buscarIds(cloud, tabela, pk), buscarIds(vps, tabela, pk)]);
    if ("erro" in cloudIds || "erro" in vpsIds) {
      console.log(`  ${tabela}: CONTAGEM DIVERGE (Cloud=${cloudCount}, VPS=${vpsCount}) — erro ao comparar IDs`);
      return;
    }
    const soNaCloud = [...cloudIds].filter((id) => !vpsIds.has(id));
    const soNaVps = [...vpsIds].filter((id) => !cloudIds.has(id));
    console.log(
      `  ${tabela}: CONTAGEM DIVERGE (Cloud=${cloudCount}, VPS=${vpsCount}) — só na Cloud: ${soNaCloud.length} (${soNaCloud.slice(0, 5).join(", ")}); só na VPS: ${soNaVps.length} (${soNaVps.slice(0, 5).join(", ")})`,
    );
    return;
  }

  if (cloudCount === 0) {
    console.log(`  ${tabela}: OK (0 linhas nos dois lados)`);
    return;
  }

  if (cloudCount > args.hashLimit) {
    const [cloudIds, vpsIds] = await Promise.all([buscarIds(cloud, tabela, pk), buscarIds(vps, tabela, pk)]);
    if ("erro" in cloudIds || "erro" in vpsIds) {
      console.log(`  ${tabela}: contagem OK (${cloudCount}), mas erro ao comparar IDs — conteúdo não verificado (tabela grande, acima de --hash-limit)`);
      return;
    }
    const idsIguais = cloudIds.size === vpsIds.size && [...cloudIds].every((id) => vpsIds.has(id));
    console.log(
      idsIguais
        ? `  ${tabela}: OK (contagem ${cloudCount} + conjunto de IDs idêntico; conteúdo não verificado, tabela grande — acima de --hash-limit=${args.hashLimit})`
        : `  ${tabela}: contagem igual (${cloudCount}) mas conjunto de IDs DIFERENTE — investigar`,
    );
    return;
  }

  const [cloudRows, vpsRows] = await Promise.all([buscarTudoOrdenado(cloud, tabela, pk), buscarTudoOrdenado(vps, tabela, pk)]);
  if ("erro" in cloudRows) return void console.log(`  ${tabela}: ERRO Cloud — ${cloudRows.erro}`);
  if ("erro" in vpsRows) return void console.log(`  ${tabela}: ERRO VPS — ${vpsRows.erro}`);

  const hashCloud = hashDeLinhas(cloudRows);
  const hashVps = hashDeLinhas(vpsRows);
  console.log(
    hashCloud === hashVps
      ? `  ${tabela}: OK (contagem ${cloudCount} + hash de conteúdo idêntico)`
      : `  ${tabela}: contagem igual (${cloudCount}) mas HASH DE CONTEÚDO DIFERENTE — alguma linha tem valor diferente, investigar`,
  );
}

interface ObjetoStorage {
  name: string;
}

// Mesmo limite de 1000/request e mesma exigência de ordenação explícita
// das tabelas (ver buscarIds acima) — a API de Storage tem o mesmo
// comportamento. Confirmado ao vivo nesta sessão: list({limit:10000}) numa
// chamada só devolvia contagem incompleta e inconsistente (1500 de ~2854
// reais no bucket "products").
async function listarBucketCompleto(client: SupabaseClient, bucket: string): Promise<ObjetoStorage[] | { erro: string }> {
  const objetos: ObjetoStorage[] = [];
  let offset = 0;
  const LIMIT = 1000;
  for (;;) {
    const { data, error } = await client.storage.from(bucket).list("", { limit: LIMIT, offset, sortBy: { column: "name", order: "asc" } });
    if (error) return { erro: error.message };
    objetos.push(...(data ?? []));
    if (!data || data.length < LIMIT) break;
    offset += LIMIT;
  }
  return objetos;
}

async function verificarStorage(): Promise<void> {
  console.log("");
  console.log("Storage (contagem + nomes de objetos por bucket):");
  const buckets = ["products", "fulfillment-documents", "institutional", "categories"];
  for (const bucket of buckets) {
    const [origem, destino] = await Promise.all([listarBucketCompleto(cloud, bucket), listarBucketCompleto(vps, bucket)]);
    if ("erro" in origem || "erro" in destino) {
      console.log(`  ${bucket}: ERRO — ${"erro" in origem ? origem.erro : (destino as { erro: string }).erro}`);
      continue;
    }
    const nomesCloud = new Set(origem.map((o) => o.name));
    const nomesVps = new Set(destino.map((o) => o.name));
    const soNaCloud = [...nomesCloud].filter((n) => !nomesVps.has(n));
    const soNaVps = [...nomesVps].filter((n) => !nomesCloud.has(n));
    // Checa nomes sempre, não só quando a contagem diverge — duas listas do
    // mesmo tamanho podem ainda ter conteúdo diferente.
    if (soNaCloud.length === 0 && soNaVps.length === 0) {
      console.log(`  ${bucket}: OK (${origem.length} objeto(s) idênticos nos dois lados)`);
    } else {
      console.log(
        `  ${bucket}: DIVERGE (Cloud=${origem.length}, VPS=${destino.length}) — só na Cloud: ${soNaCloud.length} (${soNaCloud.slice(0, 5).join(", ")}); só na VPS: ${soNaVps.length} (${soNaVps.slice(0, 5).join(", ")})`,
      );
    }
  }
}

async function main() {
  console.log(`Verificando paridade Cloud x VPS (hash completo só até ${args.hashLimit} linhas por tabela)...`);
  console.log("");
  console.log("Tabelas:");
  for (const tabela of tabelas) {
    await verificarTabela(tabela);
  }
  await verificarStorage();
  console.log("");
  console.log(
    "Lembrete: sequences (ex: products_internal_code_seq) não são verificadas aqui",
    "— ver infra/mariaflor-vps/fix-sequences.sh, roda direto no Postgres da VPS.",
  );
}

main();
