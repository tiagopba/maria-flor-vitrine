// Sincronização incremental FINAL Cloud (Supabase, produção real) -> VPS
// (self-hosted), antes do corte definitivo — ver docs/plano-corte-definitivo.md
// §2 e docs/vps-migration-data-cutover.md "Pendente para a sincronização
// incremental final". Reaproveita exatamente a metodologia já validada em
// scripts/rollback-sync-vps-to-cloud.mts (mesma estrutura, direção
// invertida): client Supabase (service role) dos dois lados, filtro por
// created_at/updated_at >= corte com paginação real (--range, nunca só um
// .select("*") sem limite), diff de conjunto de IDs pra detectar exclusões,
// Storage via list+download+upload, auth.users via Admin Auth API.
//
// Tabelas sem created_at/updated_at (colection_products, provador_look_products,
// size_options — confirmado via information_schema nesta sessão, 2026-12-07)
// não têm marca de tempo pra filtrar: usam comparação completa (busca as
// duas tabelas inteiras, paginado, e compara por PK). otp_rate_limits é
// IGNORADA de propósito: estado efêmero de limite de tentativas (chave
// "key", sem created_at/updated_at, sem valor de negócio), reconstruído
// naturalmente pelo próprio app — copiar isso só arriscaria bloquear
// alguém por um contador velho.
//
//   node scripts/final-sync-cloud-to-vps.mts --since <ISO8601> [opções]
//
// PADRÃO = DRY-RUN: lê dos dois lados, mostra o que seria gravado/excluído
// na VPS, e NÃO grava nada.
//   --since <ISO8601>            obrigatório — instante da carga inicial
//                                 (ou da última sincronização incremental já
//                                 aplicada) cujo dado em diante precisa ser
//                                 recapturado.
//   --tables "a,b,c"              lista de tabelas (default: todas, ver TABELAS)
//   --skip-storage                 não reconcilia Storage
//   --skip-users                   não reconcilia auth.users
//   --apply --confirm <rotulo>     GRAVA de verdade na VPS (upsert por PK).
//                                  Sem isso, só relatório.
//   --apply-deletions              ALÉM de --apply: também EXCLUI na VPS o
//                                  que foi excluído na Cloud desde o corte.
//                                  Gate separado de --apply de propósito —
//                                  exclusão é a ação mais arriscada deste
//                                  script. Sem isso, exclusões são só
//                                  listadas (nunca aplicadas).
//
// Credenciais (nunca neste arquivo, nunca no chat): crie um
// `.env.final-sync` fora do git (.env* já está no .gitignore) com:
//   CLOUD_SUPABASE_URL=...        (projeto Supabase Cloud oficial)
//   CLOUD_SERVICE_ROLE_KEY=...    (service role da Cloud)
//   VPS_SUPABASE_URL=...          (gateway público ou interno da VPS)
//   VPS_SERVICE_ROLE_KEY=...      (SERVICE_ROLE_KEY da VPS — ver .env.mariaflor)
//
// auth.identities: não sincronizado separadamente, de propósito — este app
// só usa OTP por e-mail (sem senha, sem OAuth; mesma conclusão já
// documentada em rollback-sync-vps-to-cloud.mts), então o GoTrue recria a
// identity sozinho no próximo login de cada usuária. Copiar a linha
// interna à mão arriscaria mais do que ajudaria.
import fs from "node:fs";
import path from "node:path";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

type Metodo = "incremental" | "full";

interface TabelaConfig {
  nome: string;
  pk: string;
  metodo: Metodo;
  // Só relevante para metodo "incremental" — uma ou duas colunas, na ordem
  // em que devem entrar no filtro OR. Confirmado via information_schema
  // nesta sessão (2026-12-07) contra o Postgres self-hosted da VPS (mesmo
  // schema da Cloud, já verificado idêntico na carga inicial).
  timestampCols?: Array<"created_at" | "updated_at">;
  // Tabelas "filhas" cujo fluxo de salvar produto na Cloud (RPC
  // save_product_with_variants) apaga e recria TODAS as linhas de um
  // product_id a cada edição, com UUIDs novos — confirmado ao vivo nesta
  // sessão (2026-12-07): 4 produtos reais editados desde o corte geraram
  // linhas com id novo para o MESMO (product_id, size)/(product_id,
  // label_size, fit_size), colidindo com a unique constraint contra a
  // linha antiga ainda presente na VPS, e deixando a VPS com imagens
  // duplicadas (antiga + nova) se só inserida por cima. Pra essas
  // tabelas, antes de inserir o lote, apagamos na VPS todas as linhas
  // dos product_id presentes no lote — espelha exatamente o que a Cloud
  // já faz, então nunca sobra linha órfã/duplicada.
  replaceByParentCol?: "product_id" | "record_id";
}

