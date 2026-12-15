// Build do site: monta as páginas de site/pages com os trechos de
// site/partials, pré-renderiza blocos a partir de js/data e gera dist/.
// Sem dependências: `node build/build.mjs`.
//
// Marcadores aceitos nas páginas:
//   <!--page {json} -->       primeira linha: slug, title, description, nav, navSpy
//                             artigos: type "article", category, date (AAAA-MM-DD), readingTime, summary,
//                             image (em assets/, com versão -sm.jpg de 600px), imageAlt e imageFocus
//                             (object-position do rosto, ex. "50% 30%")
//   <!-- include:nome -->     insere site/partials/nome.html
//   <!-- render:nome -->      insere o HTML gerado por RENDERERS[nome]
import { cp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, posix } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { RENDERERS } from './renderers.mjs';
import { FEATURES } from '../js/registry.js';
import { resolveMetaPixelId } from '../js/features/meta-pixel.js';
import { FAQ } from '../js/data/faq.js';
import { SERVICES } from '../js/data/services.js';

/** Endereço público. Troque para https://devgo.digital quando o domínio apontar para a Vercel. */
/** Endereço público do site. Na Vercel, defina SITE_URL (ex.: https://devgo.digital) ao trocar o domínio. */
export const SITE_URL = (process.env.SITE_URL ?? 'https://www.devgo.digital').replace(/\/$/, '');

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const OUT = join(ROOT, 'dist');
const STATIC = ['css', 'js', 'assets', 'fonts', 'favicon.svg'];

const read = (path) => readFile(join(ROOT, path), 'utf8');

/** Resolve `<!-- include:x -->` recursivamente (partials podem incluir partials). */
async function expandIncludes(source, depth = 0) {
  if (depth > 5) throw new Error('include aninhado demais');
  let html = source;
  const names = [...new Set([...html.matchAll(/<!-- include:([\w-]+) -->/g)].map((m) => m[1]))];
  for (const name of names) {
    const partial = await expandIncludes(await read(`site/partials/${name}.html`), depth + 1);
    html = html.replaceAll(`<!-- include:${name} -->`, partial.trim());
  }
  return html;
}

/** @param {string} html @param {{ meta: object, pages: object[] }} context página atual e todas as páginas */
function expandRenders(html, context) {
  return html.replace(/<!-- render:([\w-]+) -->/g, (_, name) => {
    const render = RENDERERS[name];
    if (!render) throw new Error(`render:${name} não existe em build/renderers.mjs`);
    return render(context);
  });
}

/** Features cujo seletor aparece no HTML final da página. */
function featuresIn(html) {
  return FEATURES.filter(({ selector }) => {
    if (selector.startsWith('#')) return html.includes(`id="${selector.slice(1)}"`);
    const attr = selector.match(/^\[([\w-]+)\]$/)?.[1];
    if (attr) return new RegExp(`\\s${attr}[\\s>=]`).test(html);
    throw new Error(`Seletor não suportado no registry: ${selector}`);
  });
}

