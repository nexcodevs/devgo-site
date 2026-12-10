// Testes da função /api/lead (Pipedrive) com o fetch simulado.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import handler, { validateLead, createPipedriveLead, noteFor, dealTitle, pipedriveHost, verifyTurnstile } from '../api/lead.mjs';

const VALID = { nome: 'Ana', email: 'ana@empresa.com', telefone: '(11) 99999-0000', empresa: 'Acme', funcionarios: '51 a 200', assunto: 'Alocar 2 devs', mensagem: 'Precisamos de dois devs sênior.', origem: 'https://devgo.digital/', elapsed: 8000 };
const SHORT = { nome: 'Ana', email: 'ana@empresa.com', telefone: '(11) 99999-0000', perfil: 'Dev back-end', origem: 'https://devgo.digital/', elapsed: 8000 };

/** fetch falso que registra as chamadas e responde por rota */
function fakeFetch(routes) {
  const calls = [];
  const http = async (url, init = {}) => {
    const { pathname } = new URL(url);
    const version = pathname.startsWith('/api/v2') ? 'v2' : 'v1';
    const path = pathname.replace(/^(\/api)?\/v[12]/, '');
    const method = init.method ?? 'GET';
    calls.push({ version, path, method, url, headers: init.headers ?? {}, body: init.body ? JSON.parse(init.body) : null });
    const route = routes[`${init.method ?? 'GET'} ${version} ${path}`];
    if (route instanceof Error) return { ok: false, status: 410, json: async () => ({ success: false, error: route.message }) };
    return { ok: true, status: 200, json: async () => ({ success: true, data: route ?? null }) };
  };
  return { http, calls };
}

test('valida os campos e barra o campo-isca', () => {
  assert.equal(validateLead(VALID).ok, true);
  assert.deepEqual(validateLead({ ...VALID, email: 'ana@' }), { ok: false, error: 'email' });
  assert.deepEqual(validateLead({ ...VALID, telefone: '123' }), { ok: false, error: 'telefone' });
  assert.deepEqual(validateLead({ ...VALID, website: 'http://spam' }), { ok: false, error: 'spam' });
  assert.deepEqual(validateLead({ ...VALID, elapsed: 400 }), { ok: false, error: 'spam' });
  assert.equal(validateLead({ ...VALID, elapsed: undefined }).ok, true, 'página antiga em cache, sem o tempo, não perde o lead');
  assert.deepEqual(validateLead({ ...VALID, nome: '1' }), { ok: false, error: 'nome' });
  assert.equal(validateLead({ ...VALID, mensagem: '' }).ok, true, 'mensagem é opcional: vazia não barra o lead');
  assert.deepEqual(validateLead({ ...VALID, mensagem: 'curta' }), { ok: false, error: 'mensagem' }, 'se preenchida, ainda exige o mínimo');
});

test('formulário curto exige o perfil e trata empresa, funcionários e mensagem como opcionais', () => {
  const lead = validateLead(SHORT);
  assert.equal(lead.ok, true);
  if (!lead.ok) return;
  assert.equal(lead.data.perfil, 'Dev back-end');
  assert.equal(lead.data.assunto, 'Dev back-end', 'o perfil também preenche o assunto usado no negócio');
  assert.equal(lead.data.empresa, '');
  assert.equal(lead.data.funcionarios, '');
  assert.equal(lead.data.mensagem, '');
  const legacy = validateLead({ ...VALID, perfil: '' });
  assert.equal(legacy.ok, true);
  if (legacy.ok) assert.equal(legacy.data.perfil, VALID.assunto, 'página antiga em cache ainda entra pelo assunto');
  assert.equal(validateLead({ ...VALID, empresa: '', funcionarios: '', mensagem: '', assunto: '', perfil: 'QA' }).ok, true);
  assert.deepEqual(validateLead({ ...SHORT, perfil: '' }), { ok: false, error: 'perfil' });
  assert.deepEqual(validateLead({ ...SHORT, perfil: 'A' }), { ok: false, error: 'perfil' });
  assert.deepEqual(validateLead({ ...SHORT, empresa: 'A' }), { ok: false, error: 'empresa' });
  assert.equal(dealTitle({ nome: 'Ana', perfil: 'Dev back-end', empresa: '' }), 'Ana · Dev back-end');
  assert.equal(dealTitle(VALID), 'Acme · Alocar 2 devs');
  const note = noteFor({ ...SHORT, perfil: '<b>QA</b>', empresa: '', mensagem: '' });
  assert.match(note, /Perfil/);
  assert.match(note, /&lt;b&gt;QA&lt;\/b&gt;/);
  assert.doesNotMatch(note, /Empresa/);
  assert.doesNotMatch(note, /funcionários/);
  assert.match(noteFor(VALID), /<b>Empresa:<\/b> Acme/);
  assert.match(noteFor(VALID), /Precisamos de dois devs/);
});