// Ordem topológica pelas foreign keys reais (confirmado via pg_constraint
// nesta sessão, 2026-12-07) — pais antes de filhos, senão o upsert de uma
// tabela filha falha por violar FK contra uma linha que a tabela pai
// ainda nem gravou nesta mesma rodada (bug real encontrado ao vivo: a
// ordem alfabética anterior colocava fulfillment_intakes antes de
// fulfillment_records, e product_images/product_sizes/... antes de
// products).
const TABELAS: TabelaConfig[] = [
  { nome: "profiles", pk: "id", metodo: "incremental", timestampCols: ["created_at", "updated_at"] },
  { nome: "sellers", pk: "id", metodo: "incremental", timestampCols: ["created_at", "updated_at"] },
  { nome: "categories", pk: "id", metodo: "incremental", timestampCols: ["created_at", "updated_at"] },
  { nome: "colors", pk: "id", metodo: "incremental", timestampCols: ["created_at"] },
  { nome: "collections", pk: "id", metodo: "incremental", timestampCols: ["created_at", "updated_at"] },
  { nome: "provadores", pk: "id", metodo: "incremental", timestampCols: ["created_at", "updated_at"] },
  { nome: "customers", pk: "id", metodo: "incremental", timestampCols: ["created_at", "updated_at"] },
  { nome: "product_groups", pk: "id", metodo: "incremental", timestampCols: ["created_at"] },
  { nome: "leads", pk: "id", metodo: "incremental", timestampCols: ["created_at", "updated_at"] },
  { nome: "size_options", pk: "id", metodo: "full" },
  { nome: "free_shipping_rules", pk: "id", metodo: "incremental", timestampCols: ["created_at", "updated_at"] },
  { nome: "site_settings", pk: "key", metodo: "incremental", timestampCols: ["updated_at"] },
  { nome: "shared_selections", pk: "token", metodo: "incremental", timestampCols: ["created_at"] },
  { nome: "consent_records", pk: "id", metodo: "incremental", timestampCols: ["created_at"] },
  { nome: "products", pk: "id", metodo: "incremental", timestampCols: ["created_at", "updated_at"] },
  { nome: "provador_looks", pk: "id", metodo: "incremental", timestampCols: ["created_at"] },
  { nome: "fulfillment_records", pk: "id", metodo: "incremental", timestampCols: ["created_at", "updated_at"] },
  { nome: "product_images", pk: "id", metodo: "incremental", timestampCols: ["created_at"], replaceByParentCol: "product_id" },
  { nome: "product_sizes", pk: "id", metodo: "incremental", timestampCols: ["created_at"], replaceByParentCol: "product_id" },
  { nome: "product_size_fit_compatibilities", pk: "id", metodo: "incremental", timestampCols: ["created_at"], replaceByParentCol: "product_id" },
  { nome: "product_slug_redirects", pk: "id", metodo: "incremental", timestampCols: ["created_at"] },
  { nome: "provador_look_products", pk: "id", metodo: "full" },
  { nome: "collection_products", pk: "id", metodo: "full" },
  { nome: "lead_interests", pk: "id", metodo: "incremental", timestampCols: ["created_at"] },
  { nome: "fulfillment_intakes", pk: "id", metodo: "incremental", timestampCols: ["created_at", "updated_at"] },
  { nome: "customer_review_events", pk: "id", metodo: "incremental", timestampCols: ["created_at"] },
  { nome: "fulfillment_audit_logs", pk: "id", metodo: "incremental", timestampCols: ["created_at"] },
  { nome: "fulfillment_intake_audit_logs", pk: "id", metodo: "incremental", timestampCols: ["created_at"] },
  { nome: "fulfillment_verification_attempts", pk: "id", metodo: "incremental", timestampCols: ["created_at"] },
  // "full" (não incremental): confirmado ao vivo nesta sessão (2026-12-07)
  // que a ação de marcar um follow-up como enviado na Cloud grava
  // status/sent_at/sent_by/message_snapshot SEM atualizar updated_at (sem
  // trigger de updated_at nesta tabela, diferente de fulfillment_records/
  // customers/products/categories/customer_review_status, que têm
  // "set_updated_at" — confirmado via pg_trigger). Um filtro incremental
  // por created_at/updated_at nunca pegaria esse tipo de edição.
  { nome: "fulfillment_followups", pk: "id", metodo: "full", replaceByParentCol: "record_id" },
  { nome: "fulfillment_intake_edit_history", pk: "id", metodo: "incremental", timestampCols: ["created_at"] },
  { nome: "fulfillment_intake_legacy_overrides", pk: "id", metodo: "incremental", timestampCols: ["created_at"] },
  { nome: "customer_review_status", pk: "customer_id", metodo: "incremental", timestampCols: ["updated_at"] },
  { nome: "analytics_events", pk: "id", metodo: "incremental", timestampCols: ["created_at"] },
];

