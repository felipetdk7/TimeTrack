// Block 2 integration tests: in-memory D1 and mocked Google Calendar.
// Run: node --import tsx scripts/ux-block2.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { getPlatformProxy } from 'wrangler';
import worker from '../worker/index';
import { encryptSecret } from '../worker/lib/crypto';
import { bogotaDateString } from '../worker/lib/bogota';
import { matchEventToCatalog, calendarHistoryKey } from '../worker/lib/calendar-parser';

const root = path.resolve(import.meta.dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'timetrack-ux2-'));
const configPath = path.join(tmp, 'wrangler.toml');
fs.writeFileSync(
  configPath,
  'name = "timetrack-test"\ncompatibility_date = "2025-02-10"\n[[d1_databases]]\nbinding = "DB"\ndatabase_name = "test"\ndatabase_id = "00000000-0000-0000-0000-000000000002"\n'
);

function splitSql(sql: string) {
  const out: string[] = [];
  let current = '';
  for (const line of sql.split('\n')) {
    if (line.trim().startsWith('--')) continue;
    current += line + '\n';
    if (line.trim().endsWith(';')) {
      if (/CREATE\s+TRIGGER/i.test(current) && !/END;\s*$/.test(current)) continue;
      out.push(current.trim());
      current = '';
    }
  }
  if (current.trim()) out.push(current.trim());
  return out;
}

let passed = 0;
async function test(name: string, fn: () => Promise<void> | void) {
  try {
    await fn();
    passed++;
    console.log('ok - ' + name);
  } catch (error) {
    console.error('FAIL - ' + name);
    throw error;
  }
}

const proxy = await getPlatformProxy<any>({ configPath, persist: false, remoteBindings: false, envFiles: [] });
const db = proxy.env.DB;
const secret = randomBytes(32).toString('hex');
const env: any = {
  DB: db,
  ENVIRONMENT: 'development',
  SESSION_SECRET: secret,
  ADMIN_EMAILS: 'admin.prueba@theideasfactory.com.co',
  ALLOWED_DOMAIN: 'theideasfactory.com.co',
  ASSETS: { fetch: async () => new Response('asset') },
};
const ctx: any = { waitUntil() {}, passOnException() {}, props: {} };
const originalFetch = globalThis.fetch;

let googleEvents: Array<{ id: string; summary: string; start: any; end: any }> = [];
function event(id: string, summary: string, startHour: number, endHour: number, date: string) {
  const hh = (h: number) => String(Math.floor(h)).padStart(2, '0') + ':' + (h % 1 ? '30' : '00');
  return {
    id,
    summary,
    start: { dateTime: date + 'T' + hh(startHour) + ':00-05:00' },
    end: { dateTime: date + 'T' + hh(endHour) + ':00-05:00' },
  };
}
globalThis.fetch = (async (input: any) => {
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
  if (url.hostname === 'www.googleapis.com' && url.pathname.includes('/calendar/')) {
    return Response.json({ items: googleEvents });
  }
  throw new Error('Unexpected external request in test: ' + url.hostname);
}) as typeof fetch;

async function sql(query: string, ...args: any[]): Promise<any[]> {
  const stmt = db.prepare(query);
  return (await (args.length ? stmt.bind(...args) : stmt).run()).results || [];
}

type User = { id: string; cookie: string; token: string };
async function api(user: User | null, method: string, route: string, body?: unknown) {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (user) headers.cookie = user.cookie;
  const res = await worker.fetch(
    new Request('http://localhost' + route, {
      method,
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    }) as any,
    env,
    ctx
  );
  const text = await res.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { json = text; }
  return { status: res.status, json, res };
}
async function tool(user: User, name: string, args: Record<string, unknown>) {
  const res = await worker.fetch(
    new Request('http://localhost/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + user.token },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
    }) as any,
    env,
    ctx
  );
  const result = ((await res.json()) as any).result;
  return { ...JSON.parse(result.content[0].text), isError: Boolean(result.isError) };
}
async function login(name: string): Promise<User> {
  const r = await api(null, 'POST', '/api/auth/dev-login', { email: name + '.prueba@theideasfactory.com.co' });
  assert.equal(r.status, 200);
  const cookie = (r.res as any).headers.get('set-cookie').split(';')[0];
  const user = { id: r.json.user.id, cookie, token: '' };
  const t = await api(user, 'POST', '/api/tokens', { name: 'test' });
  user.token = t.json.token;
  return user;
}
async function applyAll() {
  const files = fs.readdirSync(path.join(root, 'migrations')).filter((f) => f.endsWith('.sql')).sort();
  for (const file of files.filter((f) => f < '0007')) {
    await db.batch(splitSql(fs.readFileSync(path.join(root, 'migrations', file), 'utf8')).map((s) => db.prepare(s)));
  }
  return files;
}

