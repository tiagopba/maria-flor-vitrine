import type { Metadata } from "next";
import { Mail } from "lucide-react";
import { getInstitutionalInfo } from "@/lib/site-settings/institutional";

export const metadata: Metadata = {
  title: "Exclusão de Dados",
  description: "Como pedir a exclusão dos seus dados pessoais na Maria Flor.",
  alternates: { canonical: "/exclusao-de-dados" },
};

export const dynamic = "force-dynamic";

export default async function ExclusaoDeDadosPage() {
  const info = await getInstitutionalInfo();

  const contactEmail = info.privacyContactEmail ?? info.publicContactEmail;
  const hasAnyContact = Boolean(contactEmail || info.phone || info.whatsapp);

  return (
    <main className="mx-auto w-full max-w-2xl flex-1 px-4 py-10 sm:px-6">
      <h1 className="font-display text-2xl text-text sm:text-3xl">Exclusão de Dados</h1>
      <p className="mt-1 text-xs text-text-muted">
        Instruções para solicitar a exclusão dos seus dados pessoais
      </p>

      <div className="mt-8 flex flex-col gap-6 text-sm leading-relaxed text-text">
        <section>
          <h2 className="font-display text-lg text-text">O que esta página explica</h2>
          <p className="mt-2">
            Como pedir a exclusão dos seus dados pessoais tratados pela Maria Flor — inclusive os
            dados de conversa e contato tratados através da integração oficial do WhatsApp
            Business (API da Meta) e do nosso sistema de atendimento (DeskComm, com apoio de
            inteligência artificial da OpenAI). Veja detalhes de como esses dados são usados na
            nossa{" "}
            <a href="/politica-de-privacidade" className="underline hover:text-primary">
              Política de Privacidade
            </a>
            .
          </p>
        </section>

        <section>
          <h2 className="font-display text-lg text-text">Quais dados podem ser excluídos</h2>
          <p className="mt-2">
            Nome e e-mail do cadastro no Grupo de Ofertas; histórico de mensagens e dados de
            contato (nome, número de telefone) do atendimento pelo WhatsApp, seja ele feito por
            uma pessoa da nossa equipe ou pelo assistente de inteligência artificial.
          </p>
        </section>

        <section>
          <h2 className="font-display text-lg text-text">Como pedir a exclusão</h2>
          <p className="mt-2">
            Envie uma mensagem pelo WhatsApp{info.whatsapp ? ` (${info.whatsapp})` : ""}
            {contactEmail ? (
              <>
                {" "}
                ou um e-mail para{" "}
                <a href={`mailto:${contactEmail}`} className="underline hover:text-primary">
                  {contactEmail}
                </a>
              </>
            ) : null}{" "}
            com o pedido &ldquo;quero excluir meus dados&rdquo;, informando o nome e o número de
            telefone usados no seu contato com a gente. Isso nos ajuda a confirmar que é você quem
            está pedindo, antes de mexer em qualquer dado.
          </p>
        </section>

        <section>
          <h2 className="font-display text-lg text-text">Como processamos seu pedido</h2>
          <p className="mt-2">
            Depois de recebido, o pedido passa por três etapas: (1) verificamos sua identidade,
            conferindo os dados informados com o cadastro em nossos sistemas; (2) analisamos o
            pedido, verificando se há alguma exceção legal que exija a manutenção de parte dos
            dados (veja a seção abaixo); e (3) confirmamos a conclusão diretamente com você, pelo
            mesmo canal usado no pedido, informando o que foi excluído e o que eventualmente
            precisou ser mantido e por quê. Nosso compromisso operacional é concluir essas três
            etapas em até 15 dias úteis — esse é um prazo de atendimento que adotamos, e não um
            prazo fixado pela LGPD para exclusão.
          </p>
          <p className="mt-2 text-text-muted">
            Importante: esse prazo de atendimento é diferente do prazo legal para pedidos de{" "}
            <em>confirmação ou acesso</em> aos seus dados, que a LGPD fixa em até 15 dias corridos
            (art. 19, II) — ver nossa{" "}
            <a href="/politica-de-privacidade" className="underline hover:text-primary">
              Política de Privacidade
            </a>
            .
          </p>
        </section>

        <section>
          <h2 className="font-display text-lg text-text">
            Dados que podem ser mantidos mesmo após o pedido
          </h2>
          <p className="mt-2">
            A LGPD (art. 16) permite — e em alguns casos exige — que certos dados sejam mantidos
            mesmo depois de um pedido de exclusão. Na prática, isso vale principalmente para
            registros de vendas já concluídas (notas fiscais e documentos equivalentes), que
            precisamos guardar pelo prazo exigido pela legislação tributária e civil aplicável
            (cumprimento de obrigação legal, art. 16, I, da LGPD), e para cópias de segurança
            (backups), que seguem o ciclo de rotação dos nossos fornecedores de tecnologia e podem
            levar algum tempo a mais para refletir uma exclusão.
          </p>
        </section>

        <section>
          <h2 className="font-display text-lg text-text">Contato</h2>
          {hasAnyContact ? (
            <div className="mt-2 flex flex-col gap-1">
              {contactEmail && (
                <p className="flex items-center gap-1.5">
                  <Mail className="h-4 w-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                  E-mail:{" "}
                  <a href={`mailto:${contactEmail}`} className="underline hover:text-primary">
                    {contactEmail}
                  </a>
                </p>
              )}
              {info.whatsapp && <p>WhatsApp: {info.whatsapp}</p>}
              {info.phone && <p>Telefone: {info.phone}</p>}
            </div>
          ) : (
            <p className="mt-2 text-text-muted">
              Nossos canais de contato estarão disponíveis nesta página em breve.
            </p>
          )}
        </section>
      </div>
    </main>
  );
}
