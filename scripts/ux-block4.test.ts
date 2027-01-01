// Block 4 integration tests: in-memory D1 and mocked Google Calendar.
// Run: node --import tsx scripts/ux-block4.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { getPlatformProxy } from 'wrangler';
import worker from '../worker/index';
import { encryptSecret } from '../worker/lib/crypto';
import { bogotaDateString } from '../worker/lib/bogota';
import { buildTimesheetDays, colombianHolidays, easterSunday, findFreeSlot, mondayOfWeek, weekDatesFrom } from '../src/data/timesheet';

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

let googleEvents: any[] = [];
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

try {
  const files = fs.readdirSync(path.join(root, 'migrations')).filter((f) => f.endsWith('.sql')).sort();
  const apply = async (file: string) =>
    db.batch(splitSql(fs.readFileSync(path.join(root, 'migrations', file), 'utf8')).map((s) => db.prepare(s)));
  for (const file of files.filter((f) => f < '0009')) await apply(file);

  await sql("INSERT INTO clients(id,name) VALUES ('c1','TIF')");
  await sql("INSERT INTO projects(id,client_id,name) VALUES ('p1','c1','TIF-GENERAL')");
  for (const id of ['single','multi','inactive','future','owned','timer1','timer2','moved','moved2']) {
    await sql('INSERT INTO tasks(id,project_id,name) VALUES (?,?,?)', id, 'p1', id);
  }
  const a = await login('ana');
  const b = await login('bruno');
  const inactive = await login('inactivo');
  const admin = await login('admin');
  for (const u of [a, b, admin]) {
    await sql(
      'UPDATE users SET google_access_token_enc=?, token_expires_at=? WHERE id=?',
      await encryptSecret('fake-google-token', secret), Date.now() + 3600_000, u.id
    );
  }
  await sql("UPDATE tasks SET assignee_id=? WHERE id='owned'", b.id);
  await sql('UPDATE users SET active=0 WHERE id=?', inactive.id);

  let n = 0;
  async function seed(user: User, task: string, date: string, hour: number) {
    const id = 'seed' + ++n;
    const hh = (h: number) => String(h).padStart(2, '0') + ':00:00-05:00';
    await sql(
      "INSERT INTO time_entries(id,user_id,project_id,task_id,description,started_at,ended_at,duration_seconds,source) VALUES (?,?,'p1',?,'Prueba',?,?,3600,'manual')",
      id, user.id, task, date + 'T' + hh(hour), date + 'T' + hh(hour + 1)
    );
    return id;
  }
  const assignee = async (id: string) => (await sql('SELECT assignee_id FROM tasks WHERE id=?', id))[0].assignee_id;
  const backfill = (u: User | null, body: unknown = {}) => api(u, 'POST', '/api/admin/task-assignment-backfill', body);
  const start = (u: User, taskId: string) => api(u, 'POST', '/api/timer/start', { projectId: 'p1', taskId });
  const running = (u: User) => sql('SELECT * FROM time_entries WHERE user_id=? AND is_running=1', u.id);

  await seed(a, 'single', bogotaDateString(-12), 8);
  await seed(a, 'single', bogotaDateString(-12), 9);
  await seed(a, 'multi', bogotaDateString(-11), 8);
  await seed(b, 'multi', bogotaDateString(-11), 8);
  await seed(inactive, 'inactive', bogotaDateString(-11), 8);

  await test('0009 adds the default weekly goal without changing existing data', async () => {
    const before = (await sql('SELECT * FROM time_entries ORDER BY id')).map(({ confirm_batch_id, ...rest }) => rest);
    const tasksBefore = await sql('SELECT * FROM tasks ORDER BY id');
    for (const f of files.filter((x) => x >= '0009')) await apply(f);
    assert.deepEqual((await sql('SELECT * FROM time_entries ORDER BY id')).map(({ confirm_batch_id, ...rest }) => rest), before);
    assert.deepEqual(await sql('SELECT * FROM tasks ORDER BY id'), tasksBefore);
    assert.equal((await api(a, 'GET', '/api/bootstrap')).json.settings.weeklyGoalHours, 43);
  });

  await test('assignment backfill previews changes and assigns only unambiguous tasks', async () => {
    assert.equal((await backfill(null)).status, 401);
    assert.equal((await backfill(a, { dryRun: false })).status, 403);
    assert.equal((await backfill(admin, { dryRun: 'false' })).status, 400);
    const preview = await backfill(admin);
    assert.equal(preview.status, 200);
    assert.equal(preview.json.dryRun, true);
    assert.deepEqual(preview.json.assign.map((x: any) => x.taskId), ['single']);
    assert.deepEqual(
      preview.json.skipped.map((x: any) => [x.taskId, x.reason]).sort(),
      [['inactive', 'inactive_user'], ['multi', 'multiple_users']]
    );
    assert.equal(await assignee('single'), null);
    const applied = await backfill(admin, { dryRun: false });
    assert.equal(applied.json.assigned, 1);
    assert.equal(await assignee('single'), a.id);
    assert.equal(await assignee('multi'), null);
    assert.equal(await assignee('inactive'), null);
    assert.equal((await backfill(admin, { dryRun: false })).json.assigned, 0);
  });

  await test('future entries assign unassigned tasks and preserve existing assignees', async () => {
    const userEntry = await api(a, 'POST', '/api/entries', {
      projectId: 'p1', taskId: 'future', date: bogotaDateString(-1), startTime: '02:00', endTime: '03:00', note: 'Manual',
    });
    assert.ok(userEntry.status < 300, JSON.stringify(userEntry.json));
    assert.equal(await assignee('future'), a.id);
    await sql("DELETE FROM time_entries WHERE user_id=? AND task_id='future'", a.id);
    await sql("UPDATE tasks SET assignee_id=NULL WHERE id='future'");
    const first = await api(admin, 'POST', '/api/entries', {
      projectId: 'p1', taskId: 'future', date: '2026-12-07', startTime: '08:00', endTime: '10:00', note: 'Primero',
    });
    assert.ok(first.status < 300, JSON.stringify(first.json));
    assert.equal(await assignee('future'), admin.id);
    await seed(a, 'future', '2026-12-07', 10);
    assert.equal(await assignee('future'), admin.id);
    await seed(a, 'owned', '2026-12-07', 11);
    assert.equal(await assignee('owned'), b.id);
    const moved = await seed(b, 'moved', '2026-12-07', 8);
    assert.equal(await assignee('moved'), b.id);
    await sql("UPDATE time_entries SET task_id='moved2' WHERE id=?", moved);
    assert.equal(await assignee('moved2'), b.id);
    const edit = await api(admin, 'PATCH', '/api/entries/' + first.json.entry.id, { startTime: '08:00', endTime: '09:30' });
    assert.equal(edit.status, 200, JSON.stringify(edit.json));
    await seed(a, 'future', '2026-12-08', 8);
  });

  await test('Colombian holidays include fixed dates, Holy Week and transferred Mondays', () => {
    assert.equal(easterSunday(2026), '2026-04-05');
    assert.equal(easterSunday(2027), '2027-03-28');
    const h = colombianHolidays(2026);
    for (const d of [
      '2026-01-01','2026-01-12','2026-03-23','2026-04-02','2026-04-03','2026-05-01',
      '2026-05-18','2026-06-08','2026-06-15','2026-06-29','2026-07-20','2026-08-07',
      '2026-08-17','2026-10-12','2026-11-02','2026-11-16','2026-12-08','2026-12-25',
    ]) assert.ok(h.has(d), d);
    assert.equal(colombianHolidays(2027).get('2027-01-01'), 'Año Nuevo');
    assert.equal(mondayOfWeek('2027-01-03'), '2026-12-28');
    assert.equal(weekDatesFrom('2026-12-31')[6], '2027-01-03');
    const normal = buildTimesheetDays('2026-11-23', 43, []);
    assert.equal(normal.adjustedGoalHours, 43);
    assert.equal(normal.days[0].expectedHours, 8.6);
    assert.equal(normal.days[5].expectedHours, 0);
    assert.deepEqual(findFreeSlot([{ startTime: '08:00', endTime: '09:00' }], 60), { startTime: '09:00', endTime: '10:00' });
    assert.equal(findFreeSlot([{ startTime: '00:00', endTime: '23:59' }], 60), null);
  });

  await test('weekly timesheet excludes all-day absences and holidays without double counting', async () => {
    googleEvents = [
      { id: 'off', summary: 'Out of office', start: { date: '2026-12-07' }, end: { date: '2026-12-10' } },
      { id: 'timed', summary: 'Out of office', start: { dateTime: '2026-12-10T08:00:00-05:00' }, end: { dateTime: '2026-12-10T09:00:00-05:00' } },
      { id: 'meeting', summary: 'Reunión', start: { date: '2026-12-11' }, end: { date: '2026-12-12' } },
      { id: 'declined', summary: 'Out of office', start: { date: '2026-12-11' }, end: { date: '2026-12-12' }, attendees: [{ self: true, responseStatus: 'declined' }] },
    ];
    const r = await api(admin, 'GET', '/api/timesheet?week=2026-12-09');
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.weekStart, '2026-12-07');
    assert.equal(r.json.weekEnd, '2026-12-13');
    assert.equal(r.json.calendarStatus, 'ok');
    assert.deepEqual(r.json.days.map((d: any) => d.expectedHours), [0, 0, 0, 8.6, 8.6, 0, 0]);
    assert.equal(r.json.adjustedGoalHours, 17.2);
    assert.ok(r.json.days[1].absences.some((x: any) => x.kind === 'holiday'));
    assert.equal(r.json.entries.length, 1);

    googleEvents = [
      { id: 'native', summary: 'Vacaciones', eventType: 'outOfOffice', start: { date: '2026-12-09' }, end: { date: '2026-12-10' } },
    ];
    const native = await api(a, 'GET', '/api/timesheet?week=2026-12-07');
    assert.equal(native.json.adjustedGoalHours, 25.8);
    assert.ok(native.json.entries.every((e: any) => e.userId === a.id));

    assert.equal((await api(a, 'GET', '/api/timesheet?userId=' + b.id)).status, 403);
    assert.equal((await api(null, 'GET', '/api/timesheet')).status, 401);
    assert.equal((await api(null, 'GET', '/api/task-hours')).status, 401);
    assert.equal((await api(admin, 'GET', '/api/timesheet?week=2026-02-30')).status, 400);
    const other = await api(admin, 'GET', '/api/timesheet?week=2026-12-07&userId=' + a.id);
    assert.equal(other.json.userId, a.id);
    assert.equal(native.json.days[0].locked, '2026-12-07' < bogotaDateString(-5));

    const total = await api(a, 'GET', '/api/task-hours');
    assert.equal(total.json.hours.future, 3.5);

    await sql('UPDATE users SET google_access_token_enc=NULL WHERE id=?', b.id);
    const disconnected = await api(b, 'GET', '/api/timesheet?week=2026-12-07');
    assert.equal(disconnected.json.calendarStatus, 'not_connected');
    assert.equal(disconnected.json.adjustedGoalHours, 34.4);
  });

  await test('only an admin can change the weekly goal to a valid value', async () => {
    assert.equal((await api(a, 'PATCH', '/api/admin/settings', { weeklyGoalHours: 40 })).status, 403);
    for (const goal of [0, -1, 169, '40', null]) {
      assert.equal((await api(admin, 'PATCH', '/api/admin/settings', { weeklyGoalHours: goal })).status, 400);
    }
    assert.equal((await api(admin, 'PATCH', '/api/admin/settings', { weeklyGoalHours: 40 })).status, 200);
    assert.equal((await api(b, 'GET', '/api/timesheet?week=2026-11-23')).json.adjustedGoalHours, 40);
    assert.equal((await api(admin, 'PATCH', '/api/admin/settings', { weeklyGoalHours: 43 })).status, 200);
  });

  await test('switching timers saves the previous entry and assigns its task', async () => {
    assert.equal((await api(null, 'GET', '/api/timer')).status, 401);
    assert.equal((await api(a, 'GET', '/api/timer')).json.timer.taskId, null);
    const first = await start(a, 'timer1');
    assert.equal(first.status, 200, JSON.stringify(first.json));
    assert.equal(await assignee('timer1'), null);
    const again = await start(a, 'timer1');
    assert.equal(again.json.unchanged, true);
    assert.equal(again.json.entryId, first.json.entryId);

    const bad = await api(a, 'POST', '/api/timer/start', { projectId: 'p1', taskId: 'missing' });
    assert.equal(bad.status, 400);
    assert.equal((await running(a))[0].task_id, 'timer1');

    const previousStart = new Date(Date.now() - 5 * 60_000).toISOString();
    await sql('UPDATE time_entries SET started_at=? WHERE id=?', previousStart, first.json.entryId);
    const switched = await start(a, 'timer2');
    assert.equal(switched.status, 200, JSON.stringify(switched.json));
    assert.equal(switched.json.stoppedEntry.id, first.json.entryId);
    const saved = (await sql('SELECT * FROM time_entries WHERE id=?', first.json.entryId))[0];
    assert.equal(saved.is_running, 0);
    assert.ok(saved.duration_seconds >= 60);
    assert.equal(await assignee('timer1'), a.id);
    assert.deepEqual((await running(a)).map((e: any) => e.task_id), ['timer2']);

    const other = await start(b, 'timer2');
    assert.equal(other.status, 200);
    assert.equal((await running(a)).length, 1);
    const stopped = await api(a, 'POST', '/api/timer/stop', { save: false });
    assert.equal(stopped.status, 200);
    assert.equal(await assignee('timer2'), null);
    await sql('UPDATE time_entries SET started_at=? WHERE id=?', new Date(Date.now() - 120_000).toISOString(), other.json.entryId);
    assert.equal((await api(b, 'POST', '/api/timer/stop', { save: true, note: 'Fin' })).status, 200);
    assert.equal(await assignee('timer2'), b.id);
    assert.equal((await api(a, 'GET', '/api/timer')).json.timer.taskId, null);
  });

  await test('a failed timer switch preserves the previous running timer', async () => {
    const first = await start(a, 'owned');
    assert.equal(first.status, 200, JSON.stringify(first.json));
    const s = new Date(Date.now() - 10 * 60_000).toISOString();
    await sql('UPDATE time_entries SET started_at=? WHERE id=?', s, first.json.entryId);
    await sql(
      "INSERT INTO time_entries(id,user_id,project_id,task_id,description,started_at,ended_at,duration_seconds,source) VALUES ('overlap',?,'p1','single','Cruce',?,?,600,'manual')",
      a.id, new Date(Date.now() - 12 * 60_000).toISOString(), new Date(Date.now() + 2 * 60_000).toISOString()
    );
    const failed = await start(a, 'timer1');
    assert.equal(failed.status, 409, JSON.stringify(failed.json));
    assert.deepEqual((await running(a)).map((e: any) => e.id), [first.json.entryId]);
    await api(a, 'POST', '/api/timer/stop', { save: false });
    await sql("DELETE FROM time_entries WHERE id='overlap'");
  });

  const direct: string[] = [];
  let failDirect = false;
  googleEvents = [];
  globalThis.fetch = (async (input: any) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    if (url.hostname === 'www.googleapis.com' && url.pathname.includes('/calendar/')) {
      const marker = '/events';
      const suffix = url.pathname.slice(url.pathname.indexOf(marker) + marker.length);
      if (suffix.startsWith('/')) {
        const id = decodeURIComponent(suffix.slice(1));
        direct.push(id);
        if (failDirect) return new Response('Unavailable', { status: 503 });
        const found = googleEvents.find((e: any) => e.id === id);
        return found ? Response.json(found) : new Response('Missing', { status: 404 });
      }
      const min = Date.parse(url.searchParams.get('timeMin') || '');
      const max = Date.parse(url.searchParams.get('timeMax') || '');
      return Response.json({
        items: googleEvents.filter((e: any) => {
          const s = Date.parse(e.start.dateTime || e.start.date);
          return s < max && s >= min;
        }).filter((e: any) => !e.hideFromList),
      });
    }
    throw new Error('Unexpected external request in test: ' + url.hostname);
  }) as typeof fetch;

  await test('MCP confirms explicitly selected events outside the default date window', async () => {
    const openEvents = Array.from({ length: 7 }, (_, i) => ({
      ...event('oldopen' + i, 'TIF-GENERAL trabajo', 5 + i, 6 + i, bogotaDateString(-2)),
      hideFromList: true,
    }));
    const ancient = { ...event('ancient', 'TIF-GENERAL antiguo', 6, 7, bogotaDateString(-45)), hideFromList: true };
    googleEvents = [...openEvents, ancient];
    const selections = [...openEvents, ancient].map((e) => ({ event_id: e.id, project_id: 'p1', task_id: 'owned' }));
    const preview = await tool(admin, 'timetrack_confirm_events', { selections, dry_run: true });
    assert.equal(preview.results.length, 8, JSON.stringify(preview));
    assert.ok(preview.results.every((r: any) => r.result === 'would_register'), JSON.stringify(preview));
    assert.equal((await sql("SELECT COUNT(*) AS n FROM time_entries WHERE source='calendar'"))[0].n, 0);

    const missing = await tool(a, 'timetrack_confirm_events', {
      selections: [{ event_id: 'nonexistent', project_id: 'p1', task_id: 'owned' }], dry_run: true,
    });
    assert.equal(missing.results[0].reason, 'not_found');

    const locked = await tool(a, 'timetrack_confirm_events', {
      selections: [{ event_id: ancient.id, project_id: 'p1', task_id: 'owned' }], dry_run: true,
    });
    assert.equal(locked.results[0].reason, 'locked', JSON.stringify(locked));

    const confirmed = await tool(admin, 'timetrack_confirm_events', { selections });
    assert.ok(confirmed.results.every((r: any) => r.result === 'registered'), JSON.stringify(confirmed));
    assert.equal((await sql("SELECT COUNT(*) AS n FROM time_entries WHERE source='calendar'"))[0].n, 8);
    const duplicate = await tool(admin, 'timetrack_confirm_events', { selections });
    assert.ok(duplicate.results.every((r: any) => r.reason === 'already_registered'), JSON.stringify(duplicate));

    direct.length = 0;
    const range = await tool(admin, 'timetrack_confirm_events', { selections, date_from: 'bad', dry_run: true });
    assert.ok(range.error);
  });

  await test('MCP reports unresolved out-of-window events without treating them as errors', async () => {
    googleEvents = Array.from({ length: 43 }, (_, i) => ({
      ...event('oldhidden' + i, 'TIF-GENERAL', 6, 7, bogotaDateString(-150 + i)),
      hideFromList: true,
    }));
    const selections = googleEvents.map((e: any) => ({ event_id: e.id, project_id: 'p1', task_id: 'owned' }));
    const r = await tool(admin, 'timetrack_confirm_events', { selections, dry_run: true });
    assert.equal(r.results.filter((x: any) => x.result === 'would_register').length, 40, JSON.stringify(r));
    assert.equal(r.results.filter((x: any) => x.reason === 'out_of_window').length, 3);
    assert.ok(!r.summary.includes('con error'), r.summary);

    const ranged = await tool(admin, 'timetrack_confirm_events', {
      selections, date_from: bogotaDateString(-150), date_to: bogotaDateString(-100), dry_run: true,
    });
    assert.equal(ranged.results.filter((x: any) => x.reason === 'out_of_window').length, 3);

    googleEvents.forEach((e: any) => { e.hideFromList = false; });
    const fromRange = await tool(admin, 'timetrack_confirm_events', {
      selections, date_from: bogotaDateString(-150), date_to: bogotaDateString(-100), dry_run: true,
    });
    assert.ok(fromRange.results.every((x: any) => x.result === 'would_register'), JSON.stringify(fromRange));

    failDirect = true;
    googleEvents = [];
    const unavailable = await tool(admin, 'timetrack_confirm_events', { event_ids: ['temporary'], dry_run: true });
    assert.equal(unavailable.results[0].reason, 'lookup_unavailable');
    assert.equal(unavailable.isError, false);
  });

  await test('MCP confirms a date range without ids using weekly confirmation rules', async () => {
    const u = await login('rango');
    await sql(
      'UPDATE users SET google_access_token_enc=?, token_expires_at=? WHERE id=?',
      await encryptSecret('fake-google-token', secret), Date.now() + 3600_000, u.id
    );
    await sql("INSERT INTO projects(id,client_id,name) VALUES ('prange','c1','RANGO - WEB')");
    await sql("INSERT INTO calendar_rules(id,pattern,project_id,task_id,priority) VALUES ('range-rule','RANGO','prange',NULL,100)");
    const day = bogotaDateString(-1);
    const locked = bogotaDateString(-8);
    const first = [
      event('r-registered','RANGO - registrado',6,7,day),
      event('r-legacy','RANGO - anterior',7,8,day),
      event('r-discarded','RANGO - descartado',8,9,day),
      event('r-unmatched','Zzzzz qqqqq',9,10,day),
      event('r-locked','RANGO - cerrado',10,11,locked),
    ];
    const second = [
      event('r-pending','RANGO - nuevo trabajo',11,12,day),
      event('r-pending2','RANGO - segunda actividad',13,14,bogotaDateString(1)),
      event('r-before','RANGO - antes',11,12,bogotaDateString(-9)),
      event('r-after','RANGO - después',11,12,bogotaDateString(2)),
      event('r-lunch','Almuerzo',15,16,day),
      { id:'r-allday', summary:'RANGO - todo el día', start:{date:day}, end:{date:bogotaDateString(0)} },
    ];
    const insert = "INSERT INTO time_entries(id,user_id,project_id,task_id,description,started_at,ended_at,duration_seconds,source,calendar_event_id) VALUES (?,?,'p1','single',?,?,?,3600,?,?)";
    await sql(insert,'r-e1',u.id,'Registrado',day+'T06:00:00-05:00',day+'T07:00:00-05:00','calendar','r-registered');
    await sql(insert,'r-e2',u.id,'RANGO - anterior',day+'T07:00:00-05:00',day+'T08:00:00-05:00','manual',null);
    await sql('INSERT INTO calendar_discarded_events(user_id,calendar_event_id,discarded_at) VALUES (?,?,?)',u.id,'r-discarded',new Date().toISOString());

    let fail = false;
    const pages: string[] = [];
    globalThis.fetch = (async (input: any) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
      if (url.hostname !== 'www.googleapis.com' || !url.pathname.endsWith('/events')) {
        throw new Error('Unexpected external request: ' + url.pathname);
      }
      if (fail) return new Response('fail',{status:503});
      const page = url.searchParams.get('pageToken') || '';
      pages.push(page);
      return page
        ? Response.json({items:second})
        : Response.json({items:first,nextPageToken:'page2'});
    }) as typeof fetch;

    const count = async () => (await sql('SELECT COUNT(*) AS n FROM time_entries WHERE user_id=?',u.id))[0].n;
    const range = {date_from:locked,date_to:bogotaDateString(1)};
    const preview = await tool(u,'timetrack_confirm_events',{...range,dry_run:true});
    assert.equal(preview.isError,false,JSON.stringify(preview));
    assert.equal(preview.dry_run,true);
    const state = (r:any) => Object.fromEntries(r.results.map((x:any)=>[x.calendar_event_id,x.reason || x.result]));
    assert.deepEqual(state(preview),{
      'r-registered':'already_registered',
      'r-legacy':'matched_legacy',
      'r-discarded':'discarded',
      'r-unmatched':'no_project',
      'r-locked':'locked',
      'r-pending':'would_register',
      'r-pending2':'would_register',
    },JSON.stringify(preview));
    assert.deepEqual(pages,['','page2']);
    assert.equal(await count(),2);
    assert.equal((await sql("SELECT COUNT(*) AS n FROM tasks WHERE project_id='prange'"))[0].n,0);
    assert.ok(preview.results.filter((x:any)=>x.result==='would_register').every((x:any)=>x.project==='RANGO - WEB' && x.task==='General'));

    for (const bad of [
      {},
      {date_from:'2026-02-30',date_to:'2026-03-01'},
      {date_from:day,date_to:locked},
      {date_to:day},
      {date_from:bogotaDateString(-31),date_to:bogotaDateString(0)},
      {event_ids:[],...range},
      {...range,dry_run:'true'},
    ]) {
      const r = await tool(u,'timetrack_confirm_events',bad);
      assert.ok(r.error,JSON.stringify({bad,r}));
    }
    assert.equal(await count(),2);

    const max = await tool(u,'timetrack_confirm_events',{date_from:bogotaDateString(-30),date_to:bogotaDateString(0),dry_run:true});
    assert.equal(max.isError,false,JSON.stringify(max));

    const explicit = await tool(u,'timetrack_confirm_events',{event_ids:['r-pending2'],...range,dry_run:true});
    assert.equal(explicit.results.length,1,JSON.stringify(explicit));
    assert.equal(explicit.results[0].calendar_event_id,'r-pending2');

    fail = true;
    const failed = await tool(u,'timetrack_confirm_events',range);
    assert.ok(failed.error);
    assert.equal(await count(),2);
    fail = false;

    const applied = await tool(u,'timetrack_confirm_events',range);
    assert.equal(applied.counts.registered,2,JSON.stringify(applied));
    assert.equal(await count(),4);
    const general = await sql("SELECT name FROM tasks WHERE project_id='prange'");
    assert.deepEqual(general,[{name:'General'}]);
    const again = await tool(u,'timetrack_confirm_events',range);
    assert.equal(again.counts.registered,0,JSON.stringify(again));
    assert.equal(await count(),4);
  });

  console.log(passed + ' UX block 4 tests passed.');
} finally {
  globalThis.fetch = originalFetch;
  await proxy.dispose();
  fs.rmSync(tmp, { recursive: true, force: true });
}