const today = bogotaDateString(0);
const yesterday = bogotaDateString(-1);
const twoAgo = bogotaDateString(-2);
const closedDay = bogotaDateString(-9);

try {
  const files = await applyAll();

  // Catalog
  await sql("INSERT INTO clients(id,name) VALUES ('c-att','ATT'),('c-tif','TIF'),('c-bml','BML')");
  await sql(`INSERT INTO projects(id,client_id,name,active) VALUES
    ('p-att','c-att','ATT - GROWTH WEB',1),
    ('p-att2','c-att','ATT - OTRO',1),
    ('p-tif','c-tif','TIF-GENERAL',1),
    ('p-bml','c-bml','BML - Web',1),
    ('p-hist','c-tif','TIF - Historial',1)`);
  await sql("INSERT INTO tasks(id,project_id,name,estimated_hours) VALUES ('t-seo','p-tif','Validaciones SEO',0),('t-att','p-att','Reportes ATT',0)");

  // Data that exists before 0007: must survive the additive migration.
  const ana = await login('ana');
  const bruno = await login('bruno');
  const admin = await login('admin');
  for (const u of [ana, bruno, admin]) {
    await sql(
      'UPDATE users SET google_access_token_enc=?, token_expires_at=? WHERE id=?',
      await encryptSecret('fake-google-token', secret), Date.now() + 3600_000, u.id
    );
  }
  // Felipe's real case: 3 entries for "Validaciones SEO" in TIF-GENERAL, learned rule saved without the suffix.
  for (let i = 0; i < 3; i++) {
    await sql(
      `INSERT INTO time_entries(id,user_id,project_id,task_id,description,started_at,ended_at,duration_seconds,source)
       VALUES (?,?,?,?,?,?,?,?, 'manual')`,
      'seo-' + i, ana.id, 'p-tif', 't-seo', 'Validaciones SEO',
      '2026-12-0' + (i + 1) + 'T10:00:00-05:00', '2026-12-0' + (i + 1) + 'T11:00:00-05:00', 3600
    );
  }
  await sql(
    "INSERT INTO calendar_match_rules(id,user_id,pattern_type,pattern_key,project_id,task_id,hit_count,updated_at) VALUES ('r-seo',?,'exact_title','validaciones seo','p-tif','t-seo',3,?)",
    ana.id, new Date().toISOString()
  );
  const before = {
    entries: (await sql('SELECT * FROM time_entries ORDER BY id')).map(({ confirm_batch_id, ...rest }) => rest),
    rules: await sql('SELECT * FROM calendar_match_rules ORDER BY id'),
    tasks: await sql('SELECT id, project_id, name FROM tasks ORDER BY id'),
  };

  await test('0007 is additive: existing entries, rules and tasks unchanged, new tables empty', async () => {
    for (const file of files.filter((f) => f >= '0007')) {
      await db.batch(splitSql(fs.readFileSync(path.join(root, 'migrations', file), 'utf8')).map((s) => db.prepare(s)));
    }
    assert.deepEqual((await sql('SELECT * FROM time_entries ORDER BY id')).map(({ confirm_batch_id, ...rest }) => rest), before.entries);
    assert.deepEqual(await sql('SELECT * FROM calendar_match_rules ORDER BY id'), before.rules);
    assert.deepEqual(await sql('SELECT id, project_id, name FROM tasks ORDER BY id'), before.tasks);
    assert.equal((await sql('SELECT COUNT(*) AS n FROM calendar_admin_prefix_rules'))[0].n, 0);
    assert.equal((await sql('SELECT COUNT(*) AS n FROM calendar_user_contains_rules'))[0].n, 0);
    assert.deepEqual(await sql('PRAGMA foreign_key_check'), []);
  });

  await test('history key strips parenthetical suffix, punctuation and accents', () => {
    assert.equal(calendarHistoryKey('Validaciones SEO (conexiones y accesos)'), 'validaciones seo');
    assert.equal(calendarHistoryKey('Calendario: Validaciónes, SEO'), 'validaciones seo');
  });

  await test('normalized history matches "Validaciones SEO (conexiones y accesos)" to TIF-GENERAL with medium confidence', async () => {
    googleEvents = [event('seo-evt', 'Validaciones SEO (conexiones y accesos)', 9, 10, today)];
    const web = await api(ana, 'GET', '/api/calendar/suggestions');
    assert.equal(web.status, 200, JSON.stringify(web.json));
    const row = web.json.events.find((e: any) => e.id === 'seo-evt');
    assert.equal(row.matchedProjectId, 'p-tif');
    assert.equal(row.matchedTaskId, 't-seo');
    assert.equal(row.matchSource, 'history');
    assert.equal(row.confidence, 'medium');
    assert.equal(row.status, 'pending');
    const mcp = await tool(ana, 'timetrack_get_calendar_events', {});
    const m = mcp.events.find((e: any) => e.id === 'seo-evt');
    assert.equal(m.matchedProjectId, 'p-tif');
    assert.equal(m.confidence, 'medium');

    // Same title for a user without that history stays unmatched.
    const other = await api(bruno, 'GET', '/api/calendar/suggestions');
    const o = other.json.events.find((e: any) => e.id === 'seo-evt');
    assert.equal(o.matchedProjectId ?? null, null);
    assert.equal(o.status, 'unmatched');
  });

  await test('normalized history also matches past entry descriptions without a learned rule', async () => {
    await sql(
      `INSERT INTO time_entries(id,user_id,project_id,task_id,description,started_at,ended_at,duration_seconds,source)
       VALUES ('desc-1', ?, 'p-hist', 't-seo', 'Sincronizado de Calendar: Revisión mensual tablero', '2026-11-02T10:00:00-05:00', '2026-11-02T11:00:00-05:00', 3600, 'calendar')`,
      bruno.id
    );
    // task t-seo belongs to p-tif; use a task of p-hist instead
    await sql("INSERT INTO tasks(id,project_id,name) VALUES ('t-hist','p-hist','Otra')");
    await sql("UPDATE time_entries SET task_id='t-hist' WHERE id='desc-1'");
    googleEvents = [event('desc-evt', 'Revisión mensual tablero (cliente)', 11, 12, today)];
    const web = await api(bruno, 'GET', '/api/calendar/suggestions');
    const row = web.json.events.find((e: any) => e.id === 'desc-evt');
    assert.equal(row.matchedProjectId, 'p-hist', JSON.stringify(row));
    assert.equal(row.matchSource, 'history');
    assert.equal(row.confidence, 'medium');
  });

  await test('admin prefix rules: admin only, CRUD, empty by default', async () => {
    assert.equal((await api(ana, 'GET', '/api/admin/calendar-prefix-rules')).status, 403);
    assert.equal((await api(ana, 'POST', '/api/admin/calendar-prefix-rules', { prefix: 'ATT -', projectId: 'p-att' })).status, 403);
    assert.equal((await api(null, 'GET', '/api/admin/calendar-prefix-rules')).status, 401);
    const empty = await api(admin, 'GET', '/api/admin/calendar-prefix-rules');
    assert.deepEqual(empty.json.rules, []);
    const created = await api(admin, 'POST', '/api/admin/calendar-prefix-rules', { prefix: 'ATT -', projectId: 'p-att' });
    assert.equal(created.status, 201, JSON.stringify(created.json));
    const id = created.json.rule.id;
    assert.equal((await api(admin, 'POST', '/api/admin/calendar-prefix-rules', { prefix: 'att', projectId: 'p-att2' })).status, 409);
    assert.equal((await api(admin, 'POST', '/api/admin/calendar-prefix-rules', { prefix: 'X -', projectId: 'nope' })).status, 400);
    const edited = await api(admin, 'PUT', '/api/admin/calendar-prefix-rules/' + id, { prefix: 'ATT -', projectId: 'p-att', taskId: 't-att' });
    assert.equal(edited.status, 200, JSON.stringify(edited.json));
    assert.equal(edited.json.rule.taskName, 'Reportes ATT');
    const list = await api(admin, 'GET', '/api/admin/calendar-prefix-rules');
    assert.equal(list.json.rules.length, 1);

    googleEvents = [event('att-1', 'ATT - Revisión campañas', 14, 15, today)];
    const web = await api(ana, 'GET', '/api/calendar/suggestions');
    const row = web.json.events.find((e: any) => e.id === 'att-1');
    assert.equal(row.matchedProjectId, 'p-att');
    assert.equal(row.matchedTaskId, 't-att');
    assert.equal(row.matchSource, 'admin_rule');
    assert.equal(row.confidence, 'high');

    const back = await api(admin, 'PUT', '/api/admin/calendar-prefix-rules/' + id, { prefix: 'ATT -', projectId: 'p-att', taskId: null });
    assert.equal(back.json.rule.taskId, null);
  });

  await test('matching priority: history exact > catalog exact > admin prefix > history prefix > keywords', async () => {
    const projects = [
      { id: 'p-att', name: 'ATT - GROWTH WEB', clientId: 'c-att', clientName: 'ATT' },
      { id: 'p-bml', name: 'BML - Web', clientId: 'c-bml', clientName: 'BML' },
      { id: 'p-tif', name: 'TIF-GENERAL', clientId: 'c-tif', clientName: 'TIF' },
      { id: 'p-hist', name: 'TIF - Historial', clientId: 'c-tif', clientName: 'TIF' },
    ];
    const clients = [{ id: 'c-att', name: 'ATT' }, { id: 'c-bml', name: 'BML' }, { id: 'c-tif', name: 'TIF' }];
    const tasks = [{ id: 't-bml', name: 'Ajustes', projectId: 'p-bml' }];
    const adminRules = [{ prefix: 'ATT -', projectId: 'p-att', taskId: null }, { prefix: 'BML -', projectId: 'p-hist', taskId: null }];
    const m = (title: string, learned: any[] = [], ctx: any = {}) =>
      matchEventToCatalog(title, projects, tasks, clients, [], learned, { adminPrefixRules: adminRules, ...ctx });

    // admin prefix beats learned prefix
    const learnedPrefix = [{ patternType: 'prefix', patternKey: 'att', projectId: 'p-hist', taskId: null }];
    assert.equal(m('ATT - Campañas', learnedPrefix).projectId, 'p-att');
    assert.equal(m('ATT - Campañas', learnedPrefix).matchSource, 'admin_rule');
    // catalog exact beats admin prefix
    const exact = m('BML - Web');
    assert.equal(exact.projectId, 'p-bml');
    assert.equal(exact.matchSource, 'exact');
    const exactDash = m('[BML - Web] Ajustes');
    assert.equal(exactDash.projectId, 'p-bml');
    // history exact beats catalog exact
    const hist = m('[BML - Web] Ajustes', [{ patternType: 'exact_title', patternKey: 'bml web ajustes', projectId: 'p-tif', taskId: null }]);
    assert.equal(hist.projectId, 'p-tif');
    assert.equal(hist.matchSource, 'history');
    // learned prefix beats keyword scoring
    const pref = m('ATT - algo', [{ patternType: 'prefix', patternKey: 'att', projectId: 'p-hist', taskId: null }], { adminPrefixRules: [] });
    assert.equal(pref.projectId, 'p-hist');
    // user contains rule
    const contains = m('Reunión semanal ATT', [], { containsRules: [{ patternKey: 'semanal att', projectId: 'p-tif', taskId: null }] });
    assert.equal(contains.projectId, 'p-tif');
    assert.equal(contains.matchSource, 'user_rule');
    // none
    assert.equal(m('Completamente desconocido').projectId, undefined);
  });

  await test('Mis reglas: list, add contains, edit, delete, isolated per user', async () => {
    const list = await api(ana, 'GET', '/api/calendar/my-rules');
    assert.equal(list.status, 200);
    assert.ok(list.json.rules.some((r: any) => r.pattern === 'validaciones seo' && r.type === 'exact_title' && r.hitCount === 3));
    const added = await api(ana, 'POST', '/api/calendar/my-rules', { type: 'contains', pattern: 'Informe mensual', projectId: 'p-bml' });
    assert.equal(added.status, 201, JSON.stringify(added.json));
    const rule = added.json.rules.find((r: any) => r.type === 'contains');
    assert.equal(rule.pattern, 'Informe mensual');
    googleEvents = [event('inf-1', 'Cliente X informe mensual octubre', 16, 17, today)];
    let web = await api(ana, 'GET', '/api/calendar/suggestions');
    let row = web.json.events.find((e: any) => e.id === 'inf-1');
    assert.equal(row.matchedProjectId, 'p-bml');
    assert.equal(row.matchSource, 'user_rule');

    const edited = await api(ana, 'PUT', '/api/calendar/my-rules/' + rule.id, { projectId: 'p-tif', pattern: 'informe mensual' });
    assert.equal(edited.status, 200, JSON.stringify(edited.json));
    web = await api(ana, 'GET', '/api/calendar/suggestions');
    row = web.json.events.find((e: any) => e.id === 'inf-1');
    assert.equal(row.matchedProjectId, 'p-tif');

    // change type to exact_title moves it to learned rules
    const moved = await api(ana, 'PUT', '/api/calendar/my-rules/' + rule.id, { type: 'exact_title' });
    assert.equal(moved.status, 200, JSON.stringify(moved.json));
    assert.ok(moved.json.rules.some((r: any) => r.type === 'exact_title' && r.pattern === 'informe mensual'));

    assert.equal((await api(bruno, 'DELETE', '/api/calendar/my-rules/' + rule.id)).status, 404);
    const target = moved.json.rules.find((r: any) => r.pattern === 'informe mensual');
    const deleted = await api(ana, 'DELETE', '/api/calendar/my-rules/' + target.id);
    assert.equal(deleted.status, 200);
    assert.ok(!deleted.json.rules.some((r: any) => r.pattern === 'informe mensual'));
    const brunoRules = await api(bruno, 'GET', '/api/calendar/my-rules');
    assert.ok(!brunoRules.json.rules.some((r: any) => r.pattern === 'validaciones seo'));
  });

  // Day/week confirmation scenario for ana.
  const dayA = today;
  const dayB = yesterday;
  await test('day view lists registered events with hours and project/task, plus statuses', async () => {
    googleEvents = [
      event('d1-a', 'ATT - Campañas', 8, 9, dayA),
      event('d1-b', 'Validaciones SEO (conexiones y accesos)', 9, 10.5, dayA),
      event('d1-c', 'Completamente desconocido', 11, 12, dayA),
      event('d1-d', 'ATT - Descartado', 13, 14, dayA),
      event('d2-a', 'ATT - Otra campaña', 8, 9, dayB),
      event('d2-b', 'BML - Web', 10, 11, dayB),
      event('old-a', 'ATT - Viejo', 8, 9, closedDay),
      event('reg-a', 'ATT - Ya registrado', 15, 16, twoAgo),
    ];
    const pre = await api(ana, 'POST', '/api/calendar/confirm', {
      eventId: 'reg-a', projectId: 'p-att', taskId: '', date: twoAgo, startTime: '15:00', endTime: '16:00', title: 'ATT - Ya registrado',
    });
    assert.equal(pre.status, 200, JSON.stringify(pre.json));
    await api(ana, 'POST', '/api/calendar/discarded', { eventId: 'd1-d' });
    const web = await api(ana, 'GET', '/api/calendar/suggestions');
    const byId = Object.fromEntries(web.json.events.map((e: any) => [e.id, e]));
    assert.equal(byId['reg-a'].status, 'registered');
    assert.equal(byId['reg-a'].registered.hours, 1);
    assert.equal(byId['reg-a'].registered.project, 'ATT - GROWTH WEB');
    assert.equal(byId['reg-a'].registered.task, 'General');
    assert.equal(byId['d1-a'].status, 'pending');
    assert.equal(byId['d1-b'].durationMinutes, 90);
    assert.equal(byId['d1-c'].status, 'unmatched');
    assert.equal(byId['d1-d'].status, 'discarded');
    assert.equal(byId['old-a'].status, 'locked');
    assert.equal(web.json.registeredCount, 1);
    // chronological (Criterio P1)
    const dates = web.json.events.map((e: any) => e.date + ' ' + e.startTime);
    assert.deepEqual([...dates].sort((a, b) => a.localeCompare(b)), dates);

    const mcp = await tool(ana, 'timetrack_get_calendar_events', { days_back: 10, days_ahead: 0 });
    const reg = mcp.events.find((e: any) => e.calendar_event_id === 'reg-a');
    assert.equal(reg.registered.project, 'ATT - GROWTH WEB');
    assert.equal(reg.registered.hours, 1);
    assert.equal(mcp.events.find((e: any) => e.id === 'd1-a').registered, null);
  });

  const countEntries = async (userId: string) =>
    (await sql('SELECT COUNT(*) AS n FROM time_entries WHERE user_id = ?', userId))[0].n;

  await test('Confirmar día registers pending events with project, uses General, skips the rest', async () => {
    const beforeCount = await countEntries(ana.id);
    const res = await api(ana, 'POST', '/api/calendar/confirm-batch', {
      events: [{ eventId: 'd1-a' }, { eventId: 'd1-b' }, { eventId: 'd1-c' }, { eventId: 'd1-d' }],
    });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.json.counts.registered, 2, JSON.stringify(res.json));
    assert.equal(res.json.counts.skippedNoProject, 1);
    assert.equal(res.json.counts.skippedDiscarded, 1);
    assert.equal(res.json.summary, 'Registrados 2 · Omitidos 1 sin proyecto · 1 descartado');
    assert.equal(await countEntries(ana.id), beforeCount + 2);
    const b = res.json.results.find((r: any) => r.eventId === 'd1-b');
    assert.equal(b.task, 'Validaciones SEO');
    const a = res.json.results.find((r: any) => r.eventId === 'd1-a');
    assert.equal(a.task, 'General');
  });

  await test('re-running the same day never duplicates', async () => {
    const beforeCount = await countEntries(ana.id);
    const res = await api(ana, 'POST', '/api/calendar/confirm-batch', { eventIds: ['d1-a', 'd1-b'] });
    assert.equal(res.json.counts.registered, 0);
    assert.equal(res.json.counts.skippedAlreadyRegistered, 2);
    assert.equal(await countEntries(ana.id), beforeCount);
    const single = await api(ana, 'POST', '/api/calendar/confirm', {
      eventId: 'd1-a', projectId: 'p-att', date: dayA, startTime: '08:00', endTime: '09:00', title: 'ATT - Campañas',
    });
    assert.equal(single.status, 400);
    assert.equal(await countEntries(ana.id), beforeCount);
  });

  await test('Confirmar semana: dry run writes nothing; locked and registered are skipped; chosen project is honored', async () => {
    const beforeCount = await countEntries(ana.id);
    const payload = {
      events: [
        { eventId: 'd2-a' },
        { eventId: 'd2-b' },
        { eventId: 'old-a' },
        { eventId: 'reg-a' },
        { eventId: 'd1-c', projectId: 'p-hist' },
      ],
    };
    const dry = await api(ana, 'POST', '/api/calendar/confirm-batch', { ...payload, dryRun: true });
    assert.equal(dry.json.dryRun, true);
    assert.equal(dry.json.counts.registered, 3, JSON.stringify(dry.json));
    assert.match(dry.json.summary, /^Se registrarían 3/);
    assert.equal(await countEntries(ana.id), beforeCount);

    const res = await api(ana, 'POST', '/api/calendar/confirm-batch', payload);
    assert.equal(res.json.counts.registered, 3, JSON.stringify(res.json));
    assert.equal(res.json.counts.skippedLocked, 1);
    assert.equal(res.json.counts.skippedAlreadyRegistered, 1);
    assert.equal(res.json.summary, 'Registrados 3 · Omitidos 1 bloqueado · 1 ya registrado');
    assert.equal(await countEntries(ana.id), beforeCount + 3);
    const chosen = res.json.results.find((r: any) => r.eventId === 'd1-c');
    assert.equal(chosen.projectId, 'p-hist');
    assert.equal(chosen.task, 'General');

    const again = await api(ana, 'POST', '/api/calendar/confirm-batch', payload);
    assert.equal(again.json.counts.registered, 0);
    assert.equal(await countEntries(ana.id), beforeCount + 3);
    const dupes = await sql(
      'SELECT calendar_event_id, COUNT(*) AS n FROM time_entries WHERE user_id = ? AND calendar_event_id IS NOT NULL GROUP BY calendar_event_id HAVING n > 1',
      ana.id
    );
    assert.deepEqual(dupes, []);
  });

  await test('MCP confirm_events: dry_run, confirm, idempotent; log_time with calendar_event_id never duplicates', async () => {
    googleEvents = [
      event('m-1', 'ATT - MCP uno', 8, 9, dayA),
      event('m-2', 'Sin match mcp', 10, 11, dayA),
      event('m-3', 'ATT - MCP tres', 12, 13, dayB),
    ];
    const beforeCount = await countEntries(bruno.id);
    const dry = await tool(bruno, 'timetrack_confirm_events', { event_ids: ['m-1', 'm-2', 'm-3'], dry_run: true });
    assert.equal(dry.dry_run, true, JSON.stringify(dry));
    assert.equal(dry.counts.registered, 2);
    assert.equal(dry.counts.skippedNoProject, 1);
    assert.equal(await countEntries(bruno.id), beforeCount);

    const run = await tool(bruno, 'timetrack_confirm_events', { event_ids: ['m-1', 'm-2', 'm-3'] });
    assert.equal(run.counts.registered, 2, JSON.stringify(run));
    assert.equal(await countEntries(bruno.id), beforeCount + 2);
    const rerun = await tool(bruno, 'timetrack_confirm_events', { event_ids: ['m-1', 'm-3'] });
    assert.equal(rerun.counts.registered, 0);
    assert.equal(rerun.counts.skippedAlreadyRegistered, 2);
    assert.equal(await countEntries(bruno.id), beforeCount + 2);

    const log = await tool(bruno, 'timetrack_log_time', {
      project_id: 'p-bml', date: dayB, start_time: '15:00', end_time: '16:00', calendar_event_id: 'm-1',
    });
    assert.equal(log.already_registered, true, JSON.stringify(log));
    assert.equal(await countEntries(bruno.id), beforeCount + 2);

    const fresh = await tool(bruno, 'timetrack_log_time', {
      project_id: 'p-bml', date: dayB, start_time: '15:00', end_time: '16:00', calendar_event_id: 'm-2',
    });
    assert.ok(fresh.entry, JSON.stringify(fresh));
    const stored = await sql('SELECT source, calendar_event_id FROM time_entries WHERE id = ?', fresh.entry.id);
    assert.equal(stored[0].calendar_event_id, 'm-2');
    assert.equal(stored[0].source, 'calendar');

    const events = await tool(bruno, 'timetrack_get_calendar_events', {});
    const m2 = events.events.find((e: any) => e.calendar_event_id === 'm-2');
    assert.equal(m2.registered.project, 'BML - Web');
    assert.equal(m2.registered.entry_id, fresh.entry.id);

    const bad = await tool(bruno, 'timetrack_confirm_events', {});
    assert.ok(bad.error);
  });

  await test('another user registering the same calendar event id is independent', async () => {
    const rows = await sql("SELECT user_id, COUNT(*) AS n FROM time_entries WHERE calendar_event_id = 'm-1' GROUP BY user_id");
    assert.equal(rows.length, 1);
  });

  console.log('\n' + passed + ' UX block 2 tests passed.');
} finally {
  globalThis.fetch = originalFetch;
  await proxy.dispose();
  fs.rmSync(tmp, { recursive: true, force: true });
}
