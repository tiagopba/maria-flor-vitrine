import type { Metadata } from "next";
import { Mail } from "lucide-react";
import { getInstitutionalInfo } from "@/lib/site-settings/institutional";

export const metadata: Metadata = {
  title: "Termos de Uso",
  description: "Regras de uso da Vitrine Online da Maria Flor.",
  alternates: { canonical: "/termos-de-uso" },
};

export const dynamic = "force-dynamic";

export default async function TermosDeUsoPage() {
  const info = await getInstitutionalInfo();

  const contactEmail = info.publicContactEmail ?? info.privacyContactEmail;
  const hasAnyContact = Boolean(contactEmail || info.phone || info.whatsapp);

  return (
    <main className="mx-auto w-full max-w-2xl flex-1 px-4 py-10 sm:px-6">
      <h1 className="font-display text-2xl text-text sm:text-3xl">Termos de Uso</h1>
      <p className="mt-1 text-xs text-text-muted">Última atualização: dezembro de 2026</p>

      <div className="mt-8 flex flex-col gap-6 text-sm leading-relaxed text-text">
        <section>
          <h2 className="font-display text-lg text-text">Sobre este site</h2>
          <p className="mt-2">
            Esta é a Vitrine Online da Maria Flor ({info.legalName ?? "EC DOS SANTOS - ME"}
            {info.cnpj ? `, CNPJ ${info.cnpj}` : ""}), um catálogo para você conhecer nossas peças,
            favoritar o que gostar e iniciar uma conversa com a gente. Não há finalização de compra
            nem pagamento dentro do site — a Vitrine é uma vitrine, não um carrinho de checkout.
          </p>
        </section>

        <section>
          <h2 className="font-display text-lg text-text">Como funciona a compra</h2>
          <p className="mt-2">
            A compra é sempre combinada diretamente com uma de nossas vendedoras ou pelo nosso
            número oficial de WhatsApp Business, fora da Vitrine. Preços, disponibilidade e
            condições de pagamento são confirmados nessa conversa antes de qualquer cobrança.
          </p>
        </section>

        <section>
          <h2 className="font-display text-lg text-text">Atendimento por inteligência artificial</h2>
          <p className="mt-2">
            No nosso número oficial de WhatsApp, as primeiras mensagens podem ser respondidas por
            um assistente de inteligência artificial. Você pode pedir atendimento humano a
            qualquer momento da conversa. Mais detalhes sobre como isso funciona e como tratamos
            seus dados estão na nossa{" "}
            <a href="/politica-de-privacidade" className="underline hover:text-primary">
              Política de Privacidade
            </a>
            .
          </p>
        </section>

        <section>
          <h2 className="font-display text-lg text-text">Propriedade intelectual</h2>
          <p className="mt-2">
            As fotos, textos, logotipo e identidade visual da Maria Flor são de nossa propriedade
            ou usados com autorização. Não é permitido copiar, reproduzir ou usar esse conteúdo
            para fins comerciais sem autorização prévia.
          </p>
        </section>

        <section>
          <h2 className="font-display text-lg text-text">Uso adequado do site</h2>
          <p className="mt-2">
            Não é permitido usar a Vitrine para fins ilícitos, tentar acessar áreas restritas
            (como o painel administrativo) sem autorização, ou interferir no funcionamento normal
            do site.
          </p>
        </section>

        <section>
          <h2 className="font-display text-lg text-text">Disponibilidade do site</h2>
          <p className="mt-2">
            Fazemos o possível para manter a Vitrine sempre no ar, mas podemos passar por
            manutenções ou instabilidades pontuais. Não garantimos disponibilidade contínua e
            ininterrupta.
          </p>
        </section>

        <section>
          <h2 className="font-display text-lg text-text">Alterações nestes termos</h2>
          <p className="mt-2">
            Podemos atualizar estes Termos de Uso de tempos em tempos para refletir mudanças no
            site ou na forma como atendemos nossas clientes. A data da última atualização fica
            sempre visível no topo desta página.
          </p>
        </section>

        <section>
          <h2 className="font-display text-lg text-text">Lei aplicável e foro</h2>
          <p className="mt-2">
            Estes Termos são regidos pelas leis brasileiras. Fica eleito o foro da comarca de{" "}
            {info.city ?? "Paranaíba"}
            {info.state ? `/${info.state}` : "/MS"}, sem prejuízo do direito de a consumidora
            optar por ajuizar eventual ação no foro do seu próprio domicílio, conforme assegura o
            Código de Defesa do Consumidor (art. 101, I, da Lei nº 8.078/1990).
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
