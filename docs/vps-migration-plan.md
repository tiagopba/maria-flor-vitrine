# Plano técnico — migração da Vitrine Maria Flor para a VPS (Fase 2)

Documento de planejamento. Nada neste documento foi aplicado — nenhum
arquivo de produção, DNS, banco ou container existente foi alterado para
produzi-lo. Arquivos propostos (não instalados, não wireados a nada) ficam
em [`infra/mariaflor-vps/`](../infra/mariaflor-vps/).

## 0. Decisão e escopo (confirmados pelo usuário)

- Migra **só** a Vitrine Maria Flor. DeskComm continua como está, para
  testes graduais, sem upgrade de VPS agora.
- Supabase **self-hosted, exclusivo da vitrine** — nunca compartilhar
  banco, Auth, JWT, service keys, Storage ou volumes com o DeskComm.
- Só é compartilhável: Docker (engine do host) e Caddy (reverse proxy do
  host) — tudo o resto do stack Maria Flor é isolado.
- Não migra Speed Motors nem o sistema de gestão.

## 1. Infraestrutura real da VPS (auditada pelo usuário)

| Recurso | Total | Em uso | Disponível |
|---|---|---|---|
| RAM | 7,8 GiB | 3,1 GiB (18 containers do DeskComm, ~2,83 GiB) | 4,7 GiB |
| Disco | 96 GB | — | 77 GB |
| CPU | 2 vCPUs AMD EPYC 9355P | load avg 0.24/0.23/0.26 (ociosa) | — |
| SWAP | nenhum ainda | — | — |

Existente: DeskComm CRM 1.115.0, WAHA, Redis, Caddy (80/443), Supabase
completo exclusivo do DeskComm (Postgres 17.6.1.136, gateway em
`127.0.0.1:8000`), Ubuntu 24.04.5 LTS com 19 atualizações e reboot
pendentes.

## 2. Escala real do que será migrado (consultado na Fase 1, read-only)

- Banco: 119 MB. Storage: 4,4 GB (2.566 imagens, bucket `products`).
- 38 `auth.users`, 45 `customers`, 50 `fulfillment_records`.
- 35 tabelas, 78 policies RLS, 17 funções `SECURITY DEFINER`, 16 triggers,
  51 migrations, 4 buckets (`products`, `categories`, institucional,
  `fulfillment-documents` privado).
- Extensões: `pgcrypto`, `pg_trgm` — nenhuma exclusiva de serviço
  gerenciado.

## 3. Stack Supabase self-hosted — o que entra e o que sai

| Serviço | Decisão | Por quê |
|---|---|---|
| Postgres | **Mantém** | óbvio — é o banco |
| Auth (GoTrue) | **Mantém** | login do painel (3 fluxos — ver §3.1) |
| PostgREST | **Mantém** | é o que `@supabase/supabase-js` usa por baixo |
| Storage API | **Mantém** | 4 buckets, feed Meta e documentos privados dependem disso |
| **Realtime** | **Mantém** — CORREÇÃO à Fase 1 | a Fase 1 disse "não usado"; confirmado agora que o painel admin usa Presence em tempo real (visitantes online — `RealtimeVisitorsCard.tsx`, `SitePresenceTracker.tsx`, canal `site-presence-v1`). Cortar isso quebraria essa funcionalidade. |
| Kong (API Gateway) | **Corta** | o app só precisa de 4 prefixos de rota fixos (`/auth/v1`, `/rest/v1`, `/storage/v1`, `/realtime/v1`) sob um único domínio — o Caddy que já existe no host faz esse roteamento direto, sem precisar de outro container (ver `Caddyfile.mariaflor.snippet`) |
| imgproxy | **Corta** | a otimização de imagem já é feita pelo Next.js (`sharp`) no container da vitrine — manter os dois seria duplicar trabalho e RAM |
| Studio | **Corta** (nesta fase) | é conveniência de administração, não dependência do app; se quiser depois, sobe isolado e só quando precisar, nunca exposto publicamente |
| Edge Functions / pg_meta | **Corta** | confirmado no código: nenhuma Edge Function existe, nenhum webhook configurado |

### 3.1 Auth — 3 fluxos, não só senha (achado da verificação)

- Admin: `signInWithPassword`.
- Master: `signInWithOtp` (e-mail, passwordless).
- Verificação de e-mail de lead: `signInWithOtp` (e-mail).

**SMTP real é obrigatório** no GoTrue self-hosted (não é só "bom ter") —
sem isso, os dois fluxos de OTP por e-mail ficam fora do ar. Preciso que
você confirme qual provedor/credenciais de SMTP a Supabase Cloud usa hoje
(é configuração do painel, não está no código — eu não tenho e não devo
adivinhar isso), ou que decida um novo provedor transacional antes da
implementação. Isso é uma decisão sua, não algo que resolvo por conta
própria.