test('formulário curto cria a pessoa e o negócio sem organização nem campo de funcionários', async () => {
  const { http, calls } = fakeFetch({
    'GET v2 /persons/search': { items: [] },
    'POST v2 /persons': { id: 22 },
    'POST v2 /deals': { id: 910 },
    'POST v1 /notes': { id: 33 },
  });
  const lead = validateLead(SHORT);
  assert.equal(lead.ok, true);
  if (!lead.ok) return;
  const created = await createPipedriveLead(lead.data, { token: 't', employeesField: 'custom_x' }, http);
  assert.equal(created.dealId, 910);
  assert.deepEqual([created.person, created.org], ['created', 'missing']);
  assert.equal(calls.some((c) => c.path.startsWith('/organizations')), false);
  const deal = calls.find((c) => c.path === '/deals').body;
  assert.equal(deal.title, 'Ana · Dev back-end');
  assert.equal(deal.org_id, undefined);
  assert.equal(deal.person_id, 22);
  assert.equal(deal.custom_fields, undefined);
  assert.equal(deal.pipeline_id, 1);
  assert.equal(deal.stage_id, 7);
  const person = calls.find((c) => c.path === '/persons' && c.body).body;
  assert.deepEqual(person.phones, [{ value: '(11) 99999-0000', primary: true, label: 'work' }]);
  assert.equal(person.org_id, undefined);
  const note = calls.find((c) => c.path === '/notes').body.content;
  assert.match(note, /Dev back-end/);
  assert.doesNotMatch(note, /Empresa/);
});

test('aceita o subdomínio em qualquer formato', () => {
  assert.equal(pipedriveHost(undefined), 'https://api.pipedrive.com');
  for (const v of ['devgo', 'devgo.pipedrive.com', 'https://devgo.pipedrive.com/']) assert.equal(pipedriveHost(v), 'https://devgo.pipedrive.com');
});

test('cria organização, pessoa, negócio no funil e nota quando nada existe', async () => {
  const { http, calls } = fakeFetch({
    'GET v2 /organizations/search': { items: [] },
    'POST v2 /organizations': { id: 11 },
    'GET v2 /persons/search': { items: [] },
    'POST v2 /persons': { id: 22 },
    'POST v2 /deals': { id: 901 },
    'POST v1 /notes': { id: 33 },
  });
  const id = await createPipedriveLead(VALID, { token: 't0k', ownerId: '7', labelIds: '4, x' }, http);
  assert.equal(id.dealId, 901);
  assert.deepEqual([id.person, id.org], ['created', 'created']);
  const deal = calls.find((c) => c.path === '/deals').body;
  assert.deepEqual(deal, { title: 'Acme · Alocar 2 devs', person_id: 22, org_id: 11, pipeline_id: 1, stage_id: 7, owner_id: 7, label_ids: [4] });
  assert.equal(calls.find((c) => c.path === '/deals').version, 'v2');
  assert.equal(calls.find((c) => c.path === '/notes').body.deal_id, 901);
  assert.equal(calls.some((c) => c.path === '/leads'), false);
  assert.deepEqual(calls.find((c) => c.path === '/persons' && c.body).body.emails, [{ value: 'ana@empresa.com', primary: true, label: 'work' }]);
  assert.ok(calls.every((c) => c.headers['x-api-token'] === 't0k' && !c.url.includes('t0k')));
});

test('reaproveita pessoa e organização existentes', async () => {
  const { http, calls } = fakeFetch({
    'GET v2 /organizations/search': { items: [{ item: { id: 5 } }] },
    'GET v2 /persons/search': { items: [{ item: { id: 6 } }] },
    'POST v2 /deals': { id: 902 },
  });
  const reused = await createPipedriveLead(VALID, { token: 't', pipelineId: '3', stageId: '15' }, http);
  assert.deepEqual([reused.person, reused.org], ['reused', 'reused']);
  assert.equal(calls.some((c) => c.body && (c.path === '/organizations' || c.path === '/persons')), false);
  assert.equal(calls.some((c) => c.method === 'PATCH' || c.method === 'PUT'), false, 'pessoa existente não é alterada');
  const deal = calls.find((c) => c.path === '/deals').body;
  assert.deepEqual([deal.person_id, deal.org_id, deal.pipeline_id, deal.stage_id], [6, 5, 3, 15]);
});

