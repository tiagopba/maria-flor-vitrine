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
// por "id"). Exclusões feitas na VPS depois do corte são DETECTADAS
// (comparando o conjunto completo de IDs dos dois lados, não só desde o
// corte) e listadas no relatório como candidatas — nunca aplicadas
// sozinhas, sempre exigem revisão manual antes de excluir na Cloud.
//
// auth.users: sincronizados via Admin Auth API (criação com o mesmo "id",
// ou atualização se já existir na Cloud) — não dá pra ler/escrever o
// schema "auth" por PostgREST direto, só pela API de admin do GoTrue.
// auth.identities: este app usa só OTP por e-mail (sem senha, sem OAuth),
// então a identity é recriada automaticamente pelo próprio GoTrue no
// próximo login depois do rollback — não precisa (e não dá, de forma
// segura) copiar a linha interna da tabela na mão.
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

// Busca só a coluna "id" de uma tabela, paginado (range), pra poder
// comparar o conjunto completo dos dois lados sem baixar linha inteira
// de tabelas grandes (ex: analytics_events tem 200k+ linhas).
async function fetchAllIds(client: SupabaseClient, tabela: string): Promise<Set<string> | { erro: string }> {
  const ids = new Set<string>();
  const PAGE = 5000;
  let from = 0;
  for (;;) {
    const { data, error } = await client
      .from(tabela)
      .select("id")
      .range(from, from + PAGE - 1);
    if (error) return { erro: error.message };
    for (const row of data ?? []) ids.add(String((row as { id: unknown }).id));
    if (!data || data.length < PAGE) break;
    from += PAGE;
  }
  return ids;
}

type DeletionResultado = { tabela: string; candidatosExclusao: number; exemplos: string[]; erro?: string };

async function findDeletionCandidates(tabela: string): Promise<DeletionResultado> {
  const [vpsIds, cloudIds] = await Promise.all([fetchAllIds(vps, tabela), fetchAllIds(cloud, tabela)]);
  if ("erro" in vpsIds) return { tabela, candidatosExclusao: 0, exemplos: [], erro: `VPS: ${vpsIds.erro}` };
  if ("erro" in cloudIds) return { tabela, candidatosExclusao: 0, exemplos: [], erro: `Cloud: ${cloudIds.erro}` };

  // Existe na Cloud mas não existe mais na VPS = provável exclusão feita
  // na VPS depois do corte. Nunca excluído automaticamente — só reportado.
  const soNaCloud = [...cloudIds].filter((id) => !vpsIds.has(id));
  return { tabela, candidatosExclusao: soNaCloud.length, exemplos: soNaCloud.slice(0, 10) };
}

type UsuariosResultado = { candidatos: number; gravados: number; erro?: string };

async function syncAuthUsers(): Promise<UsuariosResultado> {
  // listUsers() não filtra por data — pagina por todos os usuários e
  // filtra em memória (base de usuários tende a ser pequena comparado
  // às tabelas de negócio, então isso é seguro).
  const candidatos: Array<{ id: string; email?: string; phone?: string; user_metadata?: object; app_metadata?: object; email_confirmed_at?: string | null; banned_until?: string | null }> = [];
  let page = 1;
  for (;;) {
    const { data, error } = await vps.auth.admin.listUsers({ page, perPage: 1000 });
    if (error) return { candidatos: 0, gravados: 0, erro: error.message };
    const users = data?.users ?? [];
    for (const u of users) {
      const createdAt = u.created_at ? new Date(u.created_at) : null;
      const updatedAt = u.updated_at ? new Date(u.updated_at) : null;
      if ((createdAt && createdAt >= new Date(sinceIso)) || (updatedAt && updatedAt >= new Date(sinceIso))) {
        candidatos.push({
          id: u.id,
          email: u.email,
          phone: u.phone,
          user_metadata: u.user_metadata,
          app_metadata: u.app_metadata,
          email_confirmed_at: u.email_confirmed_at,
          banned_until: (u as { banned_until?: string | null }).banned_until,
        });
      }
    }
    if (users.length < 1000) break;
    page += 1;
  }

  if (candidatos.length === 0 || !args.apply) {
    return { candidatos: candidatos.length, gravados: 0 };
  }

  let gravados = 0;
  for (const u of candidatos) {
    // Tenta atualizar primeiro (usuário pode já existir na Cloud, criado
    // antes do corte) — só cria novo se updateUserById disser "not found".
    const { error: updateError } = await cloud.auth.admin.updateUserById(u.id, {
      email: u.email,
      phone: u.phone,
      user_metadata: u.user_metadata,
      app_metadata: u.app_metadata,
      ...(u.email_confirmed_at ? { email_confirm: true } : {}),
      ...(u.banned_until ? { ban_duration: "876000h" } : {}),
    });
    if (!updateError) {
      gravados += 1;
      continue;
    }
    const { error: createError } = await cloud.auth.admin.createUser({
      id: u.id,
      email: u.email,
      phone: u.phone,
      user_metadata: u.user_metadata,
      app_metadata: u.app_metadata,
      email_confirm: Boolean(u.email_confirmed_at),
    });
    if (!createError) gravados += 1;
  }
  return { candidatos: candidatos.length, gravados };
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
  console.log("auth.users (via Admin Auth API):");
  const usuarios = await syncAuthUsers();
  if (usuarios.erro) console.log(`  ERRO — ${usuarios.erro}`);
  else if (args.apply) console.log(`  ${usuarios.gravados}/${usuarios.candidatos} usuário(s) gravado(s) na Cloud`);
  else console.log(`  ${usuarios.candidatos} usuário(s) candidato(s) (dry-run)`);
  console.log(
    "  auth.identities: não sincronizado separadamente — login é só por OTP de",
    "  e-mail (sem senha/OAuth), então o GoTrue recria a identity sozinho no",
    "  próximo login depois do rollback.",
  );

  console.log("");
  console.log("Candidatos a exclusão (existem na Cloud, não existem mais na VPS — NUNCA excluídos automaticamente):");
  for (const tabela of tabelas) {
    const d = await findDeletionCandidates(tabela);
    if (d.erro) console.log(`  ${d.tabela}: ERRO — ${d.erro}`);
    else if (d.candidatosExclusao === 0) console.log(`  ${d.tabela}: nenhum`);
    else console.log(`  ${d.tabela}: ${d.candidatosExclusao} candidato(s) — exemplos: ${d.exemplos.join(", ")}`);
  }

  console.log("");
  console.log(
    "ATENÇÃO: este script nunca apaga nada na Cloud. Os candidatos a exclusão",
    "listados acima precisam ser revisados e excluídos manualmente, um por um,",
    "depois de confirmar que a ausência na VPS é mesmo uma exclusão real (e não",
    "um erro de leitura/paginação).",
  );
}

main();
