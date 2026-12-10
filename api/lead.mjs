// Recebe o formulário de contato do site e cria um negócio no funil do Pipedrive.
// Roda como função serverless da Vercel (POST /api/lead).
//
// Variáveis de ambiente (Vercel → Settings → Environment Variables):
//   PIPEDRIVE_API_TOKEN    obrigatório: token de API de um usuário do Pipedrive
//   PIPEDRIVE_DOMAIN       opcional: subdomínio da conta (ex.: "devgo" para devgo.pipedrive.com)
//   PIPEDRIVE_OWNER_ID     opcional: id do usuário dono dos negócios
//   PIPEDRIVE_PIPELINE_ID  opcional: funil do negócio (padrão: 1, funil Devgo)
//   PIPEDRIVE_STAGE_ID     opcional: etapa do negócio (padrão: 7, etapa "Lead" do funil Devgo)
//   PIPEDRIVE_LABEL_IDS    opcional: ids numéricos de etiquetas de negócio, separados por vírgula
//   PIPEDRIVE_FIELD_EMPLOYEES  opcional: chave do campo personalizado "nº de funcionários" do negócio
//   TURNSTILE_SECRET_KEY   opcional: chave secreta do Cloudflare Turnstile (com ela, o captcha passa a ser exigido)
//
// Pessoas, organizações e negócios usam a API v2 do Pipedrive; notas continuam na v1.
//
// Fluxo: reaproveita pessoa (pelo e-mail) e, se a empresa veio no envio, a organização
// (pelo nome). Cria o negócio no funil e anexa uma nota com o perfil e a origem.
// Sem empresa, o negócio fica só na pessoa, com título "Nome · perfil".
// Pessoa existente não é alterada (sem PATCH/PUT). Se a busca ou a criação da pessoa
// falhar, o negócio ainda é criado com o que houver.

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const CALL_TIMEOUT_MS = 6000; // cada chamada ao Pipedrive; a função inteira tem folga dentro do limite da Vercel
const MIN_FILL_MS = 1500; // robôs enviam o formulário instantaneamente
const DEFAULT_PIPELINE_ID = 1; // funil "Devgo"
const DEFAULT_STAGE_ID = 7; // etapa "Lead", a primeira do funil Devgo
const LIMITS = { nome: 120, email: 160, telefone: 40, empresa: 160, funcionarios: 40, assunto: 200, perfil: 200, mensagem: 4000, origem: 500 };
/**
 * Valida e normaliza os dados do formulário.
 * @param {Record<string, unknown>} body
 * @returns {{ ok: true, data: Record<string, string> } | { ok: false, error: string }}
 */
export function validateLead(body) {
  /** @type {Record<string, string>} */
  const data = {};
  for (const [key, max] of Object.entries(LIMITS)) data[key] = String(body?.[key] ?? '').trim().slice(0, max);
  if (String(body?.website ?? '').trim()) return { ok: false, error: 'spam' }; // campo-isca, invisível para pessoas
  const elapsed = Number(body?.elapsed);
  // rápido demais para uma pessoa. Sem o tempo (página antiga em cache), segue: o campo-isca ainda filtra robôs
  if (Number.isFinite(elapsed) && elapsed < MIN_FILL_MS) return { ok: false, error: 'spam' };
  if (data.nome.length < 2 || !/\p{L}/u.test(data.nome)) return { ok: false, error: 'nome' };
  if (!EMAIL_PATTERN.test(data.email)) return { ok: false, error: 'email' };
  if (data.telefone.replace(/\D/g, '').length < 10) return { ok: false, error: 'telefone' };
  if (data.telefone.replace(/\D/g, '').length > 15) return { ok: false, error: 'telefone' };
  // Formulário curto manda `perfil`. Página antiga em cache ainda manda `assunto`.
  if (data.perfil && data.perfil.length < 2) return { ok: false, error: 'perfil' };
  const profile = data.perfil.length >= 2 ? data.perfil : data.assunto;
  if (profile.length < 2) return { ok: false, error: 'perfil' };
  data.perfil = profile;
  if (data.assunto.length < 2) data.assunto = profile;
  // Empresa, nº de funcionários e mensagem saíram do formulário. Se uma página
  // antiga ainda enviar, só entram quando o valor é utilizável.
  if (data.empresa && data.empresa.length < 2) return { ok: false, error: 'empresa' };
  if (data.funcionarios && data.funcionarios.length < 2) return { ok: false, error: 'funcionarios' };
  if (data.mensagem.length > 0 && data.mensagem.length < 10) return { ok: false, error: 'mensagem' }; // opcional: só valida o mínimo quando preenchida
  return { ok: true, data };
}

