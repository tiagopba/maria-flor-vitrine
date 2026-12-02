# Relatório consolidado — Homologação Maria Flor na VPS (2026-12-02)

Escopo: migração de Vercel + Supabase Cloud para a VPS própria (que já
roda o DeskComm CRM em produção). Este relatório cobre as 5 frentes
pedidas: Realtime, testes funcionais, desempenho, backup/deploy e plano de
corte definitivo. Nenhuma mensagem, e-mail ou evento real do Meta foi
disparado a cliente durante os testes. Nenhuma regra obrigatória foi
violada: DNS oficial, Vercel, Supabase Cloud, banco original, volumes,
VPS inteira, DeskComm, Speed Motors e credenciais permaneceram intocados.

## 1. Resumo executivo

| Item | Status |
|---|---|
| Erro 502 no homolog | ✅ Corrigido e validado |
| Integridade de dados (contagem/hash/sequências/RLS/Storage) | ✅ 100% validado |
| Bug de login admin (`proxy.ts`) | ✅ Corrigido, implantado e validado 2x |
| Realtime ("Visitantes online agora") | 🟡 Causa raiz confirmada, correção pronta, aguardando execução root pelo usuário |
| Testes funcionais — produtos (CRUD/duplicação/slug/código) | ✅ Validado |
| Testes funcionais — upload de imagem de produto | 🔴 **Bug real encontrado** — bloqueia cadastro de fotos no self-host |
| Testes funcionais — Faturamento e Envios | ✅ Renderiza corretamente com dados reais |
| Testes funcionais — Clientes/Leads | ⚪ Rota ainda não existe nesta build (não é bug da migração) |
| Testes funcionais — Master OTP/SMTP | 🟡 Tela OK, fluxo completo não validado (precisa inbox real) |
| Testes funcionais — Pixel/CAPI/catálogo Meta | ⚪ Pixel não carrega nesta build (seguro, mas não validado) |
| Desempenho Vercel × VPS | ✅ VPS 2-4x mais rápida em TTFB; gargalo sob carga identificado |
| Backup criptografado + restore + CI/CD | ⬜ Não iniciado nesta sessão |
| Plano de corte definitivo | ⬜ Não iniciado nesta sessão (não executado, conforme instrução) |
| **Acesso SSH à VPS** | 🔴 **Parou de responder durante a sessão** — bloqueia qualquer novo trabalho com root |

## 2. Realtime — "Visitantes online agora"

**Causa raiz confirmada** (não é path-stripping, hipótese inicial descartada
por teste direto): o Realtime self-hosted roda em modo multi-tenant e só
reconhece o tenant semeado `external_id = "realtime-dev"`. Ele resolve o
tenant pelo header `Host` da conexão — mas o Caddy encaminha pro container
sem reescrever esse header, então o Realtime recebe o domínio público, não
reconhece nenhum tenant, e devolve 404 ("Tenant not found"). Confirmado
reproduzindo o handshake de WebSocket direto no container, com e sem
`Host: realtime-dev`.

**Correção**: script único, idempotente, com backup automático, validação
de sintaxe do Caddyfile e rollback automático se a validação falhar —
[`infra/mariaflor-vps/fix-realtime-caddy.sh`](../infra/mariaflor-vps/fix-realtime-caddy.sh)
(commit `818278a`). Não toca em nada do DeskComm. **Pendente**: só pode ser
executado por root; aguardando o usuário rodar:

```sh
sh /home/mariaflor-deploy/mariaflor/infra/mariaflor-vps/fix-realtime-caddy.sh
```

## 3. Testes funcionais

Executados com uma conta admin descartável (`role = 'master'`), via
navegador real (mesmo IP liberado no allowlist do Caddy), nunca disparando
mensagem/e-mail/evento real a cliente.

### ✅ Validado

- **Login admin**: corrigido nesta sessão (bug real pré-existente — ver §5)
  e confirmado com dois logins independentes.
- **Dashboard**: métricas, funil, dispositivos e produtos mais vistos
  calculados corretamente a partir do `analytics_events` migrado.
