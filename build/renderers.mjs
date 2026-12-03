// Blocos pré-renderizados no build a partir de js/data, para que o conteúdo
// esteja no HTML (buscadores, leitores de tela e visitantes sem JS).

import { FAQ } from '../js/data/faq.js';

const esc = (value) => String(value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const MONTHS = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
/** "2026-09-28" → "28 set 2026" */
const formatDate = (iso) => { const [y, m, d] = iso.split('-').map(Number); return `${d} ${MONTHS[m - 1]} ${y}`; };

/** Artigos do mais recente para o mais antigo. */
const articlesOf = (pages) => pages.filter((p) => p.type === 'article').sort((a, b) => b.date.localeCompare(a.date) || a.title.localeCompare(b.title));

const title = (a) => esc(a.title.replace(/ · Insights Devgo$/, ''));
/** Capa do artigo; `small` usa a versão de 600px. */
/** Ponto de foco da foto (rosto) para os recortes menores que 16:10. */
const focus = (a) => (a.imageFocus ? ` style="object-position:${esc(a.imageFocus)}"` : '');
/** Versões WebP da capa (600 e 1200 px); o .jpg fica só para o og:image. */
const webp = (image) => {
  const base = `/assets/${image.replace(/\.jpg$/, '')}`;
  return { sm: `${base}-sm.webp`, lg: `${base}.webp`, srcset: `${base}-sm.webp 600w, ${base}.webp 1200w` };
};
const cover = (a, small = false, eager = false) => {
  const img = webp(a.image);
  const sizes = small ? '(max-width: 760px) 92vw, 400px' : '(max-width: 1100px) 92vw, 760px';
  return `<img src="${small ? img.sm : img.lg}" srcset="${img.srcset}" sizes="${sizes}" alt="${esc(a.imageAlt)}" width="${small ? 600 : 1200}" height="${small ? 375 : 750}" ${eager ? 'fetchpriority="high"' : 'loading="lazy" decoding="async"'}${focus(a)}>`;
};

const card = (a, featured = false) => `<a class="insight-card" href="${a.path}" data-topic="${esc(a.category)}"${featured ? ' data-featured' : ''}>
          <span class="insight-thumb">${cover(a, true)}</span>
          <span class="insight-meta">${esc(a.category)} · ${esc(a.readingTime)} de leitura</span>
          <h3>${title(a)}</h3>
          <p>${esc(a.summary)}</p>
          <span class="insight-more">Ler artigo <span class="arrow" aria-hidden="true">→</span></span>
        </a>`;

export const RENDERERS = {
  /** Cabeçalho de artigo a partir dos metadados da página. */
  'article-head': ({ meta }) => `<header class="page-hero article-hero theme-dark">
  <div class="wrap">
    <nav class="crumbs" aria-label="Você está em"><a href="/insights">Insights</a><span aria-hidden="true">/</span><span>${esc(meta.category)}</span></nav>
    <h1>${esc(meta.title.replace(/ · Insights Devgo$/, ''))}</h1>
    <p>${esc(meta.summary)}</p>
    <p class="article-byline">Time Devgo · <time datetime="${meta.date}">${formatDate(meta.date)}</time> · ${esc(meta.readingTime)} de leitura</p>
  </div>
</header>
<div class="article-cover"><div class="wrap"><img src="${webp(meta.image).lg}" srcset="${webp(meta.image).srcset}" sizes="(max-width: 1100px) 92vw, 1100px" alt="${esc(meta.imageAlt)}" width="1200" height="750" fetchpriority="high"${focus(meta)}></div></div>`,

  /** Página /insights: filtro por tema, três destaques e a biblioteca completa (o JS filtra e pagina). */
  'insights-list': ({ pages }) => {
    const all = articlesOf(pages);
    const [lead, ...picks] = all.slice(0, 3);
    const topics = [...new Set(all.map((a) => a.category))].sort((x, y) => x.localeCompare(y, 'pt-BR'));
    const count = (t) => all.filter((a) => a.category === t).length;
    return `<div class="insight-filters" id="insight-filters" role="group" aria-label="Filtrar artigos por tema" hidden>
        <button class="stk-filter" type="button" data-topic="" aria-pressed="true">Todos <span class="insight-filter-n">${all.length}</span></button>
        ${topics.map((t) => `<button class="stk-filter" type="button" data-topic="${esc(t)}" aria-pressed="false">${esc(t)} <span class="insight-filter-n">${count(t)}</span></button>`).join('\n        ')}
      </div>
      <div class="insight-top" id="insight-top">
        <a class="insight-hero" href="${lead.path}">
          <span class="insight-hero-img">${cover(lead, false, true)}</span>
          <span class="insight-hero-text"><span class="insight-meta">Mais recente · ${esc(lead.category)}</span><h3>${title(lead)}</h3><p>${esc(lead.summary)}</p><span class="insight-more">Ler artigo · ${esc(lead.readingTime)} <span class="arrow" aria-hidden="true">→</span></span></span>
        </a>
        <div class="insight-picks">
          ${picks.map((a) => `<a class="insight-pick" href="${a.path}"><span class="insight-thumb">${cover(a, true)}</span><span class="insight-meta">${esc(a.category)} · ${esc(a.readingTime)}</span><h3>${title(a)}</h3></a>`).join('\n          ')}
        </div>
      </div>
      <div class="insight-library">
        <h2 class="insight-library-title" id="insight-library-title">Todos os artigos</h2>
        <div class="insight-grid" id="insight-all">
          ${all.map((a, i) => card(a, i < 3)).join('\n          ')}
        </div>
        <div class="insight-more-row"><button class="btn btn-secondary" type="button" id="insight-more" hidden>Mostrar mais artigos</button></div>
      </div>`;
  },

  /** Home: chamada fixa à esquerda e índice numerado dos artigos, com capa, à direita. */
  'insights-latest': ({ pages }) => {
    const all = articlesOf(pages);
    const topics = [...new Set(all.map((a) => a.category))].join(', ').replace(/, ([^,]*)$/, ' e $1').toLowerCase();
    return `<div class="insight-split">
      <div class="insight-intro">
        <span class="eyebrow">insights</span>
        <h2>O que aprendemos montando times de tecnologia.</h2>
        <p class="lede">Conteúdo prático do time da Devgo sobre ${esc(topics)}.</p>
        <a class="btn btn-primary" href="/insights">Ver todos os insights <span class="arrow" aria-hidden="true">→</span></a>
      </div>
      <ol class="insight-list">
        ${all.slice(0, 4).map((a, i) => `<li><a class="insight-item" href="${a.path}"><span class="insight-num">${String(i + 1).padStart(2, '0')}</span><span class="insight-item-text"><span class="insight-meta">${esc(a.category)} · ${esc(a.readingTime)}</span><h3>${title(a)}</h3><p>${esc(a.summary)}</p></span><span class="insight-item-img">${cover(a, true)}</span></a></li>`).join('\n        ')}
      </ol>
    </div>`;
  },

  /** Home: perguntas frequentes em acordeão nativo (<details>); os mesmos itens viram o FAQPage no build. */
  faq: () => `<section class="theme-soft sec" id="faq" aria-labelledby="faq-title">
  <div class="wrap">
    <div class="sec-head"><div class="sec-title"><span class="eyebrow">perguntas frequentes</span><h2 id="faq-title">Antes de falar com a gente<span class="accent-dot is-tint">.</span></h2></div><p class="lede">O essencial sobre como a Devgo monta e acompanha o seu time.</p></div>
    <div class="faq-list">
      ${FAQ.map(({ q, a }) => `<details class="faq-item" name="faq">
        <summary><span class="faq-q">${esc(q)}</span><span class="faq-icon" aria-hidden="true"></span></summary>
        <div class="faq-a"><p>${esc(a)}</p></div>
      </details>`).join('\n      ')}
    </div>
  </div>
</section>`,

  /** Outros artigos, no fim de cada artigo. */
  related: ({ meta, pages }) => {
    const others = articlesOf(pages).filter((a) => a.path !== meta.path)
      .sort((a, b) => Number(b.category === meta.category) - Number(a.category === meta.category))
      .slice(0, 3);
    return `<section class="theme-soft sec" aria-labelledby="related-title">
  <div class="wrap">
    <h2 class="related-title" id="related-title">Continue lendo</h2>
    <div class="insight-grid">
        ${others.map((a) => card(a)).join('\n        ')}
    </div>
  </div>
</section>`;
  },
};