test('busca e nota com falha não derrubam o negócio; campo extra recusado é descartado', async () => {
  const { http, calls } = fakeFetch({
    'GET v2 /organizations/search': new Error('gone'),
    'POST v2 /organizations': { id: 1 },
    'GET v2 /persons/search': new Error('gone'),
    'POST v2 /persons': { id: 2 },
    'POST v1 /notes': new Error('nope'),
  });
  let leadCalls = 0;
  const wrapped = async (url, init) => {
    if (url.includes('/deals')) { leadCalls++; const body = JSON.parse(init.body); if (body.custom_fields) return { ok: false, status: 400, json: async () => ({ success: false, error: 'bad field' }) }; return { ok: true, status: 200, json: async () => ({ success: true, data: { id: 903 } }) }; }
    return http(url, init);
  };
  assert.equal((await createPipedriveLead(VALID, { token: 't', employeesField: 'custom_x' }, wrapped)).dealId, 903);
  assert.equal(leadCalls, 2);
  assert.ok(calls.some((c) => c.path === '/notes'));
});

test('turnstile: confere o token no Cloudflare', async () => {
  const ok = async (url, init) => ({ json: async () => ({ success: String(init.body).includes('response=good') }) });
  assert.equal(await verifyTurnstile('s', 'good', '1.1.1.1', ok), true);
  assert.equal(await verifyTurnstile('s', 'bad', '', ok), false);
  assert.equal(await verifyTurnstile('s', '', '', ok), false);
});

test('nota escapa o texto do usuário', () => {
  assert.match(noteFor({ ...VALID, mensagem: '<script>x</script>' }), /&lt;script&gt;/);
});

test('handler: método, validação e token ausente', async () => {
  const res = () => { const r = { code: 0, body: null, headers: {}, ended: false }; return Object.assign(r, { setHeader: (k, v) => { r.headers[k] = v; }, status: (c) => { r.code = c; return { json: (b) => { r.body = b; }, end: () => { r.ended = true; } }; } }); };
  let r = res(); await handler({ method: 'GET' }, r); assert.equal(r.code, 405);
  r = res(); await handler({ method: 'POST', body: { ...VALID, email: 'x' } }, r); assert.equal(r.code, 400);
  r = res(); await handler({ method: 'POST', body: { ...VALID, website: 'bot' } }, r); assert.equal(r.code, 204); assert.notEqual(r.body?.ok, true); assert.equal(r.ended, true);
  r = res(); await handler({ method: 'POST', body: { ...VALID, elapsed: 400 } }, r); assert.equal(r.code, 204); assert.notEqual(r.body?.ok, true);
  r = res(); await handler({ method: 'POST', body: '{quebrado' }, r); assert.equal(r.code, 400);
  const saved = process.env.PIPEDRIVE_API_TOKEN; delete process.env.PIPEDRIVE_API_TOKEN;
  r = res(); await handler({ method: 'POST', body: VALID }, r); assert.equal(r.code, 503);
  if (saved) process.env.PIPEDRIVE_API_TOKEN = saved;
});

/** fetch que responde cada chamada na ordem, para falha, duplicata e nova busca */
function scriptedFetch(steps) {
  const calls = [];
  let index = 0;
  const http = async (url, init = {}) => {
    const { pathname } = new URL(url);
    const version = pathname.startsWith('/api/v2') ? 'v2' : 'v1';
    const path = pathname.replace(/^(\/api)?\/v[12]/, '');
    const method = init.method ?? 'GET';
    calls.push({ version, path, method, body: init.body ? JSON.parse(init.body) : null });
    const step = steps[index++] ?? { status: 500, error: 'unexpected' };
    const status = step.status ?? 200;
    const ok = status < 400;
    return {
      ok,
      status,
      json: async () => (step.json ?? { success: ok, data: step.data ?? null, ...(step.error ? { error: step.error } : {}) }),
    };
  };
  return { http, calls, get index() { return index; } };
}

const found = (id) => ({ data: { items: [{ item: { id } }] } });
const PII = [VALID.nome, VALID.email, VALID.telefone, VALID.mensagem];

test('busca da pessoa que falha é repetida e o negócio usa quem foi encontrado', async () => {
  const { http, calls } = scriptedFetch([
    { json: found(23) },
    { status: 503, error: 'search down' },
    { json: found(31) },
    { data: { id: 901 } },
    { data: { id: 33 } },
  ]);
  const created = await createPipedriveLead(VALID, { token: 't' }, http);
  assert.equal(created.dealId, 901);
  assert.equal(created.person, 'reused');
  assert.equal(calls.filter((c) => c.path === '/persons').length, 0, 'não cria outra pessoa');
  assert.equal(calls.find((c) => c.path === '/deals').body.person_id, 31);
  assert.equal(calls.find((c) => c.path === '/deals').body.pipeline_id, 1);
  assert.equal(calls.find((c) => c.path === '/deals').body.stage_id, 7);
  assert.equal(calls.some((c) => c.method === 'PATCH' || c.method === 'PUT'), false);
});

