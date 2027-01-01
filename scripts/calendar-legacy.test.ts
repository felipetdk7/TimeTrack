// Legacy calendar dedupe tests: in-memory D1 and mocked Google Calendar.
// Run: node --import tsx scripts/calendar-legacy.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { getPlatformProxy } from 'wrangler';
import worker from '../worker/index';
import { encryptSecret } from '../worker/lib/crypto';
import { bogotaDateString } from '../worker/lib/bogota';
import { matchLegacyEntries, planBackfill } from '../worker/lib/calendar-legacy';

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

const tomorrow = bogotaDateString(1);
try {
  const files = fs.readdirSync(path.join(root, 'migrations')).filter((f) => f.endsWith('.sql')).sort();
  for (const file of files) {
    await db.batch(splitSql(fs.readFileSync(path.join(root, 'migrations', file), 'utf8')).map((s) => db.prepare(s)));
  }
  await sql("INSERT INTO clients(id,name) VALUES ('c1','TIF')");
  await sql("INSERT INTO projects(id,client_id,name) VALUES ('p1','c1','TIF-GENERAL')");
  await sql("INSERT INTO tasks(id,project_id,name) VALUES ('t1','p1','SEO')");
  const a = await login('ana');
  const b = await login('bruno');
  const admin = await login('admin');
  for (const u of [a, b]) {
    await sql(
      'UPDATE users SET google_access_token_enc=?, token_expires_at=? WHERE id=?',
      await encryptSecret('fake-google-token', secret), Date.now() + 3600_000, u.id
    );
  }

  let n = 0;
  async function entry(user: User, date: string, start: string, end: string, description: string, calendarId: string | null = null) {
    const id = 'legacy-' + ++n;
    await sql(
      "INSERT INTO time_entries(id,user_id,project_id,task_id,description,started_at,ended_at,duration_seconds,source,calendar_event_id) VALUES (?,?, 'p1','t1',?,?,?,3600,'manual',?)",
      id, user.id, description, date + 'T' + start + ':00-05:00', date + 'T' + end + ':00-05:00', calendarId
    );
    return id;
  }
  function ev(id: string, summary: string, start: string, end: string, date = today) {
    return { id, summary, start: { dateTime: date + 'T' + start + ':00-05:00' }, end: { dateTime: date + 'T' + end + ':00-05:00' } };
  }

  const exact = await entry(a, today, '08:00', '09:00', 'Validaciones SEO');
  const overlap = await entry(a, today, '10:03', '11:00', 'Otra nota');
  const near = await entry(a, today, '12:04', '12:30', 'Registro distinto');
  const title = await entry(a, today, '18:00', '19:00', 'Reunión con cliente');
  const otherUser = await entry(b, tomorrow, '08:00', '09:00', 'Solo de otro usuario');
  const linked = await entry(a, yesterday, '08:00', '09:00', 'Evento repetido', 'already-linked');
  void otherUser;

  googleEvents = [
    ev('e-exact', 'Validaciones SEO (conexiones y accesos)', '08:00', '09:00'),
    ev('e-overlap', 'Sin relación uno', '10:00', '11:00'),
    ev('e-near', 'Sin relación dos', '12:00', '13:00'),
    ev('e-title', 'REUNION CON CLIENTE (semanal)', '15:00', '16:00'),
    ev('e-free', 'Nuevo trabajo', '16:00', '17:00'),
    ev('already-linked', 'Evento repetido', '08:00', '09:00', yesterday),
    ev('e-second', 'Evento repetido', '10:00', '11:00', yesterday),
  ] as any;

  const expected: Record<string, string> = {
    'e-exact': exact,
    'e-overlap': overlap,
    // e-near starts 4 min apart but covers only 26 of the event's 60 min and the
    // project is not suggested: under the Criterio rules it is only "possible".
    // e-title has the same title but no time overlap: only "possible".
  };

  await test('day view and MCP show legacy entries as registered without linking', async () => {
    const web = await api(a, 'GET', '/api/calendar/suggestions');
    assert.equal(web.status, 200, JSON.stringify(web.json));
    const state = await api(a, 'GET', '/api/calendar/state');
    for (const list of [web.json.events, state.json.events]) {
      for (const [id, entryId] of Object.entries(expected)) {
        const row = list.find((e: any) => e.id === id);
        assert.equal(row.status, 'registered', id);
        assert.equal(row.registered.entryId, entryId, id);
        assert.equal(row.registered.matchedLegacy, true, id);
      }
      assert.notEqual(list.find((e: any) => e.id === 'e-free').status, 'registered');
      const titleRow = list.find((e: any) => e.id === 'e-title');
      assert.equal(titleRow.status, 'possible');
      assert.equal(titleRow.possiblePrevious.entryId, title);
      const nearRow = list.find((e: any) => e.id === 'e-near');
      assert.equal(nearRow.status, 'possible');
      assert.equal(nearRow.possiblePrevious.entryId, near);
      // An entry linked to another event does not mark a second event with the same title.
      assert.notEqual(list.find((e: any) => e.id === 'e-second').status, 'registered');
    }
    assert.equal(web.json.registeredCount, 3);
    const mcp = await tool(a, 'timetrack_get_calendar_events', {});
    for (const [id, entryId] of Object.entries(expected)) {
      const row = mcp.events.find((e: any) => e.id === id);
      assert.equal(row.registered.entry_id, entryId);
      assert.equal(row.registered.matched_legacy, true);
    }
    assert.equal(mcp.events.find((e: any) => e.id === 'e-free').registered, null);
  });

  const count = async () => (await sql('SELECT COUNT(*) AS n FROM time_entries'))[0].n;

  await test('legacy matching never uses another user entries', async () => {
    const saved = googleEvents;
    googleEvents = [ev('x', 'Solo de otro usuario', '08:00', '09:00', tomorrow)] as any;
    const web = await api(a, 'GET', '/api/calendar/suggestions');
    assert.notEqual(web.json.events[0].status, 'registered');
    const other = await api(b, 'GET', '/api/calendar/suggestions');
    assert.equal(other.json.events[0].status, 'registered');
    googleEvents = saved;
    await api(a, 'GET', '/api/calendar/suggestions');
  });

  await test('all confirm paths skip legacy matches as matched_legacy', async () => {
    const before = await count();
    const ids = Object.keys(expected);
    for (const dryRun of [true, false]) {
      const batch = await api(a, 'POST', '/api/calendar/confirm-batch', {
        events: ids.map((eventId) => ({ eventId, projectId: 'p1' })),
        dryRun,
      });
      assert.equal(batch.status, 200, JSON.stringify(batch.json));
      assert.equal(batch.json.counts.registered, 0);
      assert.equal(batch.json.counts.skippedAlreadyRegistered, 2);
      for (const r of batch.json.results) {
        assert.equal(r.result, 'already_registered');
        assert.equal(r.reason, 'matched_legacy');
        assert.equal(r.entryId, expected[r.eventId]);
      }
    }
    const single = await api(a, 'POST', '/api/calendar/confirm', {
      eventId: 'e-exact', projectId: 'p1', date: today, startTime: '08:00', endTime: '09:00',
      title: 'Validaciones SEO (conexiones y accesos)',
    });
    assert.equal(single.status, 400);
    assert.equal(single.json.matched_legacy, true);
    assert.equal(single.json.entryId, exact);

    const singleTitle = await api(a, 'POST', '/api/calendar/confirm', {
      eventId: 'e-title', projectId: 'p1', date: today, startTime: '15:00', endTime: '16:00',
      title: 'REUNION CON CLIENTE (semanal)',
    });
    assert.equal(singleTitle.status, 409, JSON.stringify(singleTitle.json));
    assert.match(JSON.stringify(singleTitle.json), /posible registro previo|possible_previous/i);

    const mcp = await tool(a, 'timetrack_confirm_events', { event_ids: ids });
    assert.equal(mcp.counts.registered, 0, JSON.stringify(mcp));
    assert.ok(mcp.results.every((r: any) => r.result === 'already_registered' && r.reason === 'matched_legacy'));

    for (const dry_run of [true, false]) {
      const log = await tool(a, 'timetrack_log_time', {
        project_id: 'p1', date: today, start_time: '15:00', end_time: '16:00',
        notes: 'Reunión con cliente', calendar_event_id: 'e-title', dry_run,
      });
      assert.equal(log.possible_previous, true, JSON.stringify(log));
      assert.equal(log.entry_id, title);
    }
    assert.equal(await count(), before);
  });

  const snapshot = () => sql('SELECT * FROM time_entries ORDER BY id');
  const strip = (rows: any[]) => rows.map(({ calendar_event_id, ...rest }) => rest);

  await test('backfill is admin-only, dry-run by default, fills only NULL and is idempotent', async () => {
    // Ambiguous case: two events for one entry, and two entries equally matching.
    await entry(a, tomorrow, '13:00', '14:00', 'Ambiguo');
    googleEvents = [
      ...googleEvents,
      ev('amb-1', 'Ambiguo', '13:01', '14:00', tomorrow),
      ev('amb-2', 'Ambiguo', '13:02', '14:00', tomorrow),
      ev('free-linked-date', 'Sin entrada', '10:00', '11:00', tomorrow),
    ] as any;

    assert.equal((await api(null, 'POST', '/api/admin/calendar-backfill', {})).status, 401);
    assert.equal((await api(a, 'POST', '/api/admin/calendar-backfill', { userId: a.id, dryRun: false })).status, 403);

    const before = await snapshot();
    const dry = await api(admin, 'POST', '/api/admin/calendar-backfill', { userId: a.id });
    assert.equal(dry.status, 200, JSON.stringify(dry.json));
    assert.equal(dry.json.dryRun, true);
    assert.deepEqual(
      Object.fromEntries(dry.json.links.map((l: any) => [l.calendarEventId, l.entryId])),
      { 'e-exact': exact }
    );
    // overlap and near-start have different titles, title-only has no time overlap: not confident enough to write.
    assert.ok(dry.json.skipped.some((s: any) => s.description === 'Ambiguo' && s.reason === 'ambiguous'));
    assert.deepEqual(await snapshot(), before);

    const applied = await api(admin, 'POST', '/api/admin/calendar-backfill', { userId: a.id, dryRun: false });
    assert.equal(applied.json.linked, 1);
    const after = await snapshot();
    assert.equal(after.length, before.length);
    assert.deepEqual(strip(after), strip(before));
    for (const row of after) {
      const prev = before.find((x: any) => x.id === row.id);
      if (row.id === exact) assert.equal(row.calendar_event_id, 'e-exact');
      else assert.equal(row.calendar_event_id, prev.calendar_event_id);
    }
    assert.equal(after.find((x: any) => x.id === linked).calendar_event_id, 'already-linked');

    const again = await api(admin, 'POST', '/api/admin/calendar-backfill', { userId: a.id, dryRun: false });
    assert.equal(again.json.linked, 0);
    assert.deepEqual(await snapshot(), after);
  });

  await test('backfill plans shifted events only when titles agree', () => {
    const base: any = {
      id: 'x', user_id: 'u', project_id: 'p', task_id: 't', description: 'Planeación',
      started_at: today + 'T09:00:00-05:00', ended_at: today + 'T10:00:00-05:00',
      duration_seconds: 3600, calendar_event_id: null, project_name: 'P', task_name: 'T',
    };
    const e = { id: 'ev', title: 'PLANEACION (equipo)', date: today, startTime: '09:05', endTime: '10:00' };
    assert.equal(planBackfill([e], [base]).links.length, 1);
    assert.equal(planBackfill([{ ...e, title: 'Otra cosa' }], [base]).links.length, 0);
    assert.equal(planBackfill([e], [{ ...base, calendar_event_id: 'other' }]).links.length, 0);
    // Separate consecutive events do not match each other.
    assert.equal(
      matchLegacyEntries([{ id: 'next', title: 'Siguiente', date: today, startTime: '10:00', endTime: '11:00' }], [base]).size,
      0
    );
  });

  console.log(passed + ' legacy calendar tests passed.');
} finally {
  globalThis.fetch = originalFetch;
  await proxy.dispose();
  fs.rmSync(tmp, { recursive: true, force: true });
}
