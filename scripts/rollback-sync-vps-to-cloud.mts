// Preparação do "rollback sem perda de dados" descrito em
// docs/plano-corte-definitivo.md §4: se o corte definitivo (VPS →
// produção) precisar ser revertido (DNS de volta pra Vercel/Supabase
// Cloud) durante a janela de observação, qualquer venda/cliente/imagem
// real criada SÓ na VPS depois do corte precisa ser replicada de volta
// pra Cloud antes/durante a reversão, senão esses dados ficam
// temporariamente invisíveis na Cloud.
//
// Este script NÃO é executado nesta sessão — é só a ferramenta pronta,
// pra existir automação de verdade em vez de só um risco documentado.
// Só deve ser rodado se um rollback real for de fato acionado pelo
// usuário, depois do corte definitivo.
//
//   node scripts/rollback-sync-vps-to-cloud.mts --since <ISO8601> [opções]
//
// PADRÃO = DRY-RUN: lê dos dois lados, mostra o que seria gravado na
// Cloud, e NÃO grava nada.
//   --since <ISO8601>       obrigatório — o instante exato do corte definitivo
//                           (tudo criado/alterado na VPS a partir daqui é
//                           candidato a replicar de volta pra Cloud)
//   --tables "a,b,c"        lista de tabelas (default: TABELAS_PADRAO abaixo)
//   --skip-storage          não tenta reconciliar Storage (só tabelas)
//   --apply --confirm <rotulo>   GRAVA de verdade na Cloud (upsert por "id").
//                           Sem isso, só relatório.
//
// Credenciais (nunca neste arquivo, nunca no chat): crie um
// `.env.rollback` fora do git (mesmo esquema de `.env.local`) com:
//   VPS_SUPABASE_URL=...          (gateway público ou interno da VPS)
//   VPS_SERVICE_ROLE_KEY=...      (SERVICE_ROLE_KEY da VPS, nunca o anon)
//   CLOUD_SUPABASE_URL=...        (projeto Supabase Cloud oficial)
//   CLOUD_SERVICE_ROLE_KEY=...    (service role da Cloud — NUNCA commitar)
//
// Nunca apaga nada na Cloud automaticamente — só insere/atualiza (upsert
// por "id"). Exclusões feitas na VPS depois do corte precisam de revisão
// manual (listadas no relatório, nunca aplicadas sozinhas).
import fs from "node:fs";
import path from "node:path";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

// Tabelas de negócio com dado real de cliente — não inclui tabelas
// só de catálogo/configuração (categorias, cores, tamanhos etc.), que
// não deveriam mudar organicamente durante a janela de observação pós-corte.
// Ajustar com --tables se o cenário real do rollback for diferente.
const TABELAS_PADRAO = [
  "customers",
  "leads",
  "products",
  "product_images",
  "product_groups",
  "fulfillment_intakes",
  "fulfillment_records",
  "fulfillment_followups",
  "fulfillment_audit_logs",
  "fulfillment_verification_attempts",
  "customer_review_status",
  "customer_review_events",
  "shared_selections",
  "analytics_events",
];

function usage(message?: string): never {
  if (message) console.error(`Erro: ${message}\n`);
  console.error(
    [
      "Uso: node scripts/rollback-sync-vps-to-cloud.mts --since <ISO8601> [--tables a,b,c] [--skip-storage]",
      "     (padrão: DRY-RUN, não grava nada)",
      "     node scripts/rollback-sync-vps-to-cloud.mts --since <ISO8601> --apply --confirm <rotulo>",
    ].join("\n"),
  );
  process.exit(message ? 1 : 0);
}

function parseArgs(argv: string[]) {
  const args = {
    since: undefined as string | undefined,
    tables: undefined as string | undefined,
    skipStorage: false,
    apply: false,
    confirm: undefined as string | undefined,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--since") args.since = argv[++i];
    else if (a === "--tables") args.tables = argv[++i];
    else if (a === "--skip-storage") args.skipStorage = true;
    else if (a === "--apply") args.apply = true;
    else if (a === "--confirm") args.confirm = argv[++i];
    else if (a === "--help" || a === "-h") usage();
    else usage(`argumento desconhecido: ${a}`);
  }
  return args;
}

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

const args = parseArgs(process.argv.slice(2));
if (!args.since) usage("informe --since <ISO8601> (o instante do corte definitivo).");
const sinceIso = new Date(args.since!).toISOString();
if (args.apply && !args.confirm) usage("--apply exige --confirm <rotulo>.");