## 4. Arquivos propostos

- [`infra/mariaflor-vps/docker-compose.yml`](../infra/mariaflor-vps/docker-compose.yml) — projeto `mariaflor` completo (db, auth, rest, storage, realtime, web), rede e volumes isolados do DeskComm, `healthcheck` e `restart: unless-stopped` em todos, limites de CPU/RAM por serviço.
- [`infra/mariaflor-vps/Dockerfile.web`](../infra/mariaflor-vps/Dockerfile.web) — build multi-stage do Next.js standalone com `sharp`.
- [`infra/mariaflor-vps/.env.mariaflor.example`](../infra/mariaflor-vps/.env.mariaflor.example) — modelo de variáveis (sem valores reais).
- [`infra/mariaflor-vps/Caddyfile.mariaflor.snippet`](../infra/mariaflor-vps/Caddyfile.mariaflor.snippet) — trecho a ADICIONAR ao Caddyfile real do host (não substitui nada do DeskComm).
- [`infra/mariaflor-vps/github-workflows-proposed/deploy-mariaflor-vps.yml`](../infra/mariaflor-vps/github-workflows-proposed/deploy-mariaflor-vps.yml) — pipeline de build+deploy. **Guardado fora de `.github/workflows/` de propósito** — só vira ativo se/quando você decidir movê-lo pra lá e configurar os secrets.

Todas as versões de imagem nesses arquivos são **placeholders a confirmar**
contra o repositório oficial `supabase/supabase` no momento da
implementação — não foram validadas contra nenhum registry agora.

## 5. Orçamento de recursos (dimensionamento)

Limites propostos por serviço (tetos, não reserva fixa):

| Serviço | RAM (limite) | CPU (limite) |
|---|---|---|
| db (Postgres) | 768 MB | 1.0 |
| auth (GoTrue) | 192 MB | 0.5 |
| rest (PostgREST) | 192 MB | 0.5 |
| storage | 320 MB | 0.5 |
| realtime | 256 MB | 0.5 |
| web (Next.js) | 768 MB | 1.0 |
| **Total (teto)** | **~2,5 GiB** | **4.0** (ceiling — ver nota) |

- RAM: 2,5 GiB de teto cabe com folga nos 4,7 GiB disponíveis hoje; uso
  real no dia a dia (banco de 119 MB, 38 usuários, tráfego de loja pequena)
  deve ficar bem abaixo disso — próximo de 1–1,2 GiB em regime normal. Isso
  deixa ~2 GiB de headroom real além do teto, antes mesmo do SWAP.
- CPU: a soma dos limites (4.0) passa das 2 vCPUs físicas — isso é normal
  e intencional (tetos, não reservas: nenhum serviço fica preso a uma
  fração fixa se os outros estão ociosos). Com load average atual em
  ~0,25, há sobra real; monitorar depois do primeiro deploy e, se houver
  disputa real com o DeskComm, priorizar a vitrine via `cpu_shares` (pedido
  explícito do usuário: vitrine é prioridade de produção).
- **Nota técnica a validar**: `deploy.resources.limits` no `docker-compose.yml` só é respeitado fora do modo Swarm a partir de versões recentes do Docker Compose v2 — confirmar a versão instalada na VPS antes de confiar nisso; se for antiga, trocar para `mem_limit`/`cpus` (sintaxe legada, mesmo efeito).
- Disco: Storage (4,4 GB) + banco (119 MB) + imagens Docker (~1–2 GB) +
  SWAP (4 GB, item 7) ≈ 10 GB novos, dentro dos 77 GB livres — sobra ~67 GB.

## 6. SWAP (item 7)

Adicionar 4 GB de swapfile (`/swapfile`, `fstab`), `vm.swappiness=10` (swap
como rede de segurança contra picos, não como memória primária — a RAM
disponível já cobre o uso normal). Monitorar `free -m` e uso de swap depois
do primeiro deploy; swap usado de forma contínua (não só em picos) é sinal
de que os limites de RAM por serviço precisam subir, não que o swap está
"funcionando bem".

## 7. Integração com o Caddy existente (item 4)

1. Copiar o Caddyfile **real** da VPS antes de editar (não assumir que o
   snippet proposto é a única configuração existente).
2. Confirmar que `db.modamariaflor.com.br`, `homolog-mariaflor.*` e as
   portas usadas pelos containers `mariaflor-*` não colidem com nada do
   DeskComm.
3. Conectar o container do Caddy à rede `mariaflor_net` (ou os containers
   `mariaflor-*` à rede do Caddy) — **pendência a resolver na
   implementação**, não assumida pronta aqui: `docker network connect
   mariaflor_net <container-do-caddy>`, ou declarar `mariaflor_net` como
   `external: true` apontando para a rede que o Caddy já usa, dependendo de
   como o Caddy do DeskComm está hoje configurado.