- **Produtos — duplicação**: categoria, preço, descrição, cor, tamanho e
  numeração copiados corretamente; **código interno sequencial automático**
  (`00000796` → `00000797`); **slug recalculado ao vivo** a partir do nome
  digitado, sem colidir com o original; produto duplicado confirmado
  renderizando corretamente na vitrine pública.
- **Produtos — criação do zero**: slug já nasce com sufixo de cor para
  produtos multi-cor (comportamento esperado).
- **Produtos — proteção contra exclusão com histórico**: o app recusou
  corretamente "Excluir permanentemente" num produto com histórico
  ("Arquive-o para preservar os dados") — limpeza feita via arquivamento.
- **Faturamento e Envios**: lista e detalhe de vendas renderizam
  corretamente com dados reais migrados (CPF mascarado, rastreio J&T
  Express, templates de WhatsApp) — nenhum botão de envio real foi
  acionado.
- **Vitrine pública**: home, categorias, página de produto, busca,
  favoritos (com persistência real em banco), CEP/tamanho no carrinho,
  `sitemap.xml`/`robots.txt`, bloqueio de `/admin` sem sessão.

### 🔴 Bug real encontrado — upload de imagem de produto

Ao anexar uma foto a um produto (conta `master`), o upload falha com:

```
Falha no upload: new row violates row-level security policy
```

O upload vai direto do navegador para o Supabase Storage, sob a policy
`products_bucket_admin_insert` (`is_catalog_editor_or_admin()`). Descartei
a hipótese óbvia (função sem reconhecer `master`) porque a **mesma função**
é usada pela RPC `save_product_with_variants`, que funcionou normalmente
para o mesmo usuário na duplicação/criação de produto. Ou seja, o problema
está isolado ao caminho **Storage API → Postgres**, não ao
PostgREST/RPC — hipótese mais provável: divergência de configuração
(segredo JWT, versão de imagem, ou nome de GUC) entre o serviço
`storage-api` self-hosted e o PostgREST na forma como cada um repassa o
contexto de autorização (`auth.uid()`) pro Postgres.

**Impacto**: hoje não é possível cadastrar/trocar foto de produto pelo
painel no self-host. **Bloqueante para o corte definitivo.** Não foi
possível confirmar a causa exata nem corrigir nesta sessão — ver §6
(acesso SSH).

### 🟡 Parcial / pendente

- **Master OTP (`/admin/login/master`)**: tela renderiza e oferece "Enviar
  código" (8 dígitos por e-mail), mas o fluxo completo (ler o código no
  inbox real) não foi executado — precisa do usuário.
- **Pixel/CAPI/catálogo Meta**: o Meta Pixel **não carrega nesta build**
  (falta `NEXT_PUBLIC_META_PIXEL_ID` como build arg no Dockerfile) —
  seguro para homologação (garante zero evento real), mas significa que
  Pixel/CAPI/dedup/catálogo ainda não foram validados ponta-a-ponta.
  Precisa de rebuild controlado com Pixel ID de teste + Test Event Code do
  Meta antes do corte.
- **SEO**: `robots.txt` aponta `Sitemap:` para `localhost:3000` pelo mesmo
  motivo (falta `NEXT_PUBLIC_SITE_URL` no build) — sem impacto no homolog
  (não indexado), mas precisa entrar no pipeline antes do domínio oficial.

### ⚪ Não aplicável / não implementado ainda

- **Clientes/Leads**: `/admin/clientes` devolve 404 nesta build — a seção
  ainda não existe (item do menu aparece desabilitado), não é bug da
  migração.

## 4. Desempenho — Vercel × VPS

(Medição completa por sub-agente em paralelo, metodologia `curl -w` com 3
execuções por URL.)

- **TTFB de página** (home/produto/categoria): VPS consistentemente **2 a
  4x mais rápida** que Vercel, fria e morna.
- **Entrega de imagem** (`/_next/image`): praticamente **equivalente**
  entre os dois ambientes.