/** @param {string} text */
const escapeHtml = (text) => text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c);

/** Texto utilizável. @param {unknown} value */
const filled = (value) => String(value ?? '').trim();

/** Perfil pedido, vindo do campo novo ou do assunto da página antiga. @param {Record<string, string>} d */
const profileOf = (d) => filled(d.perfil) || filled(d.assunto);

/** Conteúdo da nota anexada ao lead. @param {Record<string, string>} d */
export function noteFor(d) {
  /** @type {[string, string][]} */
  const rows = [['Perfil', profileOf(d)]];
  if (filled(d.empresa).length >= 2) rows.push(['Empresa', d.empresa]);
  if (filled(d.funcionarios).length >= 2) rows.push(['Nº de funcionários', d.funcionarios]);
  rows.push(['Telefone', d.telefone], ['E-mail', d.email], ['Origem', d.origem || 'site devgo']);
  const mensagem = filled(d.mensagem);
  const body = mensagem ? `<p>${escapeHtml(mensagem).replace(/\n/g, '<br>')}</p>` : '';
  return `<p><b>Contato do site</b></p>${body}<p>${rows.map(([k, v]) => `<b>${k}:</b> ${escapeHtml(v)}`).join('<br>')}</p>`;
}

/** Título do negócio: empresa quando ela veio no envio; senão, a pessoa e o perfil. @param {Record<string, string>} d */
export function dealTitle(d) {
  const profile = profileOf(d);
  const company = filled(d.empresa);
  const title = company.length >= 2 ? `${company} · ${profile}` : `${filled(d.nome)} · ${profile}`;
  return title.slice(0, 250);
}

/**
 * Normaliza o subdomínio: aceita "devgo", "devgo.pipedrive.com" ou a URL completa.
 * @param {string | undefined} domain
 */
export function pipedriveHost(domain) {
  const sub = (domain ?? '').trim().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/\.pipedrive\.com$/, '');
  return sub ? `https://${sub}.pipedrive.com` : 'https://api.pipedrive.com';
}

/** Erro do Pipedrive com a etapa que falhou. O detalhe não entra no log (pode citar e-mail). */
export class PipedriveError extends Error {
  /**
   * @param {string} stage
   * @param {number} status
   * @param {string} [detail]
   * @param {{ person?: string, org?: string }} [meta]
   */
  constructor(stage, status, detail = '', meta = {}) {
    super(`Pipedrive ${stage}: ${status}`);
    this.stage = stage;
    this.status = status;
    this.detail = detail;
    this.person = meta.person ?? 'missing';
    this.org = meta.org ?? 'missing';
  }
}

/**
 * Uma linha JSON por pedido, sem nome, e-mail, telefone ou mensagem.
 * @param {Record<string, string | number | boolean | null | undefined>} entry
 */
export function logLead(entry) {
  /** @type {Record<string, string | number | boolean>} */
  const payload = { msg: 'lead' };
  for (const [key, value] of Object.entries(entry)) {
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') payload[key] = value;
  }
  const line = JSON.stringify(payload);
  if (entry.status === 'error' || entry.status === 'config') console.error(line);
  else console.log(line);
}

/**
 * Cria (ou reaproveita) organização e pessoa e cria o negócio com uma nota.
 * Não altera pessoa já existente. Não desiste do negócio se a pessoa faltar.
 * @param {Record<string, string>} d dados já validados
 * @param {{ token: string, domain?: string, ownerId?: string, pipelineId?: string, stageId?: string, labelIds?: string, employeesField?: string }} config
 * @param {typeof fetch} [http]
 * @returns {Promise<{ dealId: number, person: 'created' | 'reused' | 'missing', org: 'created' | 'reused' | 'missing', dealRetry: boolean }>}
 */