4. `caddy reload` (nunca restart) para aplicar sem derrubar o CRM.

## 8. Migração de dados — por que "pg_dump comum" não basta (item 8)

Confirmado nesta própria conversa (Fase 1): a conexão usada pela Supabase
CLI contra o projeto Cloud é uma role com privilégios restritos — isso já
nos impediu antes de ler `information_schema.routines` corretamente.
**O mesmo problema vai acontecer com um `pg_dump` ingênuo**: roles do
Postgres (`anon`, `authenticated`, `service_role`, `authenticator`,
`supabase_admin`, `supabase_auth_admin`, `supabase_storage_admin`) são
objetos de **cluster**, não do banco — `pg_dump` de um banco não as inclui,
e a conexão da Cloud provavelmente não te dá visibilidade/privilégio para
extraí-las de qualquer forma.

**Sequência correta**, a validar numa sandbox local antes de tocar a VPS:

1. Subir o `docker-compose.yml` proposto **vazio** (sem restaurar nada) —
   as imagens oficiais do Supabase já criam as roles, schemas (`auth`,
   `storage`, `_realtime`) e grants corretos na primeira inicialização.
2. Rodar as 51 migrations do repo (`supabase/migrations/`) contra esse
   banco vazio — elas já são a fonte da verdade do schema `public`.
3. Exportar **dados** (não schema) das tabelas de `public`, `auth.users` e
   `storage.buckets`/`storage.objects` da Cloud (`supabase db dump
   --data-only` ou `COPY` por tabela via `supabase db query --remote`) e
   importar nesse banco já com schema/roles corretos.
4. **Validar hashes de senha**: `auth.users.encrypted_password` usa bcrypt
   — GoTrue self-hosted deveria aceitar o mesmo hash, mas isso precisa de
   um teste real de login antes de confiar (não assumir).
5. Arquivos do Storage: a Cloud não dá acesso a arquivo bruto em disco —
   baixar cada objeto via API (service role) e subir pelo Storage API
   self-hosted, preservando `bucket`/`path` exatos (é o que mantém as URLs
   funcionando — ver §9).

Isso tudo é trabalho da **Fase 3 (implementação)**, não deste documento —
aqui só fica registrada a sequência e o risco, para orçar o esforço
corretamente.

## 9. URLs antigas do Supabase (item 9)

Achado bom: **nenhuma URL absoluta é gravada no banco**. O feed do
catálogo Meta e todo lugar que mostra imagem montam a URL em tempo de
leitura a partir de `NEXT_PUBLIC_SUPABASE_URL` + `storage_path` relativo
(`src/lib/images/url.ts`). Migrar o Storage = trocar essa env var — **zero
reescrita de dado**, desde que o Storage API self-hosted sirva no mesmo
padrão `/storage/v1/object/public/{bucket}/{path}` (padrão oficial do
self-host, não é customização).

Documentos privados de Faturamento e Envios continuam servidos por rota
própria do servidor (nunca URL pública) — não deveria ter nada para
substituir aí além da env var de conexão com o Storage.

## 10. Funcionalidades a preservar — mapeamento de dependência real

| Funcionalidade | Depende de Supabase? | Observação |
|---|---|---|
| Painel admin / login | Sim (Auth) | 3 fluxos — ver §3.1 |
| Produtos/categorias | Sim (DB + Storage) | — |
| Favoritos | **Não** | 100% `localStorage`, anônimo — nada a migrar |
| "Minha Seleção" (link da vendedora) | Sim (DB — `shared_selections`) | — |
| WhatsApp | **Não** | link client-side (`api.whatsapp.com/send`), sem API própria server-side |
| Pixel / CAPI / dedup | **Não** (chamada direta à Graph API da Meta) | Supabase só registra o evento, não participa da chamada |
| Catálogo Meta | Sim (DB + Storage, via env var — §9) | — |
| SEO | Não (estático/Next.js) | — |
| Faturamento e envios | Sim (DB + Storage privado) | — |
| Presence (visitantes online) | Sim (**Realtime**) | correção à Fase 1 — ver §3 |

## 11. Homologação (item 11)

- `homolog-mariaflor.modamariaflor.com.br`, HTTP Basic Auth no Caddy
  (`caddy hash-password`, senha nova, nunca reaproveitada) + header
  `X-Robots-Tag: noindex, nofollow` + `robots.txt` próprio nesse ambiente.
- Pixel/CAPI em modo "no-op" nesse ambiente (variável de ambiente própria
  desativando o envio real — a decidir na implementação) para nunca sujar
  dados de conversão de produção com testes.
- Banco de homologação = cópia do banco migrado, nunca o de produção.

