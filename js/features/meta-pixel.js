// @ts-check
/**
 * Meta Pixel (fbevents.js).
 *
 * O ID é gravado no HTML pelo build, a partir de NEXT_PUBLIC_META_PIXEL_ID.
 * Se a variável não está definida, o build usa o pixel público da Devgo.
 * Se está vazia ou não é numérica, a meta fica vazia: esta feature não
 * carrega script, não dispara evento e não lança erro.
 *
 * PageView sai na carga de cada página. `fbq('track', 'Lead')` só depois
 * de POST /api/lead com status 200 e ok === true — o mesmo ponto do Google
 * Ads e do `generate_lead` do GA4. E-mail interno (@devgo.digital ou
 * @nexco.cc) não dispara Lead; a regra é `isInternalTestEmail`.
 */

import { isInternalTestEmail } from './gtag.js';

/** Pixel público da Devgo. Vale quando NEXT_PUBLIC_META_PIXEL_ID não está definida. */
export const DEFAULT_META_PIXEL_ID = '1003443792486932';

const SCRIPT_SRC = 'https://connect.facebook.net/en_US/fbevents.js';
const PIXEL_ID_PATTERN = /^\d{5,20}$/;

/**
 * ID que o build grava na página.
 * `undefined` (variável ausente) cai no pixel público. String vazia ou inválida não carrega.
 * @param {string | undefined} raw
 */
export function resolveMetaPixelId(raw) {
  const value = (raw === undefined ? DEFAULT_META_PIXEL_ID : raw).trim();
  return PIXEL_ID_PATTERN.test(value) ? value : '';
}

/** ID já gravado no HTML. Não reaplica o fallback: isso é papel do build. */
export function readMetaPixelId() {
  const content = document.querySelector('meta[name="devgo-meta-pixel"]')?.getAttribute('content');
  if (typeof content !== 'string') return '';
  const value = content.trim();
  return PIXEL_ID_PATTERN.test(value) ? value : '';
}

/** Stub oficial do pixel: enfileira as chamadas até o fbevents.js assumir. @param {any} w */
function ensureFbq(w) {
  if (typeof w.fbq === 'function') return w.fbq;
  /** @type {any} */
  const stub = function stub() {
    const fn = /** @type {any} */ (stub);
    if (typeof fn.callMethod === 'function') fn.callMethod.apply(fn, arguments);
    else fn.queue.push(arguments);
  };
  w.fbq = stub;
  if (!w._fbq) w._fbq = stub;
  stub.push = stub;
  stub.loaded = true;
  stub.version = '2.0';
  stub.queue = [];
  return stub;
}

/** Carrega o pixel e dispara PageView. Sem efeito quando não há ID utilizável. */
export function initMetaPixel() {
  try {
    const id = readMetaPixelId();
    if (!id) return;
    const w = /** @type {any} */ (window);
    if (w.__devgoMetaPixel) return;
    w.__devgoMetaPixel = true;
    const fbq = ensureFbq(w);
    if (!document.querySelector('script[data-devgo-meta-pixel]')) {
      const script = document.createElement('script');
      script.async = true;
      script.dataset.devgoMetaPixel = 'true';
      script.src = SCRIPT_SRC;
      document.head.append(script);
    }
    fbq('init', id);
    fbq('track', 'PageView');
  } catch { /* medição nunca derruba a página */ }
}

/**
 * Lead do formulário. Só chamar no sucesso confirmado pelo servidor.
 * E-mail interno não dispara. ID vazio não dispara. Não lança erro.
 * @param {string} [email]
 */
export function reportMetaLead(email) {
  try {
    if (isInternalTestEmail(email)) return;
    if (!readMetaPixelId()) return;
    const fbq = /** @type {any} */ (window).fbq;
    if (typeof fbq !== 'function') return;
    fbq('track', 'Lead');
  } catch { /* medição nunca derruba o formulário */ }
}