export async function createPipedriveLead(d, config, http = fetch) {
  const host = pipedriveHost(config.domain);
  /** @param {'v1' | 'v2'} version @param {string} path @param {object} [body] */
  const call = async (version, path, body) => {
    // api.pipedrive.com publica a v1 em /v1; o subdomínio da conta, em /api/v1. A v2 é /api/v2 nos dois.
    const prefix = version === 'v2' ? '/api/v2' : host === 'https://api.pipedrive.com' ? '/v1' : '/api/v1';
    const url = `${host}${prefix}${path}`;
    const headers = { 'x-api-token': config.token, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) };
    const signal = AbortSignal.timeout(CALL_TIMEOUT_MS);
    const response = await http(url, body ? { method: 'POST', headers, body: JSON.stringify(body), signal } : { headers, signal });
    const json = await response.json().catch(() => ({}));
    if (!response.ok || json.success === false) {
      const detail = String(json.error ?? json.error_info ?? json.code ?? '').slice(0, 180);
      throw new PipedriveError(`${version}${path.split('?')[0]}`, response.status, detail);
    }
    return json.data;
  };
  /** @param {string} path */
  const searchId = async (path) => (await call('v2', path))?.items?.[0]?.item?.id ?? null;
  const owner = config.ownerId ? { owner_id: Number(config.ownerId) } : {};

  /** @type {'created' | 'reused' | 'missing'} */
  let org = 'missing';
  /** @type {number | null} */
  let orgId = null;
  const orgPath = `/organizations/search?term=${encodeURIComponent(filled(d.empresa))}&exact_match=true&limit=1`;
  if (filled(d.empresa).length >= 2) {
    try {
      orgId = await searchId(orgPath);
    } catch {
      orgId = null; // busca caiu: tenta criar e, se duplicar, busca de novo
    }
    if (orgId) org = 'reused';
    else {
      try {
        orgId = (await call('v2', '/organizations', { name: d.empresa, ...owner }))?.id ?? null;
        if (orgId) org = 'created';
      } catch {
        try {
          orgId = await searchId(orgPath);
          if (orgId) org = 'reused';
        } catch {
          orgId = null; // segue sem organização; o negócio não pode parar aqui
        }
      }
    }
  }

  /** @type {'created' | 'reused' | 'missing'} */
  let person = 'missing';
  /** @type {number | null} */
  let personId = null;
  const personPath = `/persons/search?term=${encodeURIComponent(d.email)}&fields=email&exact_match=true&limit=1`;
  try {
    personId = await searchId(personPath);
  } catch {
    try {
      personId = await searchId(personPath); // a primeira busca falhou: tenta de novo antes de criar
    } catch {
      personId = null; // as duas buscas falharam
    }
  }
  if (personId) person = 'reused';
  else {
    try {
      const createdPerson = await call('v2', '/persons', {
        name: d.nome,
        emails: [{ value: d.email, primary: true, label: 'work' }],
        phones: [{ value: d.telefone, primary: true, label: 'work' }],
        ...(orgId ? { org_id: orgId } : {}),
        ...owner,
      });
      personId = createdPerson?.id ?? null;
      person = personId ? 'created' : 'missing';
    } catch {
      // e-mail duplicado, timeout depois da gravação ou busca que tinha falhado:
      // acha a pessoa e não a regrava (sem PATCH/PUT). Sem pessoa, o negócio segue.
      try {
        personId = await searchId(personPath);
      } catch {
        personId = null;
      }
      person = personId ? 'reused' : 'missing';
    }
  }

  const labels = (config.labelIds ?? '').split(',').map((s) => Number(s.trim())).filter((n) => Number.isInteger(n) && n > 0);
  /** @type {Record<string, unknown>} */
  const deal = {
    title: dealTitle(d),
    pipeline_id: Number(config.pipelineId) || DEFAULT_PIPELINE_ID,
    stage_id: Number(config.stageId) || DEFAULT_STAGE_ID,
    ...owner,
  };
  if (personId) deal.person_id = personId;
  if (orgId) deal.org_id = orgId;
  const extras = {
    ...(labels.length ? { label_ids: labels } : {}),
    ...(config.employeesField && filled(d.funcionarios).length >= 2 ? { custom_fields: { [config.employeesField]: d.funcionarios } } : {}),
  };
  /**
   * @param {unknown} error
   * @returns {never}
   */
  const failDeal = (error) => {
    if (error instanceof PipedriveError) throw new PipedriveError(error.stage, error.status, error.detail, { person, org });
    throw new PipedriveError('v2/deals', 0, '', { person, org });
  };
  let created;
  let dealRetry = false;
  const payload = Object.keys(extras).length ? { ...deal, ...extras } : deal;
  try {
    created = await call('v2', '/deals', payload);
  } catch (error) {
    // só repete sem etiqueta/campo quando o Pipedrive recusou o corpo (400). Timeout ou 5xx não repetem: o negócio pode já existir.
    const canRetry = Object.keys(extras).length > 0 && error instanceof PipedriveError && error.status === 400;
    if (!canRetry) failDeal(error);
    else {
      try {
        created = await call('v2', '/deals', deal);
        dealRetry = true;
      } catch (retryError) {
        failDeal(retryError);
      }
    }
  }
  if (!created?.id) throw new PipedriveError('v2/deals', 200, 'missing id', { person, org });
  try {
    await call('v1', '/notes', { content: noteFor(d), deal_id: created.id });
  } catch {
    // o negócio já existe; a nota é complemento e não entra no log com o texto da mensagem
  }
  return { dealId: created.id, person, org, dealRetry };
}