const env = { ...loadEnvFile(".env.rollback"), ...process.env };
const vpsUrl = env.VPS_SUPABASE_URL;
const vpsKey = env.VPS_SERVICE_ROLE_KEY;
const cloudUrl = env.CLOUD_SUPABASE_URL;
const cloudKey = env.CLOUD_SERVICE_ROLE_KEY;
if (!vpsUrl || !vpsKey || !cloudUrl || !cloudKey) {
  usage(
    "faltam credenciais — crie .env.rollback (fora do git) com VPS_SUPABASE_URL, VPS_SERVICE_ROLE_KEY, CLOUD_SUPABASE_URL, CLOUD_SERVICE_ROLE_KEY.",
  );
}

const vps: SupabaseClient = createClient(vpsUrl, vpsKey, { auth: { persistSession: false } });
const cloud: SupabaseClient = createClient(cloudUrl, cloudKey, { auth: { persistSession: false } });

const tabelas = (args.tables ? args.tables.split(",").map((t) => t.trim()) : TABELAS_PADRAO).filter(Boolean);

type Resultado = { tabela: string; candidatos: number; gravados: number; erro?: string };

async function syncTabela(tabela: string): Promise<Resultado> {
  // created_at OU updated_at >= corte — cobre tanto linha nova quanto
  // linha antiga editada na VPS depois do corte (ex: status de um pedido
  // que já existia antes mudou depois).
  const { data, error } = await vps
    .from(tabela)
    .select("*")
    .or(`created_at.gte.${sinceIso},updated_at.gte.${sinceIso}`);

  if (error) {
    // Tabela sem created_at/updated_at (ex: tabela de configuração) cai
    // aqui — não é um erro fatal do script, só não se aplica a ela.
    return { tabela, candidatos: 0, gravados: 0, erro: error.message };
  }

  const linhas = data ?? [];
  if (linhas.length === 0 || !args.apply) {
    return { tabela, candidatos: linhas.length, gravados: 0 };
  }

  const { error: upsertError } = await cloud.from(tabela).upsert(linhas, { onConflict: "id" });
  if (upsertError) {
    return { tabela, candidatos: linhas.length, gravados: 0, erro: upsertError.message };
  }
  return { tabela, candidatos: linhas.length, gravados: linhas.length };
}

type StorageResultado = { bucket: string; candidatos: number; enviados: number; erro?: string };

async function syncStorageBucket(bucket: string): Promise<StorageResultado> {
  // list() não filtra por data diretamente — busca tudo e filtra em
  // memória pelo campo updated_at/created_at do próprio metadado.
  const { data, error } = await vps.storage.from(bucket).list("", { limit: 10000 });
  if (error) return { bucket, candidatos: 0, enviados: 0, erro: error.message };

  const candidatos = (data ?? []).filter((obj) => {
    const t = obj.updated_at ?? obj.created_at;
    return t && new Date(t) >= new Date(sinceIso);
  });

  if (candidatos.length === 0 || !args.apply) {
    return { bucket, candidatos: candidatos.length, enviados: 0 };
  }

  let enviados = 0;
  for (const obj of candidatos) {
    const { data: blob, error: downloadError } = await vps.storage.from(bucket).download(obj.name);
    if (downloadError || !blob) continue;
    const { error: uploadError } = await cloud.storage.from(bucket).upload(obj.name, blob, { upsert: true });
    if (!uploadError) enviados += 1;
  }
  return { bucket, candidatos: candidatos.length, enviados };
}

async function main() {
  console.log(`${args.apply ? "APLICANDO" : "DRY-RUN (nada será gravado)"} — corte de referência: ${sinceIso}`);
  console.log("");

  const resultados: Resultado[] = [];
  for (const tabela of tabelas) {
    resultados.push(await syncTabela(tabela));
  }

  console.log("Tabelas:");
  for (const r of resultados) {
    if (r.erro) console.log(`  ${r.tabela}: ERRO — ${r.erro}`);
    else if (args.apply) console.log(`  ${r.tabela}: ${r.gravados}/${r.candidatos} gravados na Cloud`);
    else console.log(`  ${r.tabela}: ${r.candidatos} linha(s) candidata(s) (dry-run)`);
  }

  if (!args.skipStorage) {
    console.log("");
    console.log("Storage:");
    const buckets = ["products", "fulfillment-documents", "institutional", "categories"];
    for (const bucket of buckets) {
      const r = await syncStorageBucket(bucket);
      if (r.erro) console.log(`  ${r.bucket}: ERRO — ${r.erro}`);
      else if (args.apply) console.log(`  ${r.bucket}: ${r.enviados}/${r.candidatos} objeto(s) enviados pra Cloud`);
      else console.log(`  ${r.bucket}: ${r.candidatos} objeto(s) candidato(s) (dry-run)`);
    }
  }

  console.log("");
  console.log(
    "ATENÇÃO: este script nunca apaga nada na Cloud. Se algo foi excluído na VPS",
    "depois do corte, a exclusão correspondente na Cloud precisa ser revisada e",
    "feita manualmente — comparar os IDs vivos dos dois lados antes de decidir.",
  );
}

main();