/** Módulos JS que a página vai importar: os das features e todas as dependências estáticas. */
async function moduleClosure(entries) {
  const seen = new Set();
  const visit = async (path) => {
    if (seen.has(path)) return;
    seen.add(path);
    const source = await read(path);
    for (const [, spec] of source.matchAll(/^\s*import\s[^'"]*['"](\.{1,2}\/[^'"]+)['"]/gm)) {
      await visit(posix.normalize(posix.join(posix.dirname(path), spec)));
    }
  };
  for (const entry of entries) await visit(entry);
  return [...seen].sort();
}

const escapeAttr = (value) => String(value).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

/**
 * ID do Meta Pixel neste build e o <noscript> correspondente.
 * NEXT_PUBLIC_META_PIXEL_ID ausente usa o pixel público. Vazia ou inválida desliga o pixel.
 */
function metaPixelMarkup() {
  const id = resolveMetaPixelId(process.env.NEXT_PUBLIC_META_PIXEL_ID);
  const noscript = id
    ? `<noscript><img height="1" width="1" style="display:none" alt="" src="https://www.facebook.com/tr?id=${id}&amp;ev=PageView&amp;noscript=1"></noscript>`
    : '';
  return { id, noscript };
}

/** Lê a página e os metadados da primeira linha. */
async function readPage(file) {
  const source = await read(`site/pages/${file}`);
  const match = source.match(/^<!--page (\{.*\}) -->\n/);
  if (!match) throw new Error(`${file}: falta a linha <!--page {...} -->`);
  const meta = JSON.parse(match[1]);
  const expected = file.replace(/\.html$/, '');
  if (meta.slug !== expected) throw new Error(`${file}: slug "${meta.slug}" deveria ser "${expected}"`);
  meta.path = meta.slug === 'index' ? '/' : `/${meta.slug}`;
  return { meta, content: source.slice(match[0].length) };
}

/** Dados estruturados de artigo para buscadores. */
function articleJsonLd(meta) {
  const data = {
    '@context': 'https://schema.org',
    '@type': 'Article',
    headline: meta.title.replace(/ · Insights Devgo$/, ''),
    description: meta.description,
    datePublished: meta.date,
    dateModified: meta.updated ?? meta.date,
    image: `${SITE_URL}/assets/${meta.image}`,
    inLanguage: 'pt-BR',
    author: { '@type': 'Organization', name: 'Devgo' },
    publisher: { '@type': 'Organization', name: 'Devgo', logo: { '@type': 'ImageObject', url: `${SITE_URL}/assets/logo.png` } },
    mainEntityOfPage: SITE_URL + meta.path,
  };
  return jsonLd(data);
}

const jsonLd = (data) => `<script type="application/ld+json">${JSON.stringify(data).replace(/</g, '\\u003c')}</script>`;

/** Empresa e site, na página inicial (base para o painel de conhecimento do Google). */
function homeJsonLd() {
  return jsonLd({
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'Organization',
        '@id': `${SITE_URL}/#org`,
        name: 'Devgo',
        url: `${SITE_URL}/`,
        logo: `${SITE_URL}/assets/logo.png`,
        description: 'Alocação de profissionais de tecnologia: devs, QA, dados, design e liderança técnica em regime full-time, 100% dedicados ao time do cliente.',
        email: 'privacidade@devgo.digital',
        areaServed: ['BR', 'Latin America', 'US', 'EU'],
        sameAs: ['https://www.linkedin.com/company/devgodigital/', 'https://www.instagram.com/devgo.digital/'],
      },
      { '@type': 'WebSite', '@id': `${SITE_URL}/#site`, name: 'Devgo', url: `${SITE_URL}/`, inLanguage: 'pt-BR', publisher: { '@id': `${SITE_URL}/#org` } },
    ],
  });
}

/** Perguntas frequentes da home, para o Google poder mostrar o acordeão no resultado. */
function faqJsonLd() {
  return jsonLd({
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: FAQ.map(({ q, a }) => ({
      '@type': 'Question',
      name: q,
      acceptedAnswer: { '@type': 'Answer', text: a },
    })),
  });
}

/** Os serviços da Devgo, ligados à empresa (#org) pelo @id, para buscadores e assistentes de IA entenderem a oferta. */
function servicesJsonLd() {
  return jsonLd({
    '@context': 'https://schema.org',
    '@graph': SERVICES.map((s) => ({
      '@type': 'Service',
      '@id': `${SITE_URL}/#service-${s.viz}`,
      name: s.title,
      serviceType: s.subtitle,
      description: s.description,
      provider: { '@id': `${SITE_URL}/#org` },
      areaServed: ['BR', 'Latin America', 'US', 'EU'],
      audience: { '@type': 'Audience', audienceType: s.idealFor },
    })),
  });
}

/** Trilha Início › Insights › artigo, para o Google mostrar o caminho no resultado. */
function breadcrumbJsonLd(meta) {
  const trail = [['Início', '/']];
  if (meta.slug.startsWith('insights')) trail.push(['Insights', '/insights']);
  if (meta.path !== '/' && meta.path !== '/insights') trail.push([meta.title.replace(/ · .*$/, ''), meta.path]);
  if (trail.length < 2) return '';
  return jsonLd({
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: trail.map(([name, path], i) => ({ '@type': 'ListItem', position: i + 1, name, item: SITE_URL + path })),
  });
}

