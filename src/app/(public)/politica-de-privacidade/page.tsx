import type { Metadata } from "next";
import { Mail } from "lucide-react";
import { getInstitutionalInfo, getPrivacyPolicyVersion } from "@/lib/site-settings/institutional";
import { EMAIL_OTP_LENGTH } from "@/lib/leads/otp-constants";

export const metadata: Metadata = {
  title: "Política de Privacidade",
  description: "Como a Maria Flor coleta, usa e protege os seus dados.",
  alternates: { canonical: "/politica-de-privacidade" },
};

export const dynamic = "force-dynamic";

// Antes, essa página era intencionalmente sem link no rodapé/menu (só
// alcançada pelo consentimento do formulário de Ofertas). Agora também tem
// link fixo no rodapé — exigência do App Review da Meta para o canal
// oficial do WhatsApp (precisa ser pública e fácil de achar).
export default async function PoliticaDePrivacidadePage() {
  const [info, version] = await Promise.all([getInstitutionalInfo(), getPrivacyPolicyVersion()]);

  // Ordem de fallback pedida: e-mail de privacidade -> e-mail de
  // atendimento -> telefone/WhatsApp institucional -> nada (sem inventar
  // contato). Nunca usa o remetente do OTP — email-otp.ts nem sabe que
  // essa página existe.
  const privacyEmail = info.privacyContactEmail ?? info.publicContactEmail;
  const hasAnyContact = Boolean(privacyEmail || info.phone || info.whatsapp);

  return (
    <main className="mx-auto w-full max-w-2xl flex-1 px-4 py-10 sm:px-6">
      <h1 className="font-display text-2xl text-text sm:text-3xl">Política de Privacidade</h1>
      <p className="mt-1 text-xs text-text-muted">Versão {version}</p>

      <div className="mt-8 flex flex-col gap-6 text-sm leading-relaxed text-text">
        <section>
          <h2 className="font-display text-lg text-text">Quais dados coletamos</h2>
          <p className="mt-2">
            Coletamos os dados que você mesma nos informa — como nome e e-mail ao se cadastrar no
            nosso Grupo de Ofertas — e alguns dados de navegação anônimos, como páginas visitadas
            e produtos favoritados, para entender melhor o que você gosta.
          </p>
        </section>

        <section>
          <h2 className="font-display text-lg text-text">Para que usamos</h2>
          <p className="mt-2">
            Usamos o e-mail cadastrado no Grupo de Ofertas para falar com você sobre novidades e
            promoções, e para melhorar a experiência da nossa Vitrine Online. Só enviamos
            comunicações de marketing para quem autoriza expressamente, marcando o campo de
            consentimento no formulário.
          </p>
        </section>

        <section>
          <h2 className="font-display text-lg text-text">Confirmação de e-mail</h2>
          <p className="mt-2">
            Para garantir que o e-mail informado é realmente seu, enviamos um código de {EMAIL_OTP_LENGTH}{" "}
            dígitos antes de concluir seu cadastro no Grupo de Ofertas. Esse código expira em
            poucos minutos e nunca é compartilhado com terceiros.
          </p>
        </section>

        <section>
          <h2 className="font-display text-lg text-text">WhatsApp</h2>
          <p className="mt-2">
            Ao favoritar peças e enviar sua seleção, você escolhe conversar com uma das nossas
            vendedoras pelo WhatsApp — essa conversa acontece diretamente com ela, fora da nossa
            Vitrine, e é independente do cadastro no Grupo de Ofertas (que hoje pede só nome e
            e-mail). Também temos um número oficial de WhatsApp Business (API oficial da Meta),
            onde o primeiro atendimento pode ser feito por um assistente de inteligência
            artificial — veja a seção abaixo.
          </p>
        </section>

        <section>
          <h2 className="font-display text-lg text-text">Atendimento automatizado por inteligência artificial</h2>
          <p className="mt-2">
            No nosso número oficial de WhatsApp, as mensagens podem ser respondidas por um
            assistente de inteligência artificial, que lê o conteúdo da conversa para entender sua
            dúvida (sobre peças, preços, disponibilidade etc.) e responder. Esse atendimento é
            operado através do DeskComm, sistema de CRM que a Maria Flor usa para organizar
            conversas e vendas, que por sua vez usa a tecnologia de inteligência artificial da
            OpenAI para gerar as respostas. Você pode pedir para falar com uma pessoa da nossa
            equipe a qualquer momento da conversa.
          </p>
        </section>

        <section>
          <h2 className="font-display text-lg text-text">Com quem compartilhamos seus dados</h2>
          <p className="mt-2">
            Não vendemos seus dados pessoais. Compartilhamos o estritamente necessário com: (i){" "}
            <strong>Meta/WhatsApp</strong>, como provedora do canal oficial de mensagens; (ii){" "}
            <strong>DeskComm</strong>, como operador do nosso CRM, responsável por armazenar e
            organizar as conversas e dados de atendimento em nosso nome; (iii) <strong>OpenAI</strong>,
            como fornecedora da tecnologia de inteligência artificial usada para interpretar e
            responder mensagens no canal oficial; e (iv) órgãos públicos, quando exigido por lei.
          </p>
        </section>

        <section>
          <h2 className="font-display text-lg text-text">Por quanto tempo guardamos seus dados</h2>
          <p className="mt-2">
            Guardamos os dados de cadastro e de atendimento (incluindo conversas de WhatsApp)
            enquanto você for nossa cliente ativa ou até você pedir a exclusão, como explicado na
            nossa{" "}
            <a href="/exclusao-de-dados" className="underline hover:text-primary">
              página de Exclusão de Dados
            </a>
            . Registros de vendas já concluídas (como notas fiscais) podem ser mantidos por mais
            tempo mesmo após um pedido de exclusão, pelo prazo exigido pela legislação tributária e
            civil aplicável — isso é uma exceção prevista na própria LGPD (art. 16, inciso I).
            Cópias de segurança (backups) seguem o próprio ciclo de rotação dos nossos
            fornecedores de tecnologia e podem levar algum tempo a mais para refletir uma
            exclusão.
          </p>
        </section>

        <section>
          <h2 className="font-display text-lg text-text">Analytics e cookies</h2>
          <p className="mt-2">
            Usamos um identificador anônimo de sessão (sem dado pessoal) para entender como as
            clientes navegam pela Vitrine — quais produtos são mais vistos, favoritados e
            perguntados — e assim melhorar nosso catálogo e atendimento. Não usamos cookies de
            rastreamento de terceiros hoje.
          </p>
        </section>

        <section>
          <h2 className="font-display text-lg text-text">Marketing e campanhas futuras</h2>
          <p className="mt-2">
            Se você autorizar, seus dados de contato podem futuramente ser usados em campanhas de
            marketing (por exemplo, anúncios direcionados a quem já é nossa cliente), sempre
            respeitando o seu consentimento e a legislação aplicável. Você pode revogar essa
            autorização a qualquer momento pelo contato abaixo.
          </p>
        </section>

        <section>
          <h2 className="font-display text-lg text-text">Seus direitos</h2>
          <p className="mt-2">
            A LGPD garante que você pode confirmar se tratamos seus dados, acessá-los, corrigi-los
            ou pedir a eliminação deles, a qualquer momento e sem custo, usando um dos contatos
            abaixo. Pedidos de confirmação/acesso aos dados são respondidos em até 15 dias
            corridos (art. 19, II, da LGPD); já pedidos de exclusão seguem o processo descrito na
            nossa{" "}
            <a href="/exclusao-de-dados" className="underline hover:text-primary">
              página de Exclusão de Dados
            </a>
            .
          </p>
        </section>

        <section>
          <h2 className="font-display text-lg text-text">Proteção dos dados</h2>
          <p className="mt-2">
            Seus dados ficam armazenados em um banco de dados protegido, acessível apenas pela
            equipe da Maria Flor responsável pelo atendimento e pela gestão do catálogo.
          </p>
        </section>

        <section>
          <h2 className="font-display text-lg text-text">Contato</h2>
          {hasAnyContact ? (
            <div className="mt-2 flex flex-col gap-1">
              <p>Dúvidas sobre esta política ou sobre seus dados? Fale com a gente:</p>
              {privacyEmail && (
                <p className="flex items-center gap-1.5">
                  <Mail className="h-4 w-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                  E-mail:{" "}
                  <a href={`mailto:${privacyEmail}`} className="underline hover:text-primary">
                    {privacyEmail}
                  </a>
                </p>
              )}
              {info.whatsapp && <p>WhatsApp: {info.whatsapp}</p>}
              {info.phone && <p>Telefone: {info.phone}</p>}
              {(info.legalName || info.cnpj) && (
                <p className="text-text-muted">
                  {info.legalName ? info.legalName : ""}
                  {info.cnpj ? ` (CNPJ ${info.cnpj})` : ""}
                </p>
              )}
            </div>
          ) : (
            <p className="mt-2 text-text-muted">
              Nossos canais de contato para dúvidas sobre privacidade estarão disponíveis nesta
              página em breve.
            </p>
          )}
        </section>
      </div>
    </main>
  );
}