## 12. CI/CD (item 12)

Ver `deploy-mariaflor-vps.yml` (§4). Build na GitHub Actions (nunca na
VPS), imagem publicada no GHCR, deploy via SSH fazendo `pull` + `up` +
espera de healthcheck + rollback automático para a tag anterior se o
healthcheck não ficar `healthy` em ~60s. Pendência de implementação: o
container `web` precisa de uma rota `/api/health` própria (hoje não
existe — a vitrine roda só na Vercel, que não exige isso); isso é uma
alteração mínima e aditiva de código, fora do escopo deste documento de
planejamento.

## 13. Backup (item 13)

- `pg_dump` (schema+dados) + `rclone sync` dos arquivos de Storage, diário,
  criptografado (`age` ou `gpg`) antes de saír da VPS, enviado a um destino
  externo (S3-compatível/Backblaze B2/Drive via rclone — a escolher).
- Retenção: 7 diários + 4 semanais.
- Teste de restauração mensal, automatizado, dentro de um container
  descartável — nunca contra o banco real.

## 14. Testes de carga (item 14)

Comparar Vercel atual vs. VPS (ambiente de homologação) com uma carga
realista para uma loja pequena (não um teste de estresse de e-commerce
grande) — ex. `k6`/`autocannon` simulando concorrência baixa (5–20 usuários
simultâneos) em: home, página de produto, login admin. Critério: latência
p95 na VPS não pode ficar pior que a da Vercel hoje por uma margem
relevante (a definir um número junto com você antes de rodar).

## 15. Sequência de corte (cutover) e rollback (item 15)

1. Congelar escrita por uma janela curta (ou aceitar um diff incremental
   final) → sincronizar o que mudou desde o último full sync → validar
   contagens (clientes, vendas, pedidos) → trocar DNS (TTL baixo definido
   com antecedência) → monitorar.
2. **Rollback**: Vercel + Supabase Cloud continuam existindo e funcionais
   por uma janela de 7–14 dias após o corte (não cancelar nada antes
   disso, por pedido explícito) — reverter é só voltar o DNS.

## 16. Atualização do Ubuntu (item 16)

Snapshot/backup antes, `apt update && apt upgrade -y`, reboot numa janela
de manutenção autorizada por você, verificação pós-boot de que os 18+
containers do DeskComm **e** os do `mariaflor` voltam saudáveis
(`restart: unless-stopped` já cobre isso, mas confirmar manualmente da
primeira vez).

## 17. Critérios objetivos de aprovação antes da migração oficial (item 17)

- Homologação respondendo sem erro 5xx por ≥ 48h contínuas.
- As 10 funcionalidades da tabela do §10 validadas manualmente em
  homologação.
- Teste de carga dentro do critério definido no §14.
- Um ciclo completo de backup + restauração validado com sucesso.
- Uso de SWAP perto de zero em condição normal (sinal de que os limites de
  RAM do §5 estão corretos, não subdimensionados).
- Login Master e verificação de e-mail de lead (os 2 fluxos de OTP)
  testados de ponta a ponta com o SMTP definitivo.

## 18. Orçamento final estimado após a instalação

- RAM: ~1–1,2 GiB de uso real esperado (teto de 2,5 GiB) sobre 4,7 GiB
  disponíveis hoje → ainda resta margem mesmo sem contar o SWAP novo.
- Disco: ~10 GB novos (Storage + banco + imagens + swapfile) sobre 77 GB
  livres.
- CPU: ociosa hoje (load avg ~0,25/2 vCPUs); tetos somados passam de 2.0
  mas são tetos, não reservas — sem indício de que vá faltar CPU para uma
  loja deste tamanho.
- **Conclusão**: cabe na VPS atual, sem upgrade, exatamente como você
  decidiu — a decisão foi tomada antes do dimensionamento, mas os números
  confirmam que ela é sustentável.

## 19. Riscos e pendências abertas (não decidir nada aqui sem você)

1. **SMTP real** (§3.1) — preciso que você confirme o provedor/credenciais
   atuais ou escolha um novo. Não decido isso por conta própria.
2. **Versões de imagem** nos arquivos propostos são placeholders — precisam
   ser confirmadas contra o repositório oficial do Supabase antes de usar.
3. **Versão major do Postgres** — confirmar `select version();` na Cloud
   antes de fixar a imagem do `db` no compose.
4. **Rede do Caddy** (§7.3) — não sei hoje como a rede Docker do Caddy do
   DeskComm está montada; isso precisa ser olhado ao vivo na VPS antes da
   implementação.
5. **Rota `/api/health`** (§12) — pequena alteração de código ainda não
   feita, necessária para o healthcheck do pipeline.
6. Nenhum destes itens foi decidido ou implementado — todos aguardam sua
   aprovação explícita antes da Fase 3.
