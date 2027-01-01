// Block 3 integration tests: in-memory D1 and mocked Google Calendar.
// Run: node --import tsx scripts/ux-block3.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { getPlatformProxy } from 'wrangler';
import worker from '../worker/index';
import { encryptSecret } from '../worker/lib/crypto';
import { bogotaDateString } from '../worker/lib/bogota';
import { dayLockStatus, periodOverview } from '../src/data/periods';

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
const today = bogotaDateString(0);
const yesterday = bogotaDateString(-1);
const twoAgo = bogotaDateString(-2);
const closedDay = bogotaDateString(-9);

try {
  const files = fs.readdirSync(path.join(root, 'migrations')).filter((f) => f.endsWith('.sql')).sort();
  const apply = async (file: string) =>
    db.batch(splitSql(fs.readFileSync(path.join(root, 'migrations', file), 'utf8')).map((s) => db.prepare(s)));
  for (const file of files.filter((f) => f < '0008')) await apply(file);

  await sql("INSERT INTO clients(id,name) VALUES ('c1','TIF')");
  await sql("INSERT INTO projects(id,client_id,name) VALUES ('p1','c1','TIF-GENERAL')");
  await sql("INSERT INTO tasks(id,project_id,name) VALUES ('t1','p1','SEO')");
  await sql("INSERT OR REPLACE INTO app_settings(key,value) VALUES ('lockDays','5')");
  const a = await login('ana');
  const b = await login('bruno');
  const admin = await login('admin');
  for (const u of [a, b, admin]) {
    await sql(
      'UPDATE users SET google_access_token_enc=?, token_expires_at=? WHERE id=?',
      await encryptSecret('fake-google-token', secret), Date.now() + 3600_000, u.id
    );
  }
  const d1 = bogotaDateString(-9);
  const d2 = bogotaDateString(-8);
  const other = bogotaDateString(-10);
  await sql(
    "INSERT INTO time_entries(id,user_id,project_id,task_id,description,started_at,ended_at,duration_seconds,source) VALUES ('old',?,'p1','t1','Existente',?,?,3600,'manual')",
    a.id, d1 + 'T06:00:00-05:00', d1 + 'T07:00:00-05:00'
  );

  const ev = (id: string, start: string, end: string, date = d1) => ({
    id, summary: 'Evento ' + id,
    start: { dateTime: date + 'T' + start + ':00-05:00' },
    end: { dateTime: date + 'T' + end + ':00-05:00' },
  });
  googleEvents = [
    ev('single', '08:00', '09:00'),
    ev('batch', '09:00', '10:00'),
    ev('mcp', '10:00', '11:00', d2),
    ev('later', '11:00', '12:00'),
  ] as any;

  const create = (u: User, date: string, startTime = '14:00', endTime = '15:00') =>
    api(u, 'POST', '/api/entries', { projectId: 'p1', taskId: 't1', date, startTime, endTime, note: 'Manual ' + startTime });
  const decide = (u: User | null, id: string, body: Record<string, unknown>) =>
    api(u, 'POST', '/api/admin/unlock-requests/' + id + '/decision', body);
  const entryCount = async () => (await sql('SELECT COUNT(*) AS n FROM time_entries'))[0].n;
  let requestId = '';
  let manualId = '';

  await test('0008 adds an empty table and preserves existing data', async () => {
    const before = (await sql('SELECT * FROM time_entries')).map(({ confirm_batch_id, ...rest }) => rest);
    for (const f of files.filter((x) => x >= '0008')) await apply(f);
    assert.deepEqual((await sql('SELECT * FROM time_entries')).map(({ confirm_batch_id, ...rest }) => rest), before);
    assert.equal((await sql('SELECT COUNT(*) AS n FROM period_unlock_requests'))[0].n, 0);
    assert.equal((await api(a, 'GET', '/api/bootstrap')).json.settings.lockDays, 5);
  });

  await test('warning dates follow the configured rolling window', async () => {
    const p = periodOverview('2026-12-29', 5);
    assert.equal(p.firstOpenDate, '2026-12-24');
    assert.equal(p.lastLockedDate, '2026-12-23');
    const last = dayLockStatus('2026-12-24', '2026-12-29', 5, false, []);
    assert.equal(last.status, 'open');
    assert.equal(last.daysRemaining, 0);
    assert.equal(last.closesAt, '2026-12-30T00:00:00-05:00');
    assert.equal(dayLockStatus('2026-12-23', '2026-12-29', 5, false, []).locked, true);
    assert.equal(dayLockStatus('2026-12-29', '2026-12-29', 5, false, []).daysRemaining, 5);
    assert.equal(dayLockStatus('2026-12-23', '2026-12-29', 0, false, []).locked, false);
    const state = await api(a, 'GET', '/api/unlock-requests');
    assert.equal(state.status, 200);
    assert.equal(state.json.period.lastLockedDate, bogotaDateString(-6));
  });

  await test('closed entries are rejected before approval', async () => {
    assert.equal((await create(a, d1)).status, 400);
    assert.equal((await api(a, 'PATCH', '/api/entries/old', { note: 'Cambio' })).status, 400);
    assert.equal((await api(a, 'DELETE', '/api/entries/old')).status, 400);
    await api(a, 'GET', '/api/calendar/suggestions');
    const state = await api(a, 'GET', '/api/calendar/state');
    assert.ok(state.json.events.every((e: any) => e.status === 'locked'), JSON.stringify(state.json));
  });

  await test('requests require authentication and validate dates and reasons', async () => {
    assert.equal((await api(null, 'GET', '/api/unlock-requests')).status, 401);
    assert.equal((await api(null, 'POST', '/api/unlock-requests', { startDate: d1 })).status, 401);
    for (const body of [
      {},
      { startDate: '2026-02-30' },
      { startDate: d1, endDate: other },
      { startDate: today },
      { startDate: bogotaDateString(-60), endDate: d1 },
      { startDate: d1, reason: 5 },
      { startDate: d1, reason: 'x'.repeat(1001) },
    ]) {
      const r = await api(a, 'POST', '/api/unlock-requests', body);
      assert.equal(r.status, 400, JSON.stringify({ body, response: r.json }));
    }
    const r = await api(a, 'POST', '/api/unlock-requests', {
      startDate: d1, endDate: d2, reason: 'Olvidé registrar horas', userId: b.id,
    });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    requestId = r.json.request.id;
    assert.equal(r.json.request.userId, a.id);
    assert.equal(r.json.request.status, 'pending');
    assert.equal((await api(a, 'POST', '/api/unlock-requests', { startDate: d2 })).status, 409);
    assert.equal((await create(a, d1)).status, 400);
  });

  await test('only admins can list all requests and decide them', async () => {
    const mine = await api(b, 'GET', '/api/unlock-requests');
    assert.deepEqual(mine.json.requests, []);
    assert.deepEqual(mine.json.adminRequests, []);
    assert.equal((await api(a, 'GET', '/api/admin/unlock-requests')).status, 403);
    assert.equal((await decide(a, requestId, { action: 'approve' })).status, 403);
    assert.equal((await decide(null, requestId, { action: 'approve' })).status, 401);
    const list = await api(admin, 'GET', '/api/unlock-requests');
    assert.equal(list.json.pendingCount, 1);
    assert.equal(list.json.adminRequests[0].id, requestId);
    assert.equal((await decide(admin, requestId, { action: 'approve', expiresInHours: 0 })).status, 400);
    assert.equal((await decide(admin, requestId, { action: 'approve', expiresInHours: 721 })).status, 400);
    assert.equal((await decide(admin, 'missing', { action: 'approve' })).status, 404);
  });

  await test('approval opens only the requested user and dates for the chosen duration', async () => {
    const start = Date.now();
    const r = await decide(admin, requestId, { action: 'approve', expiresInHours: 24, note: 'Registra lo pendiente' });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const expires = Date.parse(r.json.expiresAt);
    assert.ok(expires >= start + 24 * 3600000 && expires <= Date.now() + 24 * 3600000);
    assert.equal((await decide(admin, requestId, { action: 'reject' })).status, 409);

    const own = (await api(a, 'GET', '/api/unlock-requests')).json;
    assert.equal(own.requests[0].status, 'approved');
    assert.equal(own.requests[0].adminNote, 'Registra lo pendiente');
    assert.equal(own.unlocks.length, 1);
    assert.equal((await api(admin, 'GET', '/api/unlock-requests')).json.pendingCount, 0);

    const created = await create(a, d1);
    assert.ok([200, 201].includes(created.status), JSON.stringify(created.json));
    manualId = created.json.entry.id;
    assert.equal((await create(b, d1)).status, 400);
    assert.equal((await create(a, other)).status, 400);
    assert.equal((await api(a, 'PATCH', '/api/entries/' + manualId, { date: other })).status, 400);
    assert.equal((await api(a, 'PATCH', '/api/entries/' + manualId, { note: 'Editado' })).status, 200);
    assert.equal((await api(a, 'DELETE', '/api/entries/' + manualId)).status, 200);
  });

  await test('calendar, batch and MCP writes honor the temporary unlock', async () => {
    const state = await api(a, 'GET', '/api/calendar/state');
    assert.ok(state.json.events.every((e: any) => e.status !== 'locked'), JSON.stringify(state.json));

    const single = await api(a, 'POST', '/api/calendar/confirm', {
      eventId: 'single', projectId: 'p1', taskId: 't1', date: d1,
      startTime: '08:00', endTime: '09:00', title: 'Evento single',
    });
    assert.ok([200, 201].includes(single.status), JSON.stringify(single.json));

    const batch = await api(a, 'POST', '/api/calendar/confirm-batch', {
      events: [{ eventId: 'batch', projectId: 'p1', taskId: 't1' }],
    });
    assert.equal(batch.json.results[0].result, 'registered', JSON.stringify(batch.json));

    const mcp = await tool(a, 'timetrack_confirm_events', {
      selections: [{ event_id: 'mcp', project_id: 'p1', task_id: 't1' }], days_back: 14, days_ahead: 0,
    });
    assert.equal(mcp.results[0].result, 'registered', JSON.stringify(mcp));

    const log = await tool(a, 'timetrack_log_time', {
      project_id: 'p1', task_id: 't1', date: d2, start_time: '16:00', end_time: '17:00', notes: 'MCP abierto',
    });
    assert.ok(log.entry, JSON.stringify(log));
    const denied = await tool(b, 'timetrack_log_time', {
      project_id: 'p1', task_id: 't1', date: d2, start_time: '16:00', end_time: '17:00',
    });
    assert.equal(denied.error, 'Período cerrado.');
  });

  await test('timer can save an approved day', async () => {
    const started = await api(a, 'POST', '/api/timer/start', { projectId: 'p1', taskId: 't1' });
    assert.equal(started.status, 200, JSON.stringify(started.json));
    await sql('UPDATE time_entries SET started_at=? WHERE id=?', d2 + 'T18:00:00-05:00', started.json.entryId);
    const stopped = await api(a, 'POST', '/api/timer/stop', { note: 'Temporizador' });
    assert.equal(stopped.status, 200, JSON.stringify(stopped.json));
    assert.ok(stopped.json.entry);
  });

  await test('MCP exposes optional read-only lock status and no approval tool', async () => {
    const plain = await tool(a, 'timetrack_get_week_summary', { week_start: d1 });
    assert.equal(plain.period, undefined);
    const summary = await tool(a, 'timetrack_get_week_summary', { week_start: d1, include_lock_status: true });
    assert.equal(summary.period.lockDays, 5);
    const day = summary.period.days.find((x: any) => x.date === d1);
    assert.equal(day.status, 'temporarily_open');
    assert.equal(day.locked, false);

    const calPlain = await tool(a, 'timetrack_get_calendar_events', { days_back: 14, days_ahead: 0 });
    assert.equal(calPlain.period, undefined);
    const cal = await tool(b, 'timetrack_get_calendar_events', { days_back: 14, days_ahead: 0, include_lock_status: true });
    assert.equal(cal.period.days.find((x: any) => x.date === d1).locked, true);
    assert.equal(cal.period.days.find((x: any) => x.date === today).days_remaining, 5);
    const invalid = await tool(a, 'timetrack_get_week_summary', { include_lock_status: 'yes' });
    assert.equal(invalid.isError, true);

    const res = await worker.fetch(new Request('http://localhost/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + admin.token },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    }) as any, env, ctx);
    const tools = ((await res.json()) as any).result.tools as Array<{ name: string }>;
    assert.equal(tools.some((t) => /unlock|approv|apertura/i.test(t.name)), false);
  });

  await test('expiry locks every write path again', async () => {
    const keep = await create(a, d2, '12:00', '13:00');
    assert.ok([200, 201].includes(keep.status), JSON.stringify(keep.json));
    await sql('UPDATE period_unlock_requests SET expires_at=? WHERE id=?', Date.now() - 1000, requestId);
    const before = await entryCount();

    assert.equal((await create(a, d1, '19:00', '20:00')).status, 400);
    assert.equal((await api(a, 'PATCH', '/api/entries/' + keep.json.entry.id, { note: 'No' })).status, 400);
    assert.equal((await api(a, 'DELETE', '/api/entries/' + keep.json.entry.id)).status, 400);
    const single = await api(a, 'POST', '/api/calendar/confirm', {
      eventId: 'later', projectId: 'p1', taskId: 't1', date: d1,
      startTime: '11:00', endTime: '12:00', title: 'Evento later',
    });
    assert.equal(single.status, 400);
    const batch = await api(a, 'POST', '/api/calendar/confirm-batch', {
      events: [{ eventId: 'later', projectId: 'p1', taskId: 't1' }],
    });
    assert.equal(batch.json.results[0].reason, 'locked');
    const mcp = await tool(a, 'timetrack_confirm_events', {
      selections: [{ event_id: 'later', project_id: 'p1' }], days_back: 14, days_ahead: 0,
    });
    assert.equal(mcp.results[0].reason, 'locked');
    const log = await tool(a, 'timetrack_log_time', {
      project_id: 'p1', date: d1, start_time: '11:00', end_time: '12:00',
      notes: 'Evento later', calendar_event_id: 'later',
    });
    assert.equal(log.error, 'Período cerrado.');
    assert.equal(await entryCount(), before);

    const state = await api(a, 'GET', '/api/calendar/state');
    assert.equal(state.json.events.find((e: any) => e.id === 'later').status, 'locked');
    const own = (await api(a, 'GET', '/api/unlock-requests')).json;
    assert.equal(own.requests[0].status, 'expired');
    assert.deepEqual(own.unlocks, []);

    const started = await api(a, 'POST', '/api/timer/start', { projectId: 'p1', taskId: 't1' });
    await sql('UPDATE time_entries SET started_at=? WHERE id=?', d1 + 'T20:00:00-05:00', started.json.entryId);
    assert.equal((await api(a, 'POST', '/api/timer/stop', {})).status, 400);
  });

  await test('rejection stores the admin note; default approval lasts 48 hours', async () => {
    const rejected = await api(b, 'POST', '/api/unlock-requests', { startDate: d1 });
    assert.equal(rejected.status, 201);
    assert.equal((await decide(admin, rejected.json.request.id, { action: 'reject', note: 'Habla con tu líder' })).status, 200);
    const own = (await api(b, 'GET', '/api/unlock-requests')).json.requests[0];
    assert.equal(own.status, 'rejected');
    assert.equal(own.adminNote, 'Habla con tu líder');
    assert.equal((await create(b, d1)).status, 400);

    const retry = await api(b, 'POST', '/api/unlock-requests', { startDate: d1 });
    assert.equal(retry.status, 201);
    const start = Date.now();
    const approved = await decide(admin, retry.json.request.id, { action: 'approve' });
    assert.equal(approved.status, 200);
    assert.ok(Math.abs(Date.parse(approved.json.expiresAt) - (start + 48 * 3600000)) < 10000);
    assert.equal((await sql("SELECT value FROM app_settings WHERE key='lockDays'"))[0].value, '5');
  });

  console.log(passed + ' UX block 3 tests passed.');
} finally {
  globalThis.fetch = originalFetch;
  await proxy.dispose();
  fs.rmSync(tmp, { recursive: true, force: true });
}