// 1000 = limite real do PostgREST por request (confirmado ao vivo nesta
// sessao: range() com tamanho maior que isso e silenciosamente truncado
// pelo servidor para 1000 linhas, sem erro - usar um PAGE maior faria o
// loop de paginacao parar cedo demais, pensando que a tabela acabou).
const PAGE = 1000;

function usage(message?: string): never {
  if (message) console.error(`Erro: ${message}\n`);
  console.error(
    [
      "Uso: node scripts/final-sync-cloud-to-vps.mts --since <ISO8601> [--tables a,b,c] [--skip-storage] [--skip-users]",
      "     (padrão: DRY-RUN, não grava nada)",
      "     node scripts/final-sync-cloud-to-vps.mts --since <ISO8601> --apply --confirm <rotulo> [--apply-deletions]",
    ].join("\n"),
  );
  process.exit(message ? 1 : 0);
}

function parseArgs(argv: string[]) {
  const args = {
    since: undefined as string | undefined,
    tables: undefined as string | undefined,
    skipStorage: false,
    skipUsers: false,
    apply: false,
    applyDeletions: false,
    confirm: undefined as string | undefined,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--since") args.since = argv[++i];
    else if (a === "--tables") args.tables = argv[++i];
    else if (a === "--skip-storage") args.skipStorage = true;
    else if (a === "--skip-users") args.skipUsers = true;
    else if (a === "--apply") args.apply = true;
    else if (a === "--apply-deletions") args.applyDeletions = true;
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
if (!args.since) usage("informe --since <ISO8601> (o instante a partir do qual recapturar).");
const sinceIso = new Date(args.since!).toISOString();
if (args.apply && !args.confirm) usage("--apply exige --confirm <rotulo>.");
if (args.applyDeletions && !args.apply) usage("--apply-deletions só faz sentido junto com --apply.");

const env = { ...loadEnvFile(".env.final-sync"), ...process.env };
const cloudUrl = env.CLOUD_SUPABASE_URL;
const cloudKey = env.CLOUD_SERVICE_ROLE_KEY;
const vpsUrl = env.VPS_SUPABASE_URL;
const vpsKey = env.VPS_SERVICE_ROLE_KEY;
if (!cloudUrl || !cloudKey || !vpsUrl || !vpsKey) {
  usage(
    "faltam credenciais — crie .env.final-sync (fora do git) com CLOUD_SUPABASE_URL, CLOUD_SERVICE_ROLE_KEY, VPS_SUPABASE_URL, VPS_SERVICE_ROLE_KEY.",
  );
}

const cloud: SupabaseClient = createClient(cloudUrl, cloudKey, { auth: { persistSession: false } });
const vps: SupabaseClient = createClient(vpsUrl, vpsKey, { auth: { persistSession: false } });

const tabelasAlvo = (args.tables ? args.tables.split(",").map((t) => t.trim()) : TABELAS.map((t) => t.nome)).filter(
  Boolean,
);
const tabelas = TABELAS.filter((t) => tabelasAlvo.includes(t.nome));

// Busca paginada (range), sem limite implícito do PostgREST (1000 linhas
// por request) — essencial pra tabelas como analytics_events, onde o
// delta desde o corte pode ultrapassar isso facilmente em dia de
// movimento. Devolve TODAS as linhas que casam o filtro, não só a
// primeira página.
async function fetchPaginado(
  client: SupabaseClient,
  tabela: string,
  pk: string,
  filtroOr?: string,
): Promise<{ rows: Record<string, unknown>[] } | { erro: string }> {
  const rows: Record<string, unknown>[] = [];
  let from = 0;
  for (;;) {
    // ORDER BY explícito é obrigatório aqui: sem ele, o Postgres não
    // garante a mesma ordem entre requests paginados separados — duas
    // páginas podem repetir ou pular linhas, produzindo "divergências"
    // fantasmas (confirmado ao vivo nesta sessão: sem order(), tabelas
    // com milhares de linhas reportavam ~600 "só num lado" que eram, na
    // verdade, as MESMAS linhas, presentes nos dois lados, só perdidas
    // pela paginação instável).
    let q = client.from(tabela).select("*").order(pk, { ascending: true }).range(from, from + PAGE - 1);
    if (filtroOr) q = q.or(filtroOr);
    const { data, error } = await q;
    if (error) return { erro: error.message };
    rows.push(...((data as Record<string, unknown>[]) ?? []));
    if (!data || data.length < PAGE) break;
    from += PAGE;
  }
  return { rows };
}

async function fetchAllIds(client: SupabaseClient, tabela: string, pk: string): Promise<Set<string> | { erro: string }> {
  const ids = new Set<string>();
  let from = 0;
  for (;;) {
    // Mesmo motivo do order() em fetchPaginado acima.
    const { data, error } = await client.from(tabela).select(pk).order(pk, { ascending: true }).range(from, from + PAGE - 1);
    if (error) return { erro: error.message };
    for (const row of data ?? []) ids.add(String((row as unknown as Record<string, unknown>)[pk]));
    if (!data || data.length < PAGE) break;
    from += PAGE;
  }
  return ids;
}

async function fetchByParentIds(client: SupabaseClient, tabela: string, parentCol: string, parentIds: unknown[]): Promise<Record<string, unknown>[]> {
  const rows: Record<string, unknown>[] = [];
  for (let i = 0; i < parentIds.length; i += PAGE) {
    const lotePais = parentIds.slice(i, i + PAGE);
    let from = 0;
    for (;;) {
      const { data, error } = await client.from(tabela).select("*").in(parentCol, lotePais).range(from, from + PAGE - 1);
      if (error) throw new Error(`fetchByParentIds(${tabela}): ${error.message}`);
      rows.push(...((data as Record<string, unknown>[]) ?? []));
      if (!data || data.length < PAGE) break;
      from += PAGE;
    }
  }
  return rows;
}

type Resultado = {
  tabela: string;
  candidatos: number;
  gravados: number;
  exclusoesCandidatas: number;
  exclusoesAplicadas: number;
  exemplosExclusao: string[];
  erro?: string;
};

async function syncIncremental(cfg: TabelaConfig): Promise<Resultado> {
  const filtro = (cfg.timestampCols ?? []).map((c) => `${c}.gte.${sinceIso}`).join(",");
  const r = await fetchPaginado(cloud, cfg.nome, cfg.pk, filtro);
  if ("erro" in r) return { tabela: cfg.nome, candidatos: 0, gravados: 0, exclusoesCandidatas: 0, exclusoesAplicadas: 0, exemplosExclusao: [], erro: r.erro };

  let gravados = 0;
  if (args.apply && r.rows.length > 0) {
    let paraInserir = r.rows;
    if (cfg.replaceByParentCol) {
      const parentIds = [...new Set(r.rows.map((row) => row[cfg.replaceByParentCol!]).filter((v) => v != null))];
      paraInserir = await fetchByParentIds(cloud, cfg.nome, cfg.replaceByParentCol!, parentIds);
      for (let i = 0; i < parentIds.length; i += PAGE) {
        const lotePais = parentIds.slice(i, i + PAGE);
        const { error: delError } = await vps.from(cfg.nome).delete().in(cfg.replaceByParentCol!, lotePais);
        if (delError) return { tabela: cfg.nome, candidatos: r.rows.length, gravados, exclusoesCandidatas: 0, exclusoesAplicadas: 0, exemplosExclusao: [], erro: `limpeza prévia (${cfg.replaceByParentCol}): ${delError.message}` };
      }
    }
    // Upsert em lotes (evita um payload único gigante pra tabelas grandes).
    for (let i = 0; i < paraInserir.length; i += PAGE) {
      const lote = paraInserir.slice(i, i + PAGE);
      const { error: upsertError } = await vps.from(cfg.nome).upsert(lote, { onConflict: cfg.pk });
      if (upsertError) return { tabela: cfg.nome, candidatos: r.rows.length, gravados, exclusoesCandidatas: 0, exclusoesAplicadas: 0, exemplosExclusao: [], erro: upsertError.message };
      gravados += lote.length;
    }
  }

  const exclusao = await syncExclusoes(cfg);
  return { tabela: cfg.nome, candidatos: r.rows.length, gravados, ...exclusao };
}

async function syncFull(cfg: TabelaConfig): Promise<Resultado> {
  const [origem, destino] = await Promise.all([fetchPaginado(cloud, cfg.nome, cfg.pk), fetchPaginado(vps, cfg.nome, cfg.pk)]);
  if ("erro" in origem) return { tabela: cfg.nome, candidatos: 0, gravados: 0, exclusoesCandidatas: 0, exclusoesAplicadas: 0, exemplosExclusao: [], erro: `Cloud: ${origem.erro}` };
  if ("erro" in destino) return { tabela: cfg.nome, candidatos: 0, gravados: 0, exclusoesCandidatas: 0, exclusoesAplicadas: 0, exemplosExclusao: [], erro: `VPS: ${destino.erro}` };

  const destinoPorPk = new Map(destino.rows.map((row) => [String(row[cfg.pk]), row]));
  const diferentes = origem.rows.filter((row) => {
    const atual = destinoPorPk.get(String(row[cfg.pk]));
    return !atual || JSON.stringify(row) !== JSON.stringify(atual);
  });

  let gravados = 0;
  if (args.apply && diferentes.length > 0) {
    let paraInserir = diferentes;
    if (cfg.replaceByParentCol) {
      const parentIds = [...new Set(diferentes.map((row) => row[cfg.replaceByParentCol!]).filter((v) => v != null))];
      paraInserir = origem.rows.filter((row) => parentIds.some((pid) => pid === row[cfg.replaceByParentCol!]));
      for (let i = 0; i < parentIds.length; i += PAGE) {
        const lotePais = parentIds.slice(i, i + PAGE);
        const { error: delError } = await vps.from(cfg.nome).delete().in(cfg.replaceByParentCol!, lotePais);
        if (delError) return { tabela: cfg.nome, candidatos: diferentes.length, gravados, exclusoesCandidatas: 0, exclusoesAplicadas: 0, exemplosExclusao: [], erro: `limpeza prévia (${cfg.replaceByParentCol}): ${delError.message}` };
      }
    }
    const { error: upsertError } = await vps.from(cfg.nome).upsert(paraInserir, { onConflict: cfg.pk });
    if (upsertError) return { tabela: cfg.nome, candidatos: diferentes.length, gravados, exclusoesCandidatas: 0, exclusoesAplicadas: 0, exemplosExclusao: [], erro: upsertError.message };
    gravados = diferentes.length;
  }

  const origemIds = new Set(origem.rows.map((row) => String(row[cfg.pk])));
  const exclusoes = destino.rows.filter((row) => !origemIds.has(String(row[cfg.pk])));
  let exclusoesAplicadas = 0;
  if (args.applyDeletions && exclusoes.length > 0) {
    const { error: delError } = await vps
      .from(cfg.nome)
      .delete()
      .in(cfg.pk, exclusoes.map((row) => row[cfg.pk]));
    if (!delError) exclusoesAplicadas = exclusoes.length;
  }

  return {
    tabela: cfg.nome,
    candidatos: diferentes.length,
    gravados,
    exclusoesCandidatas: exclusoes.length,
    exclusoesAplicadas,
    exemplosExclusao: exclusoes.slice(0, 10).map((row) => String(row[cfg.pk])),
  };
}

async function syncExclusoes(cfg: TabelaConfig): Promise<Pick<Resultado, "exclusoesCandidatas" | "exclusoesAplicadas" | "exemplosExclusao">> {
  const [cloudIds, vpsIds] = await Promise.all([fetchAllIds(cloud, cfg.nome, cfg.pk), fetchAllIds(vps, cfg.nome, cfg.pk)]);
  if ("erro" in cloudIds || "erro" in vpsIds) return { exclusoesCandidatas: 0, exclusoesAplicadas: 0, exemplosExclusao: [] };

  // Existe na VPS mas não existe mais na Cloud = excluído na Cloud desde a
  // última captura. Só aplicado com --apply-deletions (gate separado de
  // --apply, de propósito).
  const excluidos = [...vpsIds].filter((id) => !cloudIds.has(id));
  let exclusoesAplicadas = 0;
  if (args.applyDeletions && excluidos.length > 0) {
    const { error } = await vps.from(cfg.nome).delete().in(cfg.pk, excluidos);
    if (!error) exclusoesAplicadas = excluidos.length;
  }
  return { exclusoesCandidatas: excluidos.length, exclusoesAplicadas, exemplosExclusao: excluidos.slice(0, 10) };
}

type UsuariosResultado = { candidatos: number; gravados: number; erro?: string };

async function syncAuthUsers(): Promise<UsuariosResultado> {
  const candidatos: Array<{
    id: string;
    email?: string;
    phone?: string;
    user_metadata?: object;
    app_metadata?: object;
    email_confirmed_at?: string | null;
    banned_until?: string | null;
  }> = [];
  let page = 1;
  for (;;) {
    const { data, error } = await cloud.auth.admin.listUsers({ page, perPage: 1000 });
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

  if (candidatos.length === 0 || !args.apply) return { candidatos: candidatos.length, gravados: 0 };

  let gravados = 0;
  for (const u of candidatos) {
    // Tenta atualizar primeiro (usuário pode já existir na VPS, criado
    // antes do corte pela carga inicial) — só cria novo se não existir.
    const { error: updateError } = await vps.auth.admin.updateUserById(u.id, {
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
    const { error: createError } = await vps.auth.admin.createUser({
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

type StorageResultado = {
  bucket: string;
  candidatos: number;
  enviados: number;
  exclusoesCandidatas: number;
  exclusoesAplicadas: number;
  erro?: string;
};

interface ObjetoStorage {
  name: string;
  updated_at?: string | null;
  created_at?: string | null;
}

// A API de Storage do Supabase também trunca list() em 1000 objetos por
// request (mesmo limite do PostgREST) e, sem sortBy explícito, a ordem
// entre requests paginados separados não é garantida — mesmos dois
// problemas já encontrados e corrigidos nas tabelas (ver fetchPaginado/
// fetchAllIds acima). Confirmado ao vivo nesta sessão: list({limit:10000})
// numa chamada só devolvia uma contagem incompleta e inconsistente do
// bucket "products" (1500 de ~2854 reais). Esta função pagina de verdade,
// por offset, com ordenação explícita por nome.
async function listarBucketCompleto(client: SupabaseClient, bucket: string): Promise<ObjetoStorage[] | { erro: string }> {
  const objetos: ObjetoStorage[] = [];
  let offset = 0;
  const LIMIT = 1000;
  for (;;) {
    const { data, error } = await client.storage.from(bucket).list("", {
      limit: LIMIT,
      offset,
      sortBy: { column: "name", order: "asc" },
    });
    if (error) return { erro: error.message };
    objetos.push(...(data ?? []));
    if (!data || data.length < LIMIT) break;
    offset += LIMIT;
  }
  return objetos;
}

async function syncStorageBucket(bucket: string): Promise<StorageResultado> {
  const [origem, destino] = await Promise.all([listarBucketCompleto(cloud, bucket), listarBucketCompleto(vps, bucket)]);
  if ("erro" in origem) return { bucket, candidatos: 0, enviados: 0, exclusoesCandidatas: 0, exclusoesAplicadas: 0, erro: `Cloud: ${origem.erro}` };
  if ("erro" in destino) return { bucket, candidatos: 0, enviados: 0, exclusoesCandidatas: 0, exclusoesAplicadas: 0, erro: `VPS: ${destino.erro}` };

  const candidatos = origem.filter((obj) => {
    const t = obj.updated_at ?? obj.created_at;
    return t && new Date(t) >= new Date(sinceIso);
  });

  let enviados = 0;
  if (args.apply) {
    for (const obj of candidatos) {
      const { data: blob, error: downloadError } = await cloud.storage.from(bucket).download(obj.name);
      if (downloadError || !blob) continue;
      const { error: uploadError } = await vps.storage.from(bucket).upload(obj.name, blob, { upsert: true });
      if (!uploadError) enviados += 1;
    }
  }

  const origemNomes = new Set(origem.map((o) => o.name));
  const soNaVps = destino.filter((o) => !origemNomes.has(o.name));
  let exclusoesAplicadas = 0;
  if (args.applyDeletions && soNaVps.length > 0) {
    const { error } = await vps.storage.from(bucket).remove(soNaVps.map((o) => o.name));
    if (!error) exclusoesAplicadas = soNaVps.length;
  }

  return { bucket, candidatos: candidatos.length, enviados, exclusoesCandidatas: soNaVps.length, exclusoesAplicadas };
}

async function main() {
  console.log(`${args.apply ? "APLICANDO" : "DRY-RUN (nada será gravado/excluído)"} — recapturando desde: ${sinceIso}`);
  if (args.apply && !args.applyDeletions) {
    console.log("(exclusões serão só listadas — rode com --apply-deletions pra aplicá-las de verdade)");
  }
  console.log("");

  console.log("Tabelas:");
  for (const cfg of tabelas) {
    const r = cfg.metodo === "incremental" ? await syncIncremental(cfg) : await syncFull(cfg);
    if (r.erro) {
      console.log(`  ${r.tabela}: ERRO — ${r.erro}`);
      continue;
    }
    const parte1 = args.apply ? `${r.gravados}/${r.candidatos} gravado(s) na VPS` : `${r.candidatos} linha(s) candidata(s) (dry-run)`;
    const parte2 =
      r.exclusoesCandidatas === 0
        ? "sem exclusões pendentes"
        : args.applyDeletions
          ? `${r.exclusoesAplicadas}/${r.exclusoesCandidatas} excluída(s) na VPS`
          : `${r.exclusoesCandidatas} candidata(s) a exclusão (${r.exemplosExclusao.slice(0, 5).join(", ")})`;
    console.log(`  ${r.tabela} [${cfg.metodo}]: ${parte1}; ${parte2}`);
  }

  if (!args.skipStorage) {
    console.log("");
    console.log("Storage:");
    const buckets = ["products", "fulfillment-documents", "institutional", "categories"];
    for (const bucket of buckets) {
      const r = await syncStorageBucket(bucket);
      if (r.erro) {
        console.log(`  ${r.bucket}: ERRO — ${r.erro}`);
        continue;
      }
      const parte1 = args.apply ? `${r.enviados}/${r.candidatos} objeto(s) enviado(s) pra VPS` : `${r.candidatos} objeto(s) candidato(s) (dry-run)`;
      const parte2 =
        r.exclusoesCandidatas === 0
          ? "sem exclusões pendentes"
          : args.applyDeletions
            ? `${r.exclusoesAplicadas}/${r.exclusoesCandidatas} excluído(s) na VPS`
            : `${r.exclusoesCandidatas} candidato(s) a exclusão`;
      console.log(`  ${r.bucket}: ${parte1}; ${parte2}`);
    }
  }

  if (!args.skipUsers) {
    console.log("");
    console.log("auth.users (via Admin Auth API):");
    const usuarios = await syncAuthUsers();
    if (usuarios.erro) console.log(`  ERRO — ${usuarios.erro}`);
    else if (args.apply) console.log(`  ${usuarios.gravados}/${usuarios.candidatos} usuário(s) gravado(s) na VPS`);
    else console.log(`  ${usuarios.candidatos} usuário(s) candidato(s) (dry-run)`);
    console.log(
      "  auth.identities: não sincronizado — app só usa OTP por e-mail, GoTrue",
      "  recria a identity sozinho no próximo login de cada usuária.",
    );
  }

  console.log("");
  console.log("otp_rate_limits: ignorada de propósito (estado efêmero, sem valor de negócio).");
  console.log("");
  console.log(
    args.apply
      ? "Concluído. Rode scripts/verify-sync-parity.mts pra confirmar paridade antes do corte."
      : "DRY-RUN concluído — nada foi gravado. Revise os números acima antes de rodar com --apply --confirm <rotulo>.",
  );
}

main();