/**
 * Confere o token do Cloudflare Turnstile.
 * @param {string} secret @param {string} token @param {string} [ip] @param {typeof fetch} [http]
 */
export async function verifyTurnstile(secret, token, ip, http = fetch) {
  if (!token) return false;
  const form = new URLSearchParams({ secret, response: token, ...(ip ? { remoteip: ip } : {}) });
  const response = await http('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body: form });
  const json = await response.json().catch(() => ({}));
  return json.success === true;
}

/**
 * Handler da Vercel.
 * O terceiro argumento só existe para os testes injetarem o fetch; a Vercel chama com (req, res).
 * @param {{ method?: string, body?: unknown, headers?: Record<string, string | string[] | undefined> }} req
 * @param {{ status: (code: number) => { json: (body: object) => void, end?: () => void }, setHeader: (k: string, v: string) => void, end?: () => void }} res
 * @param {typeof fetch} [http]
 */
export default async function handler(req, res, http = fetch) {
  const request = typeof http === 'function' ? http : fetch;
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') {
    logLead({ status: 'method' });
    return res.status(405).json({ ok: false, error: 'method' });
  }
  let body;
  try {
    body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body ?? {});
  } catch {
    logLead({ status: 'invalid', field: 'json' });
    return res.status(400).json({ ok: false, error: 'json' });
  }
  const result = validateLead(/** @type {Record<string, unknown>} */ (body));
  if (!result.ok) {
    if (result.error === 'spam') {
      // 204, sem corpo: não é {ok:true} (isso dispararia generate_lead) e não cita spam, honeypot nem o campo.
      // 2xx para um robô que só olha "deu erro?"; o cliente só converte em 200 com {ok:true}.
      logLead({ status: 'spam' });
      const reply = res.status(204);
      if (typeof reply.end === 'function') reply.end();
      return undefined;
    }
    logLead({ status: 'invalid', field: result.error });
    return res.status(400).json({ ok: false, error: result.error });
  }
  // o captcha só é exigido com as duas chaves: a pública (no build) e a secreta (aqui)
  const captchaSecret = process.env.TURNSTILE_SECRET_KEY;
  if (captchaSecret && process.env.TURNSTILE_SITE_KEY) {
    const forwarded = req.headers?.['x-forwarded-for'];
    const ip = String(Array.isArray(forwarded) ? forwarded[0] : forwarded ?? '').split(',')[0].trim();
    const human = await verifyTurnstile(captchaSecret, String(/** @type {Record<string, unknown>} */ (body).turnstile ?? ''), ip).catch(() => false);
    if (!human) {
      logLead({ status: 'captcha' });
      return res.status(400).json({ ok: false, error: 'captcha' });
    }
  }
  const token = process.env.PIPEDRIVE_API_TOKEN;
  if (!token) {
    logLead({ status: 'config' });
    return res.status(503).json({ ok: false, error: 'config' });
  }
  try {
    const created = await createPipedriveLead(result.data, {
      token,
      domain: process.env.PIPEDRIVE_DOMAIN,
      ownerId: process.env.PIPEDRIVE_OWNER_ID,
      pipelineId: process.env.PIPEDRIVE_PIPELINE_ID,
      stageId: process.env.PIPEDRIVE_STAGE_ID,
      labelIds: process.env.PIPEDRIVE_LABEL_IDS,
      employeesField: process.env.PIPEDRIVE_FIELD_EMPLOYEES,
    }, request);
    logLead({
      status: 'created',
      person: created.person,
      org: created.org,
      dealId: created.dealId,
      ...(created.dealRetry ? { dealRetry: true } : {}),
    });
    return res.status(200).json({ ok: true });
  } catch (error) {
    const stage = error instanceof PipedriveError ? error.stage : 'unknown';
    const httpStatus = error instanceof PipedriveError ? error.status : 0;
    const person = error instanceof PipedriveError ? error.person : 'missing';
    const org = error instanceof PipedriveError ? error.org : 'missing';
    logLead({ status: 'error', person, org, stage, httpStatus });
    return res.status(502).json({ ok: false, error: 'crm' });
  }
}
