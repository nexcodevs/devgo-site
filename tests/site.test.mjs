// Testes de ponta a ponta do site: renderização, acessibilidade básica e
// cada interação, em todas as páginas. Rodar a partir da raiz: npm --prefix tests test
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { serve } from './static-server.mjs';
import { build } from '../build/build.mjs';
import { DEFAULT_META_PIXEL_ID, resolveMetaPixelId } from '../js/features/meta-pixel.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const VIEWPORTS = { desktop: { width: 1440, height: 900 }, tablet: { width: 768, height: 1024 }, phone: { width: 390, height: 844 } };
let PAGES = [];

let server, browser;
before(async () => {
  // o sitemap lista só as páginas indexáveis; a política (noindex) também é testada
  delete process.env.NEXT_PUBLIC_META_PIXEL_ID;
  PAGES = [...await build(), '/politica-de-privacidade'];
  server = await serve(`${ROOT}dist`, `${ROOT}vercel.json`);
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  await server?.close();
});

/**
 * Abre uma página e coleta erros de console, exceções e requisições com falha.
 * @param {{ path?: string, viewport?: {width:number,height:number}, reducedMotion?: 'reduce' | 'no-preference' }} [options]
 */
async function open({ path = '/', viewport = VIEWPORTS.desktop, reducedMotion = 'no-preference' } = {}) {
  const page = await browser.newPage({ viewport });
  await page.emulateMedia({ reducedMotion });
  const problems = [];
  const scripts = [];
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') problems.push(`console: ${m.text()}`); });
  page.on('requestfailed', (r) => {
    // o Chromium de teste não tem o codec H.264: ao recusar o vídeo do celular, tenta a próxima fonte e aborta
    if (r.url().endsWith('.mp4') && r.failure()?.errorText === 'net::ERR_ABORTED') return;
    problems.push(`requestfailed: ${r.url()}`);
  });
  page.on('response', (r) => { if (r.status() >= 400) problems.push(`${r.status()}: ${r.url()}`); });
  page.on('request', (r) => { if (r.resourceType() === 'script') scripts.push(new URL(r.url()).pathname); });
  // As tags reais do Google e da Meta não entram no teste: senão cada página geraria hit nas contas de anúncio.
  // A CSP continua valendo — se o domínio estiver bloqueado, o navegador recusa o script antes desta rota.
  await page.route(/https:\/\/www\.googletagmanager\.com\//, (route) => route.fulfill({ status: 200, contentType: 'text/javascript; charset=utf-8', body: '' }));
  await page.route(/https:\/\/connect\.facebook\.net\//, (route) => route.fulfill({ status: 200, contentType: 'text/javascript; charset=utf-8', body: '' }));
  await page.route(/https:\/\/www\.facebook\.com\//, (route) => route.fulfill({ status: 200, contentType: 'image/gif', body: '' }));
  await page.goto(new URL(path, server.url).href);
  await page.waitForLoadState('networkidle');
  return { page, problems, scripts };
}

/** Rola a página inteira devagar, como uma pessoa lendo. */
async function scrollThrough(page) {
  // mede a altura a cada passo: a página pode crescer enquanto carrega (imagens, blocos renderizados em JS)
  for (let y = 0; y < await page.evaluate(() => document.body.scrollHeight); y += 300) {
    await page.evaluate((top) => window.scrollTo(0, top), y);
    await page.waitForTimeout(60);
  }
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await page.waitForTimeout(800);
}

const subject = (page) => page.inputValue('#ct-perfil');

/** Chamadas enfileiradas no stub do Meta Pixel. O fbevents.js real não roda no teste. */
function metaEvents(page) {
  return page.evaluate(() => {
    const fbq = /** @type {any} */ (window).fbq;
    if (typeof fbq !== 'function' || !Array.isArray(fbq.queue)) return [];
    return fbq.queue.map((entry) => Array.from(entry).map((part) => String(part)));
  });
}

const PIXEL_PAGE_VIEW = [['init', DEFAULT_META_PIXEL_ID], ['track', 'PageView']];

/** Eventos `gtag('event', …)` empilhados na página. A tag externa é um script vazio no teste. */
function googleEvents(page) {
  return page.evaluate(() => {
    const layer = /** @type {any[]} */ (/** @type {any} */ (window).dataLayer ?? []);
    return layer.flatMap((entry) => {
      const args = Array.from(entry);
      if (args[0] !== 'event') return [];
      const payload = args[2] && typeof args[2] === 'object' ? args[2] : {};
      return [{ name: String(args[1]), ...payload }];
    });
  });
}

describe('renderização', () => {
  for (const [name, viewport] of Object.entries(VIEWPORTS)) {
    test(`todas as páginas carregam sem erros e sem rolagem lateral (${name})`, async () => {
      for (const path of PAGES) {
        const { page, problems } = await open({ path, viewport });
        await scrollThrough(page);
        assert.deepEqual(problems, [], path);
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        assert.ok(overflow <= 0, `${path}: rolagem lateral de ${overflow}px`);
        assert.equal(await page.locator('.is-pending').count(), 0, `${path}: algum bloco não foi revelado`);
        await page.close();
      }
    });
  }

  test('cada página tem as seções esperadas', async () => {
    const expected = {
      '/': { '.svc-item': 4, '.logo-cell': 14, '.marquee-clone img[alt=""]': 7, '.sq-platform': 10, '.sq-tab': 5, '.squad-role': 5, '.orbit-pill': 28, '.stk-filter': 7, '.tile-matrix i': 90, '.quote': 2, '#insights .insight-item img': 4, '#insights .insight-intro h2': 1, '#insights .insight-intro .btn': 1, '.glob-city': 5, '.glob-list li': 4, '#faq': 1, '.faq-item': 7, '#como-funciona': 0, '#contact-form': 1 },
      '/politica-de-privacidade': { '.legal h2': 13, '.legal a[href^="mailto:"]': 7 },
      '/insights': { '.insight-hero img': 1, '.insight-pick img': 2, '.insight-card img': 20, '.insight-filters button': 6 },
    };
    for (const path of PAGES.filter((p) => p.startsWith('/insights/'))) expected[path] = { '.prose h2': 3, '.article-cover img': 1, '.insight-card .insight-thumb img': 3, '.article-cta .btn': 1 };
    assert.deepEqual(Object.keys(expected).sort(), [...PAGES].sort());
    for (const [path, counts] of Object.entries(expected)) {
      const { page } = await open({ path });
      for (const [selector, n] of Object.entries(counts)) {
        const found = await page.locator(selector).count();
        if (selector === '.prose h2') assert.ok(found >= n, `${path} ${selector}: ${found}`);
        else assert.equal(found, n, `${path} ${selector}`);
      }
      await page.close();
    }
  });

  test('endereço inexistente mostra a página 404, fora do índice e do sitemap', async () => {
    const response = await fetch(new URL('/pagina-que-nao-existe', server.url));
    assert.equal(response.status, 404);
    const body = await response.text();
    assert.match(body, /não está no time/);
    assert.match(body, /<meta name="robots" content="noindex, follow">/);
    assert.doesNotMatch(body, /rel="canonical"/);
    const sitemap = await (await fetch(new URL('/sitemap.xml', server.url))).text();
    assert.doesNotMatch(sitemap, /\/404</);
    assert.doesNotMatch(sitemap, /politica-de-privacidade/);
    assert.match(sitemap, /<loc>https:\/\/www\.devgo\.digital\/<\/loc>/);
  });

  test('abrir uma página por link começa do topo', async () => {
    const { page } = await open();
    const link = page.locator('#insights .insight-item').first();
    await link.scrollIntoViewIfNeeded();
    await link.click();
    await page.waitForLoadState('load');
    await page.waitForTimeout(400);
    assert.equal(await page.evaluate(() => Math.round(window.scrollY)), 0);
    await page.close();
  });

  test('conteúdo pré-renderizado aparece sem JavaScript', async () => {
    const context = await browser.newContext({ javaScriptEnabled: false });
    const page = await context.newPage();
    await page.goto(server.url);
    assert.equal(await page.locator('#insights .insight-item h3').count(), 4);
    assert.match(await page.locator('#solucoes').textContent(), /\S/);
    await page.goto(new URL('/insights', server.url).href);
    assert.equal(await page.locator('.insight-card:visible').count(), 20);
    assert.equal(await page.locator('#insight-filters:visible').count(), 0);
    await context.close();
  });

  test('globo desenha no canvas', async () => {
    const { page } = await open();
    await page.locator('#globe').scrollIntoViewIfNeeded();
    await page.waitForTimeout(600);
    const painted = await page.evaluate(() => {
      const canvas = /** @type {HTMLCanvasElement} */ (document.getElementById('globe'));
      const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
      let lit = 0;
      for (let i = 3; i < data.length; i += 4 * 97) if (data[i] > 0) lit++;
      return lit;
    });
    assert.ok(painted > 100, `canvas quase vazio (${painted} amostras pintadas)`);
    await page.close();
  });
});

describe('carregamento e navegação entre páginas', () => {
  test('cada página pré-carrega exatamente os módulos que usa', async () => {
    for (const path of PAGES) {
      const { page, scripts } = await open({ path });
      const preloaded = (await page.$$eval('link[rel="modulepreload"]', (links) => links.map((l) => l.getAttribute('href')))).sort();
      const used = [...new Set(scripts)].filter((s) => s.startsWith('/js/') && s !== '/js/main.js').sort();
      assert.deepEqual(preloaded, used, path);
      await page.close();
    }
  });

  test('todos os links internos respondem', async () => {
    const hrefs = new Set();
    for (const path of PAGES) {
      const { page } = await open({ path });
      for (const href of await page.$$eval('a[href^="/"]', (links) => links.map((a) => a.getAttribute('href')))) hrefs.add(href);
      await page.close();
    }
    for (const href of hrefs) {
      const [pathname, hash] = href.split('#');
      const response = await fetch(new URL(pathname || '/', server.url));
      assert.equal(response.status, 200, href);
      if (hash) assert.match(await response.text(), new RegExp(`id="${hash}"`), `${href}: âncora inexistente`);
    }
  });

  test('o menu marca a página atual', async () => {
    const { page } = await open({ path: '/insights' });
    assert.deepEqual(await page.$$eval('.nav-links [aria-current="page"]', (els) => els.map((e) => e.textContent)), ['Insights']);
    await page.close();
  });

  /** @param {import('playwright').Page} page */
  const structured = async (page) => (await page.locator('script[type="application/ld+json"]').allTextContents()).map((t) => JSON.parse(t));

  test('home descreve a empresa e o site para buscadores', async () => {
    const { page } = await open();
    const [home] = await structured(page);
    assert.deepEqual(home['@graph'].map((/** @type {any} */ n) => n['@type']), ['Organization', 'WebSite']);
    assert.match(home['@graph'][0].logo, /\/assets\/logo\.png$/);
    await page.close();
  });

  test('FAQ da home: acordeão e FAQPage saem da mesma fonte', async () => {
    const { page } = await open();
    const faq = (await structured(page)).find((/** @type {any} */ d) => d['@type'] === 'FAQPage');
    assert.ok(faq, 'FAQPage ausente no JSON-LD da home');
    const perguntas = faq.mainEntity.map((/** @type {any} */ q) => q.name);
    const visiveis = (await page.locator('.faq-item .faq-q').allTextContents()).map((/** @type {string} */ t) => t.trim());
    assert.deepEqual(perguntas, visiveis, 'perguntas do schema divergem do acordeão visível');
    for (const q of faq.mainEntity) assert.ok(q.acceptedAnswer?.text?.length > 20, `resposta vazia ou curta: ${q.name}`);
    await page.close();
  });

  test('home declara os serviços da Devgo ligados à empresa', async () => {
    const { page } = await open();
    const docs = await structured(page);
    const svcDoc = docs.find((/** @type {any} */ d) => Array.isArray(d['@graph']) && d['@graph'][0]?.['@type'] === 'Service');
    assert.ok(svcDoc, 'Service schema ausente na home');
    const services = svcDoc['@graph'];
    assert.equal(services.length, 4, 'esperados 4 serviços');
    const org = docs[0]['@graph'].find((/** @type {any} */ n) => n['@type'] === 'Organization');
    for (const s of services) {
      assert.ok(s.name?.length > 0, 'serviço sem nome');
      assert.ok(s.description?.length > 20, `descrição curta: ${s.name}`);
      assert.equal(s.provider?.['@id'], org['@id'], `provider errado em ${s.name}`);
    }
    await page.close();
  });

  test('artigos têm dados estruturados válidos e link de volta para Insights', async () => {
    for (const path of PAGES.filter((p) => p.startsWith('/insights/'))) {
      const { page } = await open({ path });
      const [data, trail] = await structured(page);
      assert.equal(data['@type'], 'Article', path);
      assert.equal(data.mainEntityOfPage.endsWith(path), true, path);
      assert.equal(data.dateModified, data.datePublished, path);
      assert.deepEqual(trail.itemListElement.map((/** @type {any} */ i) => i.name).slice(0, 2), ['Início', 'Insights'], path);
      assert.equal(trail.itemListElement[2].item.endsWith(path), true, path);
      assert.equal(await page.getAttribute('.nav-links [aria-current="page"]', 'href'), '/insights', path);
      await page.close();
    }
  });

  test('sitemap lista todas as páginas indexáveis', async () => {
    const xml = await (await fetch(new URL('/sitemap.xml', server.url))).text();
    for (const path of PAGES.filter((p) => p !== '/politica-de-privacidade')) assert.match(xml, new RegExp(`<loc>[^<]*${path === '/' ? '/' : path}</loc>`));
    for (const path of PAGES.filter((p) => p.startsWith('/insights/'))) assert.match(xml, new RegExp(`${path}</loc><lastmod>\\d{4}-\\d{2}-\\d{2}</lastmod>`));
  });
});

describe('acessibilidade básica', () => {
  test('um único h1, imagens com alt e controles com nome em todas as páginas', async () => {
    for (const path of PAGES) {
      const { page } = await open({ path });
      assert.equal(await page.locator('h1').count(), 1, path);
      assert.equal(await page.locator('img:not([alt])').count(), 0, path);
      const unnamed = await page.evaluate(() => [...document.querySelectorAll('button, a[href]')]
        .filter((el) => !(el.getAttribute('aria-label') || el.textContent.trim()))
        .map((el) => el.outerHTML.slice(0, 80)));
      assert.deepEqual(unnamed, [], path);
      assert.equal(await page.locator('a[target="_blank"]:not([rel*="noopener"])').count(), 0, path);
      await page.close();
    }
  });

  test('stacks fora do filtro saem da ordem de tabulação', async () => {
    const { page } = await open();
    await page.click('.stk-filter[data-filter="CRM"]');
    assert.equal(await page.locator('.orbit-pill.is-dimmed:not([tabindex="-1"])').count(), 0);
    assert.equal(await page.locator('.orbit-pill:not(.is-dimmed)').count(), 3);
    await page.close();
  });

});

describe('menu móvel', () => {
  test('abre, fecha com Esc e ao escolher um link', async () => {
    const { page } = await open({ viewport: VIEWPORTS.phone });
    const button = page.locator('#menu-btn');
    await button.click();
    assert.equal(await button.getAttribute('aria-expanded'), 'true');
    assert.equal(await button.getAttribute('aria-label'), 'Fechar menu');
    await page.keyboard.press('Escape');
    assert.equal(await button.getAttribute('aria-expanded'), 'false');
    await button.click();
    await page.click('#mobile-menu a[href="/#solucoes"]');
    assert.equal(await button.getAttribute('aria-expanded'), 'false');
    assert.equal(await page.locator('#mobile-menu').evaluate((el) => el.classList.contains('is-open')), false);
    await page.close();
  });
});

describe('soluções', () => {
  test('clique abre o item e atualiza aria-expanded', async () => {
    const { page } = await open();
    await page.locator('#services').scrollIntoViewIfNeeded();
    await page.click('.svc-item:nth-child(3) .svc-head');
    const state = await page.$$eval('.svc-item', (items) => items.map((i) => [i.classList.contains('is-active'), i.classList.contains('is-done'), i.querySelector('.svc-head').getAttribute('aria-expanded')]));
    assert.deepEqual(state, [[false, true, 'false'], [false, true, 'false'], [true, false, 'true'], [false, false, 'false']]);
    await page.close();
  });

  test('avança sozinho quando visível e pausa com o mouse em cima', async () => {
    const { page } = await open();
    await page.evaluate(() => document.getElementById('services').style.setProperty('--svc-duration', '300ms'));
    await page.locator('#services').scrollIntoViewIfNeeded();
    await page.mouse.move(5, 5);
    await page.waitForTimeout(1000);
    const advanced = await page.$eval('.svc-item.is-active', (el) => [...el.parentElement.children].indexOf(el));
    assert.ok(advanced > 0, 'não avançou');
    // o item ativo muda de largura o tempo todo; o mouse entra pelo centro do acordeão
    const box = await page.locator('#services').boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    const paused = await page.$eval('.svc-item.is-active', (el) => [...el.parentElement.children].indexOf(el));
    await page.waitForTimeout(900);
    assert.equal(await page.$eval('.svc-item.is-active', (el) => [...el.parentElement.children].indexOf(el)), paused);
    await page.close();
  });

  test('fica estático no celular', async () => {
    const { page } = await open({ viewport: VIEWPORTS.phone });
    assert.equal(await page.$eval('#services', (el) => el.classList.contains('is-static')), true);
    await page.close();
  });
});

describe('stacks', () => {
  test('filtro seleciona a primeira stack da categoria e o CTA preenche o contato', async () => {
    const { page } = await open();
    await page.locator('#stacks').scrollIntoViewIfNeeded();
    await page.click('.stk-filter[data-filter="CRM"]');
    assert.equal(await page.getAttribute('.stk-filter[data-filter="CRM"]', 'aria-pressed'), 'true');
    assert.equal(await page.textContent('#orbit-detail h3'), 'Salesforce');
    await page.hover('.orbit-pill[aria-label="HubSpot"]');
    assert.equal(await page.textContent('#orbit-detail h3'), 'HubSpot');
    await page.click('#orbit-detail .orbit-cta');
    assert.equal(await subject(page), 'Alocar profissional de HubSpot');
    await page.waitForTimeout(900);
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'ct-nome');
    await page.close();
  });

  test('lista do celular pede o profissional', async () => {
    const { page } = await open({ viewport: VIEWPORTS.phone, reducedMotion: 'reduce' });
    await page.click('.orbit-chip[data-stack="VTEX"]');
    assert.equal(await subject(page), 'Alocar profissional de VTEX');
    await page.close();
  });
});

describe('monte seu squad', () => {
  test('plataformas, cargos com quantidade, resumo por plataforma e contato', async () => {
    const { page } = await open();
    const role = (name) => page.locator(`.squad-role[data-role="${name}"]`);

    await page.click('.sq-platform[data-platform="SAP"]');
    assert.equal(await page.getAttribute('.sq-tab[aria-selected="true"]', 'id'), 'sq-tab-platform');
    await role('Dev ABAP').click();
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'Mais Dev ABAP');
    await role('Dev ABAP').locator('[data-step="1"]').click();
    await page.click('.sq-tab:has-text("Qualidade e Operação")');
    await role('QA').click();
    assert.equal(await page.textContent('.sq-platform[data-platform="SAP"] em'), '3');
    assert.equal(await page.textContent('.sq-tab[data-tab="platform"] em'), '2');

    await page.click('.sq-platform[data-platform="VTEX"]');
    await role('Dev VTEX IO').click();
    assert.equal(await page.textContent('.tray-head span'), '4 profissionais');
    assert.equal(await page.locator('.tray-group').count(), 2);

    await page.click('.tray-cta');
    assert.equal(await subject(page), 'Squad SAP: 2× Dev ABAP, 1× QA · Squad VTEX: 1× Dev VTEX IO');

    await page.click('[data-go-platform="SAP"]');
    await page.click('.sq-tab:has-text("Qualidade e Operação")');
    await role('QA').locator('[data-step="-1"]').click();
    assert.equal(await role('QA').evaluate((el) => el.classList.contains('is-active')), false);
    await page.click('.tray-remove[data-remove-platform="VTEX"]');
    assert.equal(await page.locator('.tray-group').count(), 1);

    await page.click('.sq-tab[data-tab="platform"]');
    for (let i = 0; i < 25; i++) await role('Dev ABAP').locator('[data-step="1"]').click();
    assert.equal(await role('Dev ABAP').locator('.squad-step b').textContent(), '20');
    await page.close();
  });

  test('squad vazio leva ao especialista sem mexer no perfil', async () => {
    const { page } = await open();
    assert.equal(await page.textContent('.tray-head span'), 'vazio');
    await page.click('.tray-cta');
    assert.equal(await subject(page), '');
    await page.close();
  });
});

describe('seletor de quantidade', () => {
  test('preenche o perfil conforme a opção', async () => {
    const { page } = await open();
    await page.click('.qty-options button:has-text("6 a 10")');
    await page.click('.qty-go');
    assert.equal(await subject(page), 'Alocar 6 a 10 profissionais');
    await page.click('.qty-options button:text-is("1")');
    await page.click('.qty-go');
    assert.equal(await subject(page), 'Alocar 1 profissional');
    assert.equal(await page.locator('.qty-options [aria-pressed="true"]').count(), 1);
    await page.close();
  });
});

describe('formulário de contato', () => {
  const VALID = { '#ct-nome': 'Ana', '#ct-email': 'ana@empresa.com', '#ct-tel': '(11) 99999-0000', '#ct-perfil': 'Dev back-end' };

  test('são exatamente quatro campos obrigatórios, com os cargos do site no perfil', async () => {
    const { page } = await open();
    const controls = page.locator('#contact-form input:not([name="website"]), #contact-form select, #contact-form textarea');
    assert.equal(await controls.count(), 4);
    assert.equal(await page.locator('#ct-emp, #ct-func, #ct-assunto, #ct-msg').count(), 0);
    assert.deepEqual(await page.locator('#contact-form .field label').allTextContents(), ['Nome', 'E-mail corporativo', 'Telefone', 'Perfil que você precisa']);
    const suggestions = await page.locator('#ct-perfil-list option').evaluateAll((options) => options.map((option) => option.getAttribute('value')));
    const expected = await page.evaluate(async () => {
      const { profileNames } = await import('/js/data/profiles.js');
      return profileNames();
    });
    assert.deepEqual(suggestions, expected);
    assert.ok(suggestions.includes('Front-end') && suggestions.includes('Dev ABAP') && suggestions.includes('QA'));
    await page.close();
  });

  test('no envio, marca os campos obrigatórios com erro e foca o primeiro', async () => {
    const { page } = await open();
    await page.click('#contact-form button[type="submit"]');
    assert.equal(await page.textContent('#form-status'), 'Confira os 4 campos destacados.');
    assert.equal(await page.locator('#contact-form [aria-invalid="true"]').count(), 4);
    assert.equal(await page.textContent('#ct-nome-err'), 'Informe seu nome.');
    assert.equal(await page.textContent('#ct-email-err'), 'Informe seu e-mail corporativo.');
    assert.equal(await page.textContent('#ct-tel-err'), 'Informe um telefone.');
    assert.equal(await page.textContent('#ct-perfil-err'), 'Informe o perfil que você precisa.');
    assert.equal(await page.getAttribute('#ct-nome', 'aria-describedby'), 'ct-nome-err');
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'ct-nome');
    assert.deepEqual(await googleEvents(page), [], 'erro de validação não é conversão');
    await page.fill('#ct-nome', 'Ana');
    assert.equal(await page.getAttribute('#ct-nome', 'aria-invalid'), null, 'corrigir o campo remove o destaque');
    assert.equal(await page.textContent('#ct-nome-err'), '');
    await page.close();
  });

  test('valida ao sair do campo, com regras por tipo', async () => {
    const { page } = await open();
    const blurWith = async (selector, value) => { await page.fill(selector, value); await page.locator(selector).blur(); return page.textContent(`${selector}-err`); };
    assert.equal(await blurWith('#ct-nome', '123'), 'Use apenas letras no nome.');
    assert.equal(await blurWith('#ct-nome', 'Ana Maria'), '');
    assert.equal(await blurWith('#ct-email', ''), '');
    assert.equal(await blurWith('#ct-email', 'ana@empresa'), 'Informe um e-mail válido, como voce@empresa.com.');
    assert.equal(await blurWith('#ct-email', 'ana@empresa.com.br'), '');
    assert.equal(await blurWith('#ct-tel', '9999'), 'Informe o telefone com DDD, como (11) 90000-0000.');
    await page.fill('#ct-tel', '');
    await page.locator('#ct-tel').pressSequentially('11987654321');
    assert.equal(await page.inputValue('#ct-tel'), '(11) 98765-4321', 'máscara de telefone');
    await page.locator('#ct-perfil').focus();
    await page.locator('#ct-perfil').blur();
    assert.equal(await page.textContent('#ct-perfil-err'), '', 'só atravessar o campo não acusa erro');
    assert.equal(await blurWith('#ct-perfil', 'A'), 'Descreva o perfil, como dev back-end ou QA.');
    assert.equal(await blurWith('#ct-perfil', 'QA'), '');
    await page.close();
  });

  test('aviso de LGPD aponta para a política de privacidade', async () => {
    const { page } = await open();
    assert.equal(await page.getAttribute('#form-note a', 'href'), '/politica-de-privacidade');
    assert.equal(await page.locator('#form-captcha:visible').count(), 0, 'sem chave, o captcha fica oculto');
    await page.close();
  });

  test('com dados válidos, envia para /api/lead e confirma', async () => {
    const { page } = await open();
    /** @type {any} */
    let sent = null;
    await page.route('**/api/lead', async (route) => { sent = route.request().postDataJSON(); await route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' }); });
    for (const [selector, value] of Object.entries(VALID)) await page.fill(selector, value);
    await page.click('#contact-form button[type="submit"]');
    const status = page.locator('#form-status');
    await status.filter({ hasText: 'Contato enviado' }).waitFor();
    assert.equal(await status.evaluate((el) => el.classList.contains('is-success')), true);
    assert.deepEqual([sent.nome, sent.email, sent.telefone, sent.perfil], ['Ana', 'ana@empresa.com', '(11) 99999-0000', 'Dev back-end']);
    assert.equal(sent.empresa, undefined);
    assert.equal(sent.funcionarios, undefined);
    assert.equal(sent.assunto, undefined);
    assert.equal(sent.mensagem, undefined);
    assert.equal(sent.website, '');
    assert.equal(typeof sent.elapsed, 'number');
    assert.match(sent.origem, /veio de: acesso direto · entrou por: \/ · enviou de: http/);
    assert.equal(await page.inputValue('#ct-nome'), '', 'formulário limpo depois do envio');
    const events = await page.evaluate(() => (/** @type {any} */ (window).vaq ?? []).map((/** @type {any[]} */ e) => e[1].name));
    assert.deepEqual(events, ['Lead enviado'], 'conversão registrada, sem dados pessoais');
    assert.deepEqual(await googleEvents(page), [
      { name: 'generate_lead', currency: 'BRL', lead_source: 'site_contato' },
      { name: 'conversion', send_to: 'AW-17010261251/9K0qCNurzL8dEIP6j68_' },
    ], 'generate_lead do GA4 e uma conversão do Google Ads');
    assert.deepEqual(await metaEvents(page), [...PIXEL_PAGE_VIEW, ['track', 'Lead']], 'PageView na carga e um Lead do Meta');
    await page.close();
  });

  test('e-mail interno envia o lead e não dispara medição', async () => {
    const { page } = await open();
    /** @type {any} */
    let sent = null;
    await page.route('**/api/lead', async (route) => { sent = route.request().postDataJSON(); await route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' }); });
    for (const [selector, value] of Object.entries(VALID)) await page.fill(selector, value);
    await page.fill('#ct-email', '  DANIEL@DEVGO.DIGITAL ');
    await page.click('#contact-form button[type="submit"]');
    const status = page.locator('#form-status');
    await status.filter({ hasText: 'Contato enviado' }).waitFor();
    assert.equal(await status.evaluate((el) => el.classList.contains('is-success')), true);
    assert.equal(sent.email, 'DANIEL@DEVGO.DIGITAL', 'o POST ao Pipedrive segue, com o e-mail sem espaços');
    assert.equal(await page.inputValue('#ct-nome'), '', 'formulário limpo depois do envio');
    const events = await page.evaluate(() => (/** @type {any} */ (window).vaq ?? []).map((/** @type {any[]} */ e) => e[1].name));
    assert.deepEqual(events, [], 'e-mail interno não registra Lead enviado');
    assert.deepEqual(await googleEvents(page), [], 'e-mail interno não dispara generate_lead nem conversão');
    assert.deepEqual(await metaEvents(page), PIXEL_PAGE_VIEW, 'e-mail interno não dispara Lead do Meta');
    await page.close();
  });

  test('a origem da primeira página da visita segue com o lead', async () => {
    const { page } = await open({ path: '/insights?utm_source=linkedin&utm_medium=social&utm_campaign=lancamento' });
    await page.click('.nav-cta');
    await page.waitForURL(/\/#contato$/);
    await page.waitForLoadState('networkidle');
    /** @type {any} */
    let sent = null;
    await page.route('**/api/lead', async (route) => { sent = route.request().postDataJSON(); await route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' }); });
    for (const [selector, value] of Object.entries(VALID)) await page.fill(selector, value);
    await page.click('#contact-form button[type="submit"]');
    await page.locator('#form-status.is-success').waitFor();
    assert.match(sent.origem, /^campanha: linkedin \/ social \/ lancamento · entrou por: \/insights · enviou de: http[^#]+\/$/);
    await page.close();
  });

  test('o clique do anúncio segue na origem do lead', async () => {
    const { page } = await open({ path: '/?gclid=CjwKCAjwteste123&gbraid=gb-teste_1' });
    /** @type {any} */
    let sent = null;
    await page.route('**/api/lead', async (route) => { sent = route.request().postDataJSON(); await route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' }); });
    for (const [selector, value] of Object.entries(VALID)) await page.fill(selector, value);
    await page.click('#contact-form button[type="submit"]');
    await page.locator('#form-status.is-success').waitFor();
    assert.match(sent.origem, /campanha: google-ads · gclid: CjwKCAjwteste123 · gbraid: gb-teste_1 · entrou por: \//);
    await page.close();
  });

  test('dois envios no mesmo instante geram uma conversão', async () => {
    const { page } = await open();
    let hits = 0;
    await page.route('**/api/lead', async (route) => {
      hits += 1;
      await route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' });
    });
    for (const [selector, value] of Object.entries(VALID)) await page.fill(selector, value);
    await page.evaluate(() => {
      const form = /** @type {HTMLFormElement} */ (document.querySelector('#contact-form'));
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await page.locator('#form-status.is-success').waitFor();
    assert.equal(hits, 1);
    assert.equal((await googleEvents(page)).filter((event) => event.name === 'conversion').length, 1);
    assert.equal((await metaEvents(page)).filter((event) => event[1] === 'Lead').length, 1);
    await page.close();
  });

  test('resposta 204 (anti-spam) não confirma o envio nem dispara generate_lead', async () => {
    const { page } = await open();
    await page.route('**/api/lead', (route) => route.fulfill({ status: 204, body: '' }));
    for (const [selector, value] of Object.entries(VALID)) await page.fill(selector, value);
    await page.click('#contact-form button[type="submit"]');
    await page.locator('#form-status').filter({ hasText: 'Não conseguimos enviar' }).waitFor();
    assert.equal(await page.locator('#form-status.is-success').count(), 0);
    assert.equal(await page.inputValue('#ct-nome'), 'Ana', 'os dados continuam na tela para tentar de novo');
    assert.deepEqual(await googleEvents(page), [], 'anti-spam não é generate_lead nem conversão');
    assert.deepEqual(await metaEvents(page), PIXEL_PAGE_VIEW, 'anti-spam não é Lead do Meta');
    await page.close();
  });

  test('se o servidor falhar, mantém os dados e oferece outro canal', async () => {
    const { page } = await open();
    await page.route('**/api/lead', (route) => route.fulfill({ status: 502, contentType: 'application/json', body: '{"ok":false}' }));
    for (const [selector, value] of Object.entries(VALID)) await page.fill(selector, value);
    await page.click('#contact-form button[type="submit"]');
    const status = page.locator('#form-status');
    await status.filter({ hasText: 'Não conseguimos enviar' }).waitFor();
    assert.equal(await page.inputValue('#ct-nome'), 'Ana');
    assert.equal(await status.locator('a').getAttribute('rel'), 'noopener noreferrer');
    assert.equal(await page.isEnabled('#contact-form button[type="submit"]'), true);
    assert.deepEqual(await googleEvents(page), [], 'falha do servidor não é conversão');
    assert.deepEqual(await metaEvents(page), PIXEL_PAGE_VIEW, 'falha do servidor não é Lead do Meta');
    await page.close();
  });

  test('erro de campo vindo do servidor marca o campo', async () => {
    const { page } = await open();
    await page.route('**/api/lead', (route) => route.fulfill({ status: 400, contentType: 'application/json', body: '{"ok":false,"error":"email"}' }));
    for (const [selector, value] of Object.entries(VALID)) await page.fill(selector, value);
    await page.click('#contact-form button[type="submit"]');
    await page.locator('#form-status').filter({ hasText: 'Confira o campo destacado' }).waitFor();
    assert.equal(await page.getAttribute('#ct-email', 'aria-invalid'), 'true');
    assert.deepEqual(await googleEvents(page), [], 'recusa de campo não é conversão');
    assert.deepEqual(await metaEvents(page), PIXEL_PAGE_VIEW, 'recusa de campo não é Lead do Meta');
    await page.close();
  });

  test('texto do usuário nunca vira HTML', async () => {
    const { page } = await open();
    await page.evaluate(async () => {
      const { html, escapeHtml } = await import('/js/core/dom.js');
      window.__probe = [String(html`<b>${'<img src=x onerror=alert(1)>'}</b>`), escapeHtml(`"'&`)];
    });
    const [markup, escaped] = await page.evaluate(() => window.__probe);
    assert.equal(markup, '<b>&lt;img src=x onerror=alert(1)&gt;</b>');
    assert.equal(escaped, '&quot;&#39;&amp;');
    await page.close();
  });
});

describe('biblioteca de insights', () => {
  test('filtra por tema e mostra mais artigos', async () => {
    const { page } = await open({ path: '/insights' });
    const visible = () => page.locator('#insight-all .insight-card:visible').count();
    assert.equal(await visible(), 9);
    await page.click('#insight-more');
    assert.equal(await visible(), 17);
    assert.equal(await page.locator('#insight-more:visible').count(), 0);
    await page.click('#insight-filters button[data-topic="Stacks e plataformas"]');
    assert.equal(await visible(), 4);
    assert.equal(await page.locator('#insight-top:visible').count(), 0);
    assert.equal(await page.textContent('#insight-library-title'), 'Stacks e plataformas');
    await page.click('#insight-filters button[data-topic=""]');
    assert.equal(await visible(), 9);
    assert.equal(await page.locator('#insight-top:visible').count(), 1);
    await page.close();
  });
});

describe('navegação', () => {
  test('na home, marca no menu a seção visível', async () => {
    const { page } = await open();
    await page.locator('#solucoes').evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await page.waitForTimeout(400);
    assert.equal(await page.getAttribute('.nav-links a[href="/#solucoes"]', 'aria-current'), 'true');
    assert.equal(await page.locator('.nav-links a[aria-current]').count(), 1);
    await page.close();
  });
});

describe('hero', () => {
  test('troca a frase final do título, e o título acessível continua fixo', async () => {
    const { page } = await open();
    const first = await page.textContent('.hero-rotator-word');
    await page.waitForTimeout(3300);
    assert.notEqual(await page.textContent('.hero-rotator-word'), first);
    assert.equal(await page.textContent('.hero h1 .sr-only'), 'para o seu time.');
    assert.match(await page.textContent('.hero-sub'), /terceirização e outsourcing de TI/);
    await page.close();
  });
});

describe('movimento reduzido', () => {
  test('nada fica escondido, vídeo pausado, acordeão estático', async () => {
    const { page, problems } = await open({ reducedMotion: 'reduce' });
    assert.deepEqual(problems, []);
    assert.equal(await page.locator('.reveal, .is-pending').count(), 0);
    assert.equal(await page.$eval('#hero-video', (v) => v.paused), true);
    assert.equal(await page.$eval('#services', (el) => el.classList.contains('is-static')), true);
    assert.equal(await page.locator('.tile-matrix i.is-on').count(), 90);
    await page.close();
  });
});

describe('funções puras', () => {
  test('horas em comum, fusos, iniciais e embaralhamento', async () => {
    const { page } = await open();
    const result = await page.evaluate(async () => {
      const { sharedWorkHours, utcOffsetHours } = await import('/js/features/world-hours.js');
      const { initials } = await import('/js/features/squad.js');
      const { shuffle, feedWindow } = await import('/js/features/numbers.js');
      const jan = new Date(Date.UTC(2026, 0, 15, 12));
      const items = Array.from({ length: 50 }, (_, i) => i);
      return {
        sameZone: sharedWorkHours(-3, -3),
        london: sharedWorkHours(-3, 0),
        farAway: sharedWorkHours(-3, 9),
        spOffset: utcOffsetHours('America/Sao_Paulo', jan),
        nyOffset: utcOffsetHours('America/New_York', jan),
        unknownZone: utcOffsetHours('Mars/Base', jan),
        initials: ['UX/UI Designer', 'QA', 'Back-end', 'Automação de testes'].map(initials),
        shuffleKeepsItems: shuffle(items).sort((a, b) => a - b).join() === items.join(),
        shuffleIsPure: items[0] === 0 && items[49] === 49,
        feedShifts: feedWindow(1, 3)[1].role === feedWindow(0, 3)[0].role && feedWindow(0, 3)[2].role !== feedWindow(0, 3)[0].role,
      };
    });
    assert.deepEqual(result, {
      sameZone: 9, london: 6, farAway: 0,
      spOffset: -3, nyOffset: -5, unknownZone: null,
      initials: ['UU', 'QA', 'BE', 'AD'],
      shuffleKeepsItems: true, shuffleIsPure: true, feedShifts: true,
    });
    await page.close();
  });
});

test('medição: placeholder não dispara e a configuração real dispara conversão e generate_lead', async () => {
  const { page } = await open();
  const plan = await page.evaluate(async () => {
    const { measurementPlan, GOOGLE_TAGS } = await import('/js/features/gtag.js');
    const { firstTouch, describeOrigin } = await import('/js/features/analytics.js');
    const longId = 'a'.repeat(200);
    const touch = firstTouch(`https://www.devgo.digital/?gclid=${longId}&wbraid=wb.teste`, 'https://www.google.com/');
    return {
      live: measurementPlan(GOOGLE_TAGS),
      placeholder: measurementPlan({ adsId: 'AW-17010261251', adsSendTo: 'AW-17010261251/SUBSTITUIR_PELO_ROTULO', ga4MeasurementId: 'G-XXXXXXXX' }),
      empty: measurementPlan({ adsId: '', adsSendTo: '', ga4MeasurementId: '' }),
      ga4: measurementPlan({ adsId: 'AW-17010261251', adsSendTo: 'AW-17010261251/9K0qCNurzL8dEIP6j68_', ga4MeasurementId: 'G-ABC123' }),
      gclidLength: touch.gclid.length,
      source: touch.utm_source,
      origin: describeOrigin(touch, 'https://www.devgo.digital/'),
      dropped: firstTouch('https://www.devgo.digital/?gclid=<script>', '').gclid ?? '',
    };
  });
  assert.deepEqual(plan.live, { loadScript: true, configAds: true, conversion: true, generateLead: true, scriptId: 'AW-17010261251' });
  const configs = await page.evaluate(() => {
    const layer = /** @type {any[]} */ (/** @type {any} */ (window).dataLayer ?? []);
    return layer.flatMap((entry) => {
      const args = Array.from(entry);
      return args[0] === 'config' ? [String(args[1])] : [];
    });
  });
  assert.deepEqual(configs, ['AW-17010261251', 'G-9PW4DF4SWW'], 'page view do GA4 junto da tag de anúncios');
  assert.deepEqual(plan.placeholder, { loadScript: true, configAds: true, conversion: false, generateLead: false, scriptId: 'AW-17010261251' });
  assert.deepEqual(plan.empty, { loadScript: false, configAds: false, conversion: false, generateLead: false, scriptId: '' });
  assert.equal(plan.ga4.generateLead, true);
  assert.equal(plan.ga4.conversion, true);
  assert.equal(plan.gclidLength, 120);
  assert.equal(plan.source, 'google-ads');
  assert.match(plan.origin, new RegExp(`gclid: ${'a'.repeat(120)} · wbraid: wb.teste`));
  assert.ok(plan.origin.length <= 480);
  assert.equal(plan.dropped, '');
  const internal = await page.evaluate(async () => {
    const { isInternalTestEmail, reportLeadConversion } = await import('/js/features/gtag.js');
    const events = () => {
      const layer = /** @type {any[]} */ (/** @type {any} */ (window).dataLayer ?? []);
      return layer.flatMap((entry) => (Array.from(entry)[0] === 'event' ? [String(Array.from(entry)[1])] : []));
    };
    const countBefore = events().length;
    reportLeadConversion('daniel@nexco.cc');
    reportLeadConversion('  DANIEL@DEVGO.DIGITAL ');
    const afterInternal = events().length;
    reportLeadConversion('lead@empresa.com.br');
    return {
      blocked: ['daniel@nexco.cc', 'teste@devgo.digital', '  DANIEL@DEVGO.DIGITAL '].map((email) => isInternalTestEmail(email)),
      allowed: ['lead@empresa.com.br', 'a@fakedevgo.digital', 'a@fakenexco.cc', 'nexco.cc@gmail.com', 'devgo.digital@gmail.com', ''].map((email) => isInternalTestEmail(email)),
      countBefore,
      afterInternal,
      afterExternal: events(),
    };
  });
  assert.deepEqual(internal.blocked, [true, true, true]);
  assert.deepEqual(internal.allowed, [false, false, false, false, false, false]);
  assert.equal(internal.afterInternal, internal.countBefore, 'reportLeadConversion ignora e-mail interno');
  assert.deepEqual(internal.afterExternal.slice(internal.countBefore), ['generate_lead', 'conversion']);
  await page.close();
});

test('meta pixel: fallback público, PageView, noscript e bloqueio de e-mail interno', async () => {
  assert.equal(resolveMetaPixelId(undefined), DEFAULT_META_PIXEL_ID);
  assert.equal(resolveMetaPixelId(''), '');
  assert.equal(resolveMetaPixelId('   '), '');
  assert.equal(resolveMetaPixelId('SUBSTITUIR'), '');
  assert.equal(resolveMetaPixelId(' 123456789012345 '), '123456789012345');
  const noscript = `<noscript><img height="1" width="1" style="display:none" alt="" src="https://www.facebook.com/tr?id=${DEFAULT_META_PIXEL_ID}&amp;ev=PageView&amp;noscript=1"></noscript>`;
  for (const path of ['/', '/insights', '/politica-de-privacidade', '/pagina-que-nao-existe']) {
    const html = await (await fetch(new URL(path, server.url))).text();
    assert.match(html, new RegExp(`<meta name="devgo-meta-pixel" content="${DEFAULT_META_PIXEL_ID}">`), path);
    assert.ok(html.includes(noscript), path);
  }
  const privacy = await (await fetch(new URL('/politica-de-privacidade', server.url))).text();
  assert.match(privacy, /<time datetime="2026-12-16">16 de dezembro de 2026<\/time>/);
  assert.match(privacy, /<h2>13\. Pixel da Meta<\/h2>/);
  assert.match(privacy, /https:\/\/www\.facebook\.com\/privacy\/policy/);
  assert.match(privacy, /Não tomamos decisões automatizadas sobre você com base nesses dados\./);
  assert.match(privacy, /públicos de remarketing na Meta/);
  assert.doesNotMatch(privacy, /não os usamos para criar perfis de publicidade/);
  assert.doesNotMatch(privacy, /nem para remarketing/);
  const { page, problems } = await open({ path: '/insights/como-definir-a-senioridade' });
  assert.deepEqual(problems, []);
  assert.equal(await page.locator('script[data-devgo-meta-pixel]').getAttribute('src'), 'https://connect.facebook.net/en_US/fbevents.js');
  assert.deepEqual(await metaEvents(page), PIXEL_PAGE_VIEW);
  const afterInternal = await page.evaluate(async () => {
    const { reportMetaLead } = await import('/js/features/meta-pixel.js');
    reportMetaLead('qa@nexco.cc');
    reportMetaLead('  QA@DEVGO.DIGITAL ');
    const fbq = /** @type {any} */ (window).fbq;
    return fbq.queue.map((entry) => Array.from(entry).map((part) => String(part)));
  });
  assert.deepEqual(afterInternal, PIXEL_PAGE_VIEW, '@nexco.cc e @devgo.digital não disparam Lead');
  await page.close();
});

test('vercel.json: o domínio .vercel.app e os endereços antigos redirecionam (301) para www.devgo.digital', async () => {
  const { readFile } = await import('node:fs/promises');
  const config = JSON.parse(await readFile(new URL('../vercel.json', import.meta.url), 'utf8'));
  const csp = config.headers.flatMap((rule) => rule.headers).find((header) => header.key === 'Content-Security-Policy').value;
  const scriptSrc = csp.split(';').map((part) => part.trim()).find((part) => part.startsWith('script-src'));
  assert.match(scriptSrc, /https:\/\/www\.googletagmanager\.com/);
  assert.match(scriptSrc, /https:\/\/www\.googleadservices\.com/);
  assert.match(scriptSrc, /https:\/\/connect\.facebook\.net/);
  assert.match(csp, /img-src[^;]*https:\/\/www\.facebook\.com/);
  assert.match(csp, /img-src[^;]*https:\/\/connect\.facebook\.net/);
  assert.match(csp, /connect-src[^;]*https:\/\/connect\.facebook\.net/);
  assert.match(csp, /connect-src[^;]*https:\/\/www\.facebook\.com/);
  assert.doesNotMatch(scriptSrc, /unsafe-inline/);
  assert.match(csp, /https:\/\/va\.vercel-scripts\.com/);
  assert.match(csp, /https:\/\/challenges\.cloudflare\.com/);
  assert.match(csp, /https:\/\/www\.google-analytics\.com/);
  assert.match(csp, /https:\/\/analytics\.google\.com/);
  assert.match(csp, /https:\/\/\*\.google-analytics\.com/);
  assert.match(csp, /https:\/\/\*\.analytics\.google\.com/);
  const host = config.redirects.find((r) => r.has?.some((h) => h.type === 'host' && h.value === 'devgo-site-2026.vercel.app'));
  assert.ok(host?.permanent && host.destination === 'https://www.devgo.digital/:path*');
  for (const old of ['/especialidades', '/como-funciona', '/contato']) {
    assert.ok(config.redirects.some((r) => r.source === old && r.permanent), old);
  }
});