- **Sob carga** (burst de 25 requisições concorrentes): `mariaflor-web` e
  `mariaflor-db` tiveram picos de CPU de 37–41%; tempo de resposta
  degradou de ~0,3–0,4s pra até ~2,8s (quase 10x) na segunda rodada.
  **DeskComm CRM não foi afetado** (200 em 0,58s logo após o burst).
- **Recomendação (não aplicada)**: revisar limites de CPU/memória do
  `docker-compose` para `mariaflor-web`/`mariaflor-db` e rodar um teste de
  carga mais realista antes do corte definitivo.

## 5. Correções já aplicadas nesta homologação

1. **502 no homolog**: containers ausentes (não travados) — resolvido com
   `docker compose up -d` dos dois serviços faltantes.
2. **Sequência dessincronizada** pós-migração — corrigida.
3. **Login admin completamente quebrado no self-host** (bug real
   pré-existente, não introduzido pela migração): `src/proxy.ts` usava a
   URL pública do Supabase em vez de `supabaseServerUrl()` — toda checagem
   de sessão do `/admin/*` era bloqueada pelo próprio allowlist de IP do
   Caddy. Corrigido, implantado, validado com dois logins independentes.

## 6. Backup, deploy e acesso à VPS

- **Acesso SSH à VPS parou de responder durante esta sessão** — tentativas
  no IP usado em etapas anteriores (`177.155.229.105`) deram "connection
  timed out"; um IP alternativo encontrado localmente
  (`187.53.121.88`) aceitou a conexão mas pediu senha (sem chave
  configurada) — não prosseguido, por não ser apropriado inserir senha de
  servidor nesta sessão. **Isso é um bloqueio real** para: confirmar a
  causa exata do bug de upload de imagem, limpar a conta de teste
  descartável ainda ativa, rodar o script do Realtime (que de qualquer
  forma só o usuário pode executar como root), e qualquer trabalho de
  backup/restore/CI que dependa de acesso à VPS.
- **Backup externo criptografado, teste de restore e GitHub Actions**:
  não iniciados nesta sessão — dependem do acesso SSH acima ser
  restabelecido.

## 7. Plano de corte definitivo

**Não executado**, conforme instrução explícita. Ainda não iniciado nesta
sessão (dependia de SSH/acesso root, que parou de responder, e dos itens
pendentes acima). Quando retomado, precisa cobrir, nesta ordem:

1. Corrigir o bug de upload de imagem (§3) — bloqueante.
2. Executar e validar o fix do Realtime (§2).
3. Validar Pixel/CAPI/catálogo com rebuild de teste (§3).
4. Validar OTP do Master com inbox real (§3).
5. Sincronizar incrementalmente tudo que mudou na Cloud desde o corte de
   dados inicial (`docs/vps-migration-data-cutover.md` — pontos de corte
   por tabela "viva": `analytics_events`, `shared_selections`, novos
   produtos/clientes/imagens cadastrados na Cloud depois do corte).
6. Finalizar e testar backup+restore+CI/CD (§6).
7. Preparar config de produção (DNS, HTTPS, env vars, monitoramento,
   rollback) — sem executar a troca.
8. Só então, com aprovação explícita, executar o corte real.

## 8. Pendências reais (próxima ação do usuário)

1. **Restabelecer acesso SSH à VPS** (confirmar IP/porta corretos e
   autenticação por chave) — bloqueia o restante do trabalho com root.
2. **Executar como root** o script do Realtime
   (`infra/mariaflor-vps/fix-realtime-caddy.sh`).
3. **Investigar e corrigir** o bug de upload de imagem (precisa SSH/logs
   do `storage-api`).
4. **Limpar** a conta de teste descartável `qa-homolog-admin-test2@example.invalid`
   (ativa, role `master`, sem UI própria para remover — precisa da API
   admin do GoTrue ou acesso direto ao banco).
5. **Disponibilizar** um Meta Pixel ID de teste + Test Event Code para
   validar Pixel/CAPI/dedup sem risco de evento real.
6. **Confirmar** o acesso ao e-mail master para validar o fluxo de OTP.

---

Documentação técnica detalhada: [`docs/vps-migration-data-cutover.md`](vps-migration-data-cutover.md).
