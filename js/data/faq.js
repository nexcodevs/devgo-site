// @ts-check
/**
 * Perguntas frequentes da home. Fonte única: alimentam tanto o acordeão
 * visível (build/renderers.mjs) quanto os dados estruturados FAQPage
 * (build/build.mjs). Respostas em texto puro — servem ao acordeão, aos
 * leitores de tela e ao schema sem markup.
 *
 * Regra de conteúdo: só afirmar o que já está publicado em outra seção do
 * site (soluções, números, garantias, global e os próximos passos do
 * contato). Nada de preço, prazo ou promessa que não apareça no site.
 */

/** @typedef {{ q: string, a: string }} FaqItem */

/** @type {FaqItem[]} */
export const FAQ = [
  {
    q: 'Como funciona a alocação de profissionais?',
    a: 'Profissionais de tecnologia entram no seu time em regime full-time e 100% dedicados, com a sua rotina, as suas ferramentas e a sua gestão. A Devgo cuida da busca, do contrato e do acompanhamento, e a cobrança é mensal por profissional.',
  },
  {
    q: 'Quais perfis a Devgo aloca?',
    a: 'Devs front-end, back-end, full-stack e mobile, QA, DevOps, dados e UX/UI, além da camada de gestão: arquitetos, tech leads, product managers e product owners.',
  },
  {
    q: 'E se o profissional não der certo?',
    a: 'A substituição é garantida. Se precisar trocar, a reposição sai em até 40 dias — e um agente Devgo acompanha cada alocação do onboarding ao dia a dia, sinalizando cedo quando algo não está fluindo.',
  },
  {
    q: 'Quanto tempo leva para começar?',
    a: 'Depois que você envia o contato, um especialista de verdade responde e faz um deep dive de 30 minutos sobre stack, cultura, senioridade e urgência. Em seguida chegam os primeiros perfis: uma shortlist ranqueada por IA e validada pelo nosso time.',
  },
  {
    q: 'Como a Devgo encontra os profissionais?',
    a: 'O match parte de uma base com mais de 8 mil talentos e é feito por IA, validado por pessoas em técnica, cultura e fit. São cerca de 12 candidatos avaliados por vaga, com 82% das indicações aprovadas pelos clientes.',
  },
  {
    q: 'Dá para montar um time que trabalhe no nosso fuso?',
    a: 'Sim. A Devgo monta times com profissionais da América Latina, com horas de trabalho em comum com os EUA e a Europa, remoto ou híbrido. O idioma — português, inglês ou espanhol — é avaliado na entrevista, e tudo fica em um contrato e uma fatura.',
  },
  {
    q: 'Quais são os modelos de contratação?',
    a: 'Quatro: alocação de profissionais (cobrança mensal por profissional), Squad as a Service (time completo, cobrança pela capacidade do squad), liderança sob demanda (arquitetos, tech leads, PMs e POs) e hunting tech (recrutamento para contratação efetiva, com fee por contratação).',
  },
];