test('e-mail duplicado busca a pessoa de novo e cria o negócio sem regravá-la', async () => {
  const { http, calls } = scriptedFetch([
    { json: found(23) },
    { json: { data: { items: [] } } },
    { status: 400, error: 'duplicate email already exists' },
    { json: found(31) },
    { data: { id: 904 } },
    { data: { id: 34 } },
  ]);
  const created = await createPipedriveLead(VALID, { token: 't' }, http);
  assert.deepEqual([created.dealId, created.person, created.org], [904, 'reused', 'reused']);
  assert.equal(calls.filter((c) => c.path === '/persons' && c.method === 'POST').length, 1, 'uma tentativa de criar, nenhuma correção depois');
  assert.equal(calls.find((c) => c.path === '/deals').body.person_id, 31);
  assert.equal(calls.some((c) => c.method === 'PATCH' || c.method === 'PUT'), false);
});

test('sem pessoa mesmo assim cria o negócio e registra que ela faltou', async () => {
  const { http, calls } = scriptedFetch([
    { json: found(23) },
    { json: { data: { items: [] } } },
    { status: 500, error: 'person down' },
    { json: { data: { items: [] } } },
    { data: { id: 905 } },
    { data: { id: 35 } },
  ]);
  const created = await createPipedriveLead(VALID, { token: 't' }, http);
  assert.equal(created.dealId, 905);
  assert.equal(created.person, 'missing');
  assert.equal(calls.find((c) => c.path === '/deals').body.person_id, undefined);
  assert.equal(calls.find((c) => c.path === '/deals').body.org_id, 23);
});

test('falha ao criar o negócio informa a etapa e o status, sem dado pessoal no log', async () => {
  const { http, calls } = scriptedFetch([
    { json: found(23) },
    { json: found(31) },
    { status: 400, error: `stage invalid for ${VALID.email}` },
  ]);
  await assert.rejects(createPipedriveLead(VALID, { token: 't' }, http), (error) => {
    assert.equal(error.stage, 'v2/deals');
    assert.equal(error.status, 400);
    assert.equal(error.person, 'reused');
    assert.equal(error.message.includes(VALID.email), false);
    return true;
  });
  assert.equal(calls.some((c) => c.path === '/notes'), false);
  assert.equal(calls.filter((c) => c.path === '/deals').length, 1, '400 sem campo extra não repete o negócio');

  const logs = [];
  const original = console.error;
  console.error = (line) => logs.push(String(line));
  const saved = process.env.PIPEDRIVE_API_TOKEN;
  process.env.PIPEDRIVE_API_TOKEN = 't';
  try {
    const response = () => {
      const r = { code: 0, body: null };
      return Object.assign(r, { setHeader: () => {}, status: (c) => { r.code = c; return { json: (b) => { r.body = b; }, end: () => {} }; } });
    };
    const r = response();
    const script = scriptedFetch([
      { json: found(23) },
      { json: found(31) },
      { status: 400, error: `stage invalid for ${VALID.email}` },
    ]);
    await handler({ method: 'POST', body: VALID }, r, script.http);
    assert.equal(r.code, 502);
    assert.deepEqual(r.body, { ok: false, error: 'crm' });
    const line = JSON.parse(logs.at(-1));
    assert.deepEqual(line, { msg: 'lead', status: 'error', person: 'reused', org: 'reused', stage: 'v2/deals', httpStatus: 400 });
    for (const secret of PII) assert.equal(JSON.stringify(line).includes(secret), false);
  } finally {
    console.error = original;
    if (saved === undefined) delete process.env.PIPEDRIVE_API_TOKEN;
    else process.env.PIPEDRIVE_API_TOKEN = saved;
  }
});

test('honeypot não devolve {ok:true} e o log não leva dado pessoal', async () => {
  const logs = [];
  const original = console.log;
  console.log = (line) => logs.push(String(line));
  try {
    const response = () => {
      const r = { code: 0, body: null, ended: false };
      return Object.assign(r, { setHeader: () => {}, status: (c) => { r.code = c; return { json: (b) => { r.body = b; }, end: () => { r.ended = true; } }; } });
    };
    const r = response();
    await handler({ method: 'POST', body: { ...VALID, website: 'http://spam.example' } }, r);
    assert.equal(r.code, 204);
    assert.equal(r.ended, true);
    assert.notEqual(r.body?.ok, true);
    const line = JSON.parse(logs.at(-1));
    assert.deepEqual(line, { msg: 'lead', status: 'spam' });
    for (const secret of PII) assert.equal(JSON.stringify(line).includes(secret), false);
    assert.equal(logs.length, 1, 'uma linha por chamada');
  } finally {
    console.log = original;
  }
});