async function buildPage({ meta, content }, pages) {
  const main = expandRenders(await expandIncludes(content), { meta, pages });
  let header = await read('site/partials/header.html');
  if (meta.nav) header = header.replaceAll(`data-nav="${meta.nav}"`, `data-nav="${meta.nav}" aria-current="page"`);
  const footer = await read('site/partials/footer.html');
  const mainTag = meta.navSpy ? '<main id="top" data-nav-spy>' : '<main id="top">';
  const body = `${header.trim()}\n\n${mainTag}\n${main.trim()}\n</main>\n\n${footer.trim()}`
    .replaceAll('{{turnstile_site_key}}', escapeAttr(process.env.TURNSTILE_SITE_KEY ?? ''));

  const entries = ['js/main.js', 'js/registry.js', ...featuresIn(body).map((f) => posix.join('js', f.module))];
  const modules = (await moduleClosure(entries)).filter((m) => m !== 'js/main.js');
  const preloads = modules.map((m) => `<link rel="modulepreload" href="/${m}">`).join('\n');

  const pixel = metaPixelMarkup();
  const head = (await read('site/partials/head.html'))
    .replaceAll('{{meta_pixel_id}}', escapeAttr(pixel.id))
    .replace('{{meta_pixel_noscript}}', pixel.noscript)
    .replaceAll('{{title}}', escapeAttr(meta.title))
    .replaceAll('{{description}}', escapeAttr(meta.description))
    .replaceAll('{{og_type}}', meta.type === 'article' ? 'article' : 'website')
    .replaceAll('{{url}}', SITE_URL + meta.path)
    .replaceAll('{{og_image}}', `${SITE_URL}/assets/${meta.image ?? 'og.jpg'}`)
    .replaceAll('{{site}}', SITE_URL)
    // páginas noindex não declaram canônica: os dois sinais juntos se contradizem
    .replace('{{canonical}}', meta.noindex ? '' : `<link rel="canonical" href="${SITE_URL + meta.path}">`)
    .replace('{{head_extra}}', meta.noindex ? '<meta name="robots" content="noindex, follow">' : [meta.slug === 'index' ? homeJsonLd() : '', meta.slug === 'index' ? faqJsonLd() : '', meta.slug === 'index' ? servicesJsonLd() : '', meta.type === 'article' ? articleJsonLd(meta) : '', breadcrumbJsonLd(meta)].filter(Boolean).join('\n'))
    .replace('{{preloads}}', preloads);

  const html = `<!doctype html>\n<html lang="pt-BR">\n<head>\n${head.trim()}\n</head>\n<body>\n\n${body}\n\n</body>\n</html>\n`;
  const leftover = html.match(/<!-- (include|render):[\w-]+ -->|\{\{\w+\}\}/);
  if (leftover) throw new Error(`${meta.slug}: marcador não resolvido ${leftover[0]}`);
  const out = join(OUT, `${meta.slug}.html`);
  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, html);
  return meta.noindex ? null : { path: meta.path, lastmod: meta.updated ?? meta.date };
}

export async function build() {
  await rm(OUT, { recursive: true, force: true });
  await mkdir(OUT, { recursive: true });
  for (const item of STATIC) await cp(join(ROOT, item), join(OUT, item), { recursive: true });

  const files = (await readdir(join(ROOT, 'site/pages'), { recursive: true }))
    .map((f) => f.split('\\').join('/'))
    .filter((f) => f.endsWith('.html'))
    .sort();
  const pages = await Promise.all(files.map(readPage));
  const metas = pages.map((p) => p.meta);
  const paths = [];
  for (const page of pages) {
    const entry = await buildPage(page, metas);
    if (entry) paths.push(entry); // páginas noindex (como a 404) ficam fora do sitemap
  }

  const sitemap = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${paths.map((p) => `  <url><loc>${SITE_URL}${p.path}</loc>${p.lastmod ? `<lastmod>${p.lastmod}</lastmod>` : ''}</url>`).join('\n')}\n</urlset>\n`;
  await writeFile(join(OUT, 'sitemap.xml'), sitemap);
  await writeFile(join(OUT, 'robots.txt'), `User-agent: *\nAllow: /\n\nSitemap: ${SITE_URL}/sitemap.xml\n`);
  return paths.map((p) => p.path);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const paths = await build();
  console.log(`dist/ gerado: ${paths.join(', ')}`);
}

