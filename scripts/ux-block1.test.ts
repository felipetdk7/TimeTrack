// Isolated integration tests: in-memory D1 and mocked Google Calendar.
// Run: node --import tsx scripts/ux-block1.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { getPlatformProxy } from 'wrangler';
import worker from '../worker/index';
import { encryptSecret } from '../worker/lib/crypto';
import { bogotaDateString } from '../worker/lib/bogota';
import {
  calendarEmptySummary,
  describeCalendarSync,
} from '../src/data/calendarSync';

const root = path.resolve(import.meta.dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'timetrack-ux-'));
const configPath = path.join(tmp, 'wrangler.toml');
fs.writeFileSync(
  configPath,
  'name = "timetrack-test"\ncompatibility_date = "2025-02-10"\n[[d1_databases]]\nbinding = "DB"\ndatabase_name = "test"\ndatabase_id = "00000000-0000-0000-0000-000000000001"\n'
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

const proxy = await getPlatformProxy<any>({
  configPath,
  persist: false,
  remoteBindings: false,
  envFiles: [],
});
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
const today = bogotaDateString(0);
const closed = bogotaDateString(-10);

let googleFails = false;
let googleRequests: URL[] = [];
let googleEvents: Array<{ id: string; summary: string; start: any; end: any }> = [];

function event(id: string, summary: string, hour = 9, date = today) {
  return {
    id,
    summary,
    start: { dateTime: `${date}T${String(hour).padStart(2, '0')}:00:00-05:00` },
    end: { dateTime: `${date}T${String(hour + 1).padStart(2, '0')}:00:00-05:00` },
  };
}

globalThis.fetch = (async (input: any) => {
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
  if (url.hostname === 'www.googleapis.com' && url.pathname.includes('/calendar/')) {
    googleRequests.push(url);
    if (googleFails) return new Response('failure', { status: 500 });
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

async function rpc(user: User, method: string, params: unknown = {}) {
  const res = await worker.fetch(
    new Request('http://localhost/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + user.token },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    }) as any,
    env,
    ctx
  );
  assert.equal(res.status, 200);
  return ((await res.json()) as any).result;
}

async function tool(user: User, name: string, args: Record<string, unknown>) {
  const result = await rpc(user, 'tools/call', { name, arguments: args });
  return { ...JSON.parse(result.content[0].text), isError: Boolean(result.isError) };
}

async function login(name: string): Promise<User> {
  const r = await api(null, 'POST', '/api/auth/dev-login', {
    email: name + '.prueba@theideasfactory.com.co',
  });
  assert.equal(r.status, 200);
  const cookie = (r.res.headers.get('set-cookie') || '').split(';')[0];
  const user = { id: r.json.user.id, cookie, token: '' };
  const t = await api(user, 'POST', '/api/tokens', { name: 'test' });
  user.token = t.json.token;
  assert.ok(Boolean(user.token));
  return user;
}

async function apply(files: string[]) {
  for (const file of files) {
    const statements = splitSql(fs.readFileSync(path.join(root, 'migrations', file), 'utf8'));
    await db.batch(statements.map((s) => db.prepare(s)));
  }
}

const snapshotTables = [
  'tasks', 'time_entries', 'calendar_match_rules', 'calendar_discarded_events',
  'calendar_sync_state', 'api_tokens',
];
async function snapshot(tables = snapshotTables) {
  const out: Record<string, unknown> = {};
  for (const t of tables) out[t] = await sql('SELECT * FROM ' + t + ' ORDER BY rowid');
  return out;
}
function assertSame(actual: Record<string, unknown>, expected: Record<string, unknown>) {
  for (const key of Object.keys(expected)) {
    assert.ok(JSON.stringify(actual[key]) === JSON.stringify(expected[key]), 'Unexpected change in ' + key);
  }
}
const business = () => snapshot(['tasks', 'time_entries', 'calendar_match_rules']);

let slot = 0;
function nextSlot() {
  // Use different open days to avoid overlap between independent cases.
  const n = slot++;
  const day = bogotaDateString(-Math.floor(n / 8));
  const hour = 8 + (n % 8);
  return {
    date: day,
    start: String(hour).padStart(2, '0') + ':00',
    end: String(hour + 1).padStart(2, '0') + ':00',
  };
}

async function log(user: User, project: string, extra: Record<string, unknown> = {}) {
  const s = nextSlot();
  return tool(user, 'timetrack_log_time', {
    project_id: project,
    date: s.date,
    start_time: s.start,
    end_time: s.end,
    ...extra,
  });
}

try {
  const files = fs.readdirSync(path.join(root, 'migrations')).filter((f) => f.endsWith('.sql')).sort();
  await apply(files.filter((f) => f < '0005'));
  await sql("INSERT INTO clients(id,name) VALUES ('c1','BML'),('c2','CAP'),('c3','RM')");
  for (const [id, client, name] of [
    ['p1', 'c1', 'BML - Web'],
    ['p2', 'c1', 'BML - Design'],
    ['p3', 'c2', 'CAP - EMAILS'],
    ['p4', 'c3', 'RM - WEB'],
    ['p5', 'c3', 'RM - WEB FREELANCER PIPELINE DE CALIDAD'],
    ['existing', 'c1', 'Existing General project'],
    ['archived', 'c1', 'Archived project'],
  ]) {
    await sql('INSERT INTO projects(id,client_id,name,active) VALUES (?,?,?,?)',
      id, client, name, id === 'archived' ? 0 : 1);
  }
  await sql("INSERT INTO tasks(id,project_id,name,estimated_hours) VALUES ('legacy','existing','General',8),('legacy2','p1','Legacy task',3.5)");
  await sql("INSERT INTO users(id,email,name) VALUES ('legacy-user','legacy@example.com','Legacy')");
  await sql("INSERT INTO time_entries(id,user_id,project_id,task_id,started_at,ended_at,duration_seconds) VALUES ('legacy-entry','legacy-user','p1','legacy2','2020-01-01T10:00:00-05:00','2020-01-01T11:00:00-05:00',3600)");

  await test('additive migration preserves existing tasks, estimates and entries', async () => {
    const beforeTasks = await sql('SELECT * FROM tasks ORDER BY id');
    const beforeEntries = (await sql('SELECT * FROM time_entries ORDER BY id')).map(({ confirm_batch_id, ...rest }) => rest);
    await apply(files.filter((f) => f >= '0005'));
    const afterTasks = await sql('SELECT * FROM tasks ORDER BY id');
    assert.deepEqual(
      afterTasks.map(({ unestimated, estimate_value, ...rest }) => {
        assert.equal(unestimated, 0);
        assert.equal(estimate_value, rest.estimated_hours);
        return rest;
      }),
      beforeTasks
    );
    assert.deepEqual((await sql('SELECT * FROM time_entries ORDER BY id')).map(({ confirm_batch_id, ...rest }) => rest), beforeEntries);
    assert.deepEqual(await sql('PRAGMA foreign_key_check'), []);
  });

  const a = await login('ana');
  const b = await login('bruno');
  const admin = await login('admin');

  await test('MCP schema: task is optional and dry_run is documented', async () => {
    const { tools } = await rpc(a, 'tools/list');
    const schema = tools.find((t: any) => t.name === 'timetrack_log_time').inputSchema;
    assert.deepEqual(schema.required, ['project_id', 'date']);
    assert.equal(schema.properties.dry_run.type, 'boolean');
  });

  await test('R1: MCP, web and Calendar share one General task per project, assigned to the first user logging time', async () => {
    const concurrent = await Promise.all([log(a, 'p2'), log(b, 'p2', { task_id: null, task_title: '' })]);
    for (const r of concurrent) assert.equal(r.isError, false, JSON.stringify(r));
    let general = await sql("SELECT * FROM tasks WHERE project_id='p2' AND name='General'");
    assert.equal(general.length, 1);
    assert.ok([a.id, b.id].includes(general[0].assignee_id));
    assert.equal(general[0].created_by, null);
    assert.equal(general[0].estimate_value, null);
    for (const r of concurrent) assert.equal(r.entry.taskId, general[0].id);

    const s1 = nextSlot();
    const web = await api(admin, 'POST', '/api/entries', {
      projectId: 'p3', date: s1.date, startTime: s1.start, endTime: s1.end,
    });
    assert.equal(web.status, 200, JSON.stringify(web.json));
    const s2 = nextSlot();
    const cal = await api(admin, 'POST', '/api/calendar/confirm', {
      eventId: 'general-cal', projectId: 'p3', taskId: '',
      date: s2.date, startTime: s2.start, endTime: s2.end, title: 'Calendar general',
    });
    assert.equal(cal.status, 200, JSON.stringify(cal.json));
    assert.equal(cal.json.entry.taskId, web.json.entry.taskId);
    general = await sql("SELECT * FROM tasks WHERE project_id='p3' AND name='General'");
    assert.equal(general.length, 1);
    assert.equal(general[0].assignee_id, admin.id);
    assert.notEqual(general[0].id, concurrent[0].entry.taskId);

    const reused = await log(b, 'existing');
    assert.equal(reused.entry.taskId, 'legacy');
    const legacy = (await sql("SELECT * FROM tasks WHERE id='legacy'"))[0];
    assert.equal(legacy.estimated_hours, 8);
    assert.equal(legacy.assignee_id, b.id);

    const edited = await api(admin, 'PATCH', '/api/entries/' + web.json.entry.id, {
      projectId: 'p4', taskId: '',
    });
    assert.equal(edited.status, 200, JSON.stringify(edited.json));
    const p4 = await sql("SELECT * FROM tasks WHERE id=?", edited.json.entry.taskId);
    assert.equal(p4[0].name, 'General');
    assert.equal(p4[0].project_id, 'p4');
  });

  await test('R4: new tasks have no estimate unless one is given', async () => {
    const web = await api(a, 'POST', '/api/tasks', { projectId: 'p1', name: 'Web none' });
    const cal = await api(a, 'POST', '/api/tasks', { projectId: 'p1', name: 'Calendar none', calendarTitle: 'Calendar none' });
    const ad = await api(admin, 'POST', '/api/admin/tasks', { projectId: 'p1', name: 'Admin none' });
    const mc = await tool(a, 'timetrack_create_task', { project_id: 'p1', title: 'MCP none' });
    const logged = await log(a, 'p1', { task_title: 'Logged none' });
    const explicit = [
      (await api(a, 'POST', '/api/tasks', { projectId: 'p1', name: 'Web four', estimatedHours: 4 })).json.id,
      (await api(admin, 'POST', '/api/admin/tasks', { projectId: 'p1', name: 'Admin zero', estimatedHours: 0 })).json.id,
      (await tool(a, 'timetrack_create_task', { project_id: 'p1', title: 'MCP six', estimated_hours: 6 })).id,
    ];
    const imported = await api(admin, 'POST', '/api/admin/import-catalog', {
      rows: [
        { Client: 'BML', Project: 'BML - Web', Task: 'Import none' },
        { Client: 'BML', Project: 'BML - Web', Task: 'Import two', estimatedHours: 2 },
        { Client: 'BML', Project: 'BML - Web', Task: 'Legacy task', estimatedHours: 99 },
      ],
    });
    assert.equal(imported.status, 200);
    const csv = await worker.fetch(
      new Request('http://localhost/api/admin/import-catalog', {
        method: 'POST',
        headers: { 'content-type': 'text/csv', cookie: admin.cookie },
        body: 'Client,Project,Task,Hours\nBML,BML - Web,CSV none,\nBML,BML - Web,CSV three,3\n',
      }) as any, env, ctx);
    assert.equal(csv.status, 200);

    const boot = (await api(admin, 'GET', '/api/bootstrap')).json;
    const est = (id: string) => boot.tasks.find((t: any) => t.id === id).estimatedHours;
    const byName = (name: string) => boot.tasks.find((t: any) => t.projectId === 'p1' && t.name === name).estimatedHours;
    for (const id of [web.json.id, cal.json.id, ad.json.id, mc.id, logged.entry.taskId]) {
      assert.equal(est(id), null);
      assert.equal((await sql('SELECT estimate_value FROM tasks WHERE id=?', id))[0].estimate_value, null);
    }
    assert.deepEqual(explicit.map(est), [4, 0, 6]);
    assert.equal(byName('Import none'), null);
    assert.equal(byName('Import two'), 2);
    assert.equal(byName('CSV none'), null);
    assert.equal(byName('CSV three'), 3);
    assert.equal(byName('Legacy task'), 3.5);

    assert.equal((await api(admin, 'PATCH', '/api/tasks/' + mc.id, { estimatedHours: 5 })).status, 200);
    assert.equal((await sql('SELECT estimate_value FROM tasks WHERE id=?', mc.id))[0].estimate_value, 5);
    assert.equal((await api(admin, 'PATCH', '/api/tasks/' + mc.id, { estimatedHours: null })).status, 200);
    assert.equal((await sql('SELECT estimate_value FROM tasks WHERE id=?', mc.id))[0].estimate_value, null);
    assert.equal((await api(admin, 'PATCH', '/api/admin/tasks/' + mc.id, { estimatedHours: 7 })).status, 200);
    assert.equal((await sql('SELECT estimate_value FROM tasks WHERE id=?', mc.id))[0].estimate_value, 7);
  });

  await test('R2: rejected time entries leave tasks and learned rules unchanged', async () => {
    await sql("INSERT INTO tasks(id,project_id,name,active) VALUES ('arch','p1','Archived task',0),('free','p1','Free task',1)");
    // Reserve a known interval for user B.
    await sql("DELETE FROM time_entries WHERE user_id=?", b.id);
    const reserved = await tool(b, 'timetrack_log_time', {
      project_id: 'p1', task_id: 'legacy2', date: today, start_time: '20:00', end_time: '21:00',
    });
    assert.equal(reserved.isError, false, JSON.stringify(reserved));

    for (const title of ['Brand new', 'Archived task', 'Free task', undefined]) {
      for (const timing of [
        { date: closed, start_time: '08:00', end_time: '09:00' },
        { date: today, start_time: '20:30', end_time: '21:30' },
        { date: today, start_time: '23:00', end_time: '22:00' },
        { date: '2027-02-30', start_time: '08:00', end_time: '09:00' },
        { date: today, start_time: '25:00', end_time: '26:00' },
        { date: today },
      ]) {
        // General already exists in p2; use p5 to verify no General task is created.
        const project = title === undefined ? 'p5' : 'p1';
        const before = await business();
        const r = await tool(b, 'timetrack_log_time', {
          project_id: project, ...(title ? { task_title: title } : {}), ...timing, notes: 'RM - failure',
        });
        assert.equal(r.isError, true, JSON.stringify({ title, timing, r }));
        assertSame(await business(), before);

        for (const route of ['/api/entries', '/api/calendar/confirm']) {
          const payload = {
            eventId: 'fail-' + route, projectId: project,
            ...(title ? { taskTitle: title } : {}),
            date: timing.date, startTime: timing.start_time, endTime: timing.end_time,
            title: 'RM - failure',
          };
          const w = await api(b, 'POST', route, payload);
          assert.ok(w.status >= 400, JSON.stringify({ route, payload, body: w.json }));
          assertSame(await business(), before);
        }
      }
    }

    let before = await business();
    const forbidden = await api(a, 'POST', '/api/entries', {
      userId: b.id, projectId: 'p5', date: today, startTime: '22:00', endTime: '23:00',
    });
    assert.equal(forbidden.status, 403);
    const spoof = await tool(a, 'timetrack_log_time', {
      user_id: b.id, project_id: 'p5', task_title: 'Spoof', date: today, start_time: '22:00', end_time: '23:00',
    });
    assert.equal(spoof.isError, true);
    assert.equal((await log(a, 'archived')).isError, true);
    assert.equal((await log(a, 'p1', { task_id: 'legacy' })).isError, true);
    assert.equal((await log(a, 'p1', { task_id: 123 })).isError, true);
    assertSame(await business(), before);

    // Force a database failure after task creation to verify transactional rollback.
    await sql(`CREATE TRIGGER test_fail_entry BEFORE INSERT ON time_entries
      WHEN NEW.description = 'force failure'
      BEGIN SELECT RAISE(ABORT, 'forced failure'); END`);
    before = await business();
    const failMcp = await tool(a, 'timetrack_log_time', {
      project_id: 'p5', date: bogotaDateString(2), start_time: '08:00', end_time: '09:00', notes: 'force failure',
    });
    assert.equal(failMcp.isError, true);
    const failNamed = await tool(a, 'timetrack_log_time', {
      project_id: 'p1', task_title: 'Archived task', date: bogotaDateString(2), start_time: '08:00', end_time: '09:00', notes: 'force failure',
    });
    assert.equal(failNamed.isError, true);
    const failWeb = await api(a, 'POST', '/api/entries', {
      projectId: 'p5', date: bogotaDateString(2), startTime: '08:00', endTime: '09:00', note: 'force failure',
    });
    assert.equal(failWeb.status, 400);
    const failCal = await api(a, 'POST', '/api/calendar/confirm', {
      eventId: 'rollback', projectId: 'p5', date: bogotaDateString(2), startTime: '08:00', endTime: '09:00', note: 'force failure',
    });
    assert.equal(failCal.status, 400);
    assertSame(await business(), before);
    await sql('DROP TRIGGER test_fail_entry');

    const ok = await tool(a, 'timetrack_log_time', {
      project_id: 'p5', date: bogotaDateString(2), start_time: '08:00', end_time: '09:00', notes: 'RM - saved',
    });
    assert.equal(ok.isError, false, JSON.stringify(ok));
    const rules = await sql("SELECT * FROM calendar_match_rules WHERE user_id=? AND pattern_key='rm saved'", a.id);
    assert.equal(rules.length, 1);
    assert.equal(rules[0].task_id, ok.entry.taskId);
  });

  await test('dry_run returns the planned entry and writes nothing', async () => {
    await sql("INSERT INTO projects(id,client_id,name) VALUES ('dry','c1','Dry project')");
    const args = {
      project_id: 'dry', date: bogotaDateString(3), start_time: '10:00', duration_minutes: 90,
      notes: 'BML - preview', dry_run: true,
    };
    let before = await snapshot();
    const dry = await tool(a, 'timetrack_log_time', args);
    assert.equal(dry.isError, false, JSON.stringify(dry));
    assert.equal(dry.dry_run, true);
    assert.equal(dry.canWrite, true);
    assert.deepEqual(dry.project, { id: 'dry', name: 'Dry project' });
    assert.equal(dry.task.name, 'General');
    assert.equal(dry.task.id, null);
    assert.equal(dry.task.willCreate, true);
    assert.equal(dry.start, args.date + 'T10:00:00-05:00');
    assert.equal(dry.end, args.date + 'T11:30:00-05:00');
    assert.equal(dry.durationMinutes, 90);
    assert.equal(dry.period.locked, false);
    assertSame(await snapshot(), before);

    const named = await tool(a, 'timetrack_log_time', { ...args, project_id: 'p1', task_title: 'Archived task' });
    assert.equal(named.task.id, 'arch');
    assert.equal(named.task.willReactivate, true);
    const existing = await tool(a, 'timetrack_log_time', { ...args, project_id: 'p1', task_id: 'legacy2' });
    assert.equal(existing.task.name, 'Legacy task');

    const locked = await tool(a, 'timetrack_log_time', { ...args, date: closed });
    assert.equal(locked.period.locked, true);
    assert.equal(locked.canWrite, false);
    assert.equal(locked.error, 'Período cerrado.');
    const adminLocked = await tool(admin, 'timetrack_log_time', { ...args, date: closed });
    assert.equal(adminLocked.period.locked, false);
    assertSame(await snapshot(), before);
    const invalid = await tool(a, 'timetrack_log_time', { ...args, dry_run: 'true' });
    assert.equal(invalid.isError, true);
    assertSame(
      await business(),
      Object.fromEntries(
        Object.entries(before).filter(([key]) => ['tasks', 'time_entries', 'calendar_match_rules'].includes(key))
      )
    );

    const written = await tool(a, 'timetrack_log_time', { ...args, dry_run: false });
    assert.equal(written.isError, false, JSON.stringify(written));
    assert.equal(written.entry.durationMinutes, dry.durationMinutes);
    assert.equal(written.entry.startTime, dry.startTime);
    assert.equal(written.entry.endTime, dry.endTime);
    before = await snapshot();
    const overlap = await tool(a, 'timetrack_log_time', args);
    assert.equal(overlap.overlap, true);
    assert.equal(overlap.canWrite, false);
    assert.equal(overlap.task.id, written.entry.taskId);
    assertSame(await snapshot(), before);
  });

  for (const u of [a, b]) {
    await sql(
      'UPDATE users SET google_access_token_enc=?, token_expires_at=? WHERE id=?',
      await encryptSecret('fake-google-token', secret), Date.now() + 3600_000, u.id
    );
  }

  await test('calendar before first sync reports never synchronized', async () => {
    assert.equal((await api(a, 'GET', '/api/bootstrap')).json.lastCalendarSync, null);
    const state = await api(a, 'GET', '/api/calendar/state');
    assert.equal(state.json.syncedAt, null);
    assert.deepEqual(state.json.events, []);
  });

  await test('R3: calendar days honor zero and clamp to 31', async () => {
    const cases: Array<[Record<string, unknown>, number, number]> = [
      [{ days_back: 0, days_ahead: 0 }, 0, 0],
      [{ days_back: 1, days_ahead: 2 }, 1, 2],
      [{}, 7, 7],
      [{ days_back: 100, days_ahead: 32 }, 31, 31],
      [{ days_back: -4, days_ahead: -1 }, 0, 0],
      [{ days_back: 'abc', days_ahead: null }, 7, 7],
      [{ days_back: '0', days_ahead: '3' }, 0, 3],
      [{ days_back: 2.8, days_ahead: true }, 2, 7],
    ];
    for (const [args, back, ahead] of cases) {
      googleRequests = [];
      const r = await tool(a, 'timetrack_get_calendar_events', args);
      assert.equal(r.isError, false, JSON.stringify(r));
      assert.equal(googleRequests.length, 1);
      assert.equal(googleRequests[0].searchParams.get('timeMin'), bogotaDateString(-back) + 'T00:00:00-05:00');
      assert.equal(googleRequests[0].searchParams.get('timeMax'), bogotaDateString(ahead) + 'T23:59:59-05:00');
    }
    assert.equal((await api(a, 'GET', '/api/bootstrap')).json.lastCalendarSync, null);
  });

  await test('web and MCP return matching confidence', async () => {
    await sql("DELETE FROM calendar_match_rules WHERE user_id=?", a.id);
    for (const [id, type, key, project] of [
      ['h1', 'exact_title', 'historial exacto', 'p1'],
      ['h2', 'prefix', 'recordado', 'p2'],
    ]) {
      await sql("INSERT INTO calendar_match_rules(id,user_id,pattern_type,pattern_key,project_id,updated_at) VALUES (?,?,?,?,?,?)",
        id, a.id, type, key, project, new Date().toISOString());
    }
    // Give client c1 only these two projects remains ambiguous without keywords.
    googleEvents = [
      event('c-history', 'Historial exacto'),
      event('c-prefix', 'Recordado - algo'),
      event('c-exact', '[BML - Web] Algo'),
      event('c-medium', 'BML - Publicar landing'),
      event('c-low', 'CAP - Facturas'),
      event('c-none', 'Completamente desconocido'),
    ];
    const expected: Record<string, [string | null, string | null]> = {
      'c-history': ['history', 'high'],
      'c-prefix': ['history', 'medium'],
      'c-exact': ['exact', 'high'],
      'c-medium': ['suggested', 'medium'],
      'c-low': ['suggested', 'low'],
      'c-none': [null, null],
    };
    const web = await api(a, 'GET', '/api/calendar/suggestions');
    assert.equal(web.status, 200, JSON.stringify(web.json));
    const mcp = await tool(a, 'timetrack_get_calendar_events', {});
    for (const list of [web.json.events, mcp.events]) {
      assert.equal(list.length, 6);
      for (const e of list) {
        assert.deepEqual([e.matchSource ?? null, e.confidence ?? null], expected[e.id], e.id);
      }
    }
  });

  await test('discard and restore persist per user', async () => {
    assert.equal((await api(null, 'POST', '/api/calendar/discarded', { eventId: 'c-history' })).status, 401);
    assert.equal((await api(null, 'DELETE', '/api/calendar/discarded', { all: true })).status, 401);
    assert.equal((await api(null, 'GET', '/api/calendar/state')).status, 401);

    assert.equal((await api(a, 'POST', '/api/calendar/discarded', { eventId: 'c-history' })).status, 200);
    assert.equal((await api(a, 'POST', '/api/calendar/discarded', { eventId: 'c-history' })).status, 200);
    assert.equal((await api(a, 'POST', '/api/calendar/discarded', { eventIds: ['c-prefix', 'c-exact'] })).status, 200);
    assert.equal((await api(a, 'POST', '/api/calendar/discarded', { eventId: 5 })).status, 400);
    assert.equal((await api(a, 'POST', '/api/calendar/discarded', { eventId: 'x', userId: b.id })).status, 400);
    assert.equal((await api(a, 'DELETE', '/api/calendar/discarded', {})).status, 400);

    let state = (await api(a, 'GET', '/api/calendar/state')).json;
    assert.deepEqual(
      state.events.filter((e: any) => e.status === 'discarded').map((e: any) => e.id).sort(),
      ['c-exact', 'c-history', 'c-prefix']
    );
    const synced = (await api(a, 'GET', '/api/calendar/suggestions')).json;
    assert.equal(synced.events.find((e: any) => e.id === 'c-history').status, 'discarded');

    const other = (await api(b, 'GET', '/api/calendar/suggestions')).json;
    assert.ok(other.events.every((e: any) => e.status === 'pending' || e.status === 'unmatched'));
    await api(b, 'DELETE', '/api/calendar/discarded', { all: true });
    await api(b, 'DELETE', '/api/calendar/discarded', { eventId: 'c-history' });
    state = (await api(a, 'GET', '/api/calendar/state')).json;
    assert.equal(state.discardedIds.length, 3);

    await api(b, 'POST', '/api/calendar/discarded', { eventId: 'c-none' });
    assert.equal((await api(a, 'DELETE', '/api/calendar/discarded', { eventId: 'c-history' })).status, 200);
    state = (await api(a, 'GET', '/api/calendar/state')).json;
    assert.equal(state.events.find((e: any) => e.id === 'c-history').status, 'pending');
    assert.equal(state.discardedIds.length, 2);

    assert.equal((await api(a, 'DELETE', '/api/calendar/discarded', { all: true })).status, 200);
    state = (await api(a, 'GET', '/api/calendar/state')).json;
    assert.deepEqual(state.discardedIds, []);
    assert.ok(state.events.every((e: any) => e.status === 'pending' || e.status === 'unmatched'));
    assert.deepEqual((await api(b, 'GET', '/api/calendar/state')).json.discardedIds, ['c-none']);
  });

  await test('last sync and event list persist only after a successful web sync', async () => {
    const before = (await api(a, 'GET', '/api/bootstrap')).json.lastCalendarSync;
    assert.ok(before && Number.isFinite(Date.parse(before)));

    const registered = nextSlot();
    googleEvents = [event('registered', 'Ya registrado', 9), event('discarded', 'Descartado', 11)];
    const confirm = await api(a, 'POST', '/api/calendar/confirm', {
      eventId: 'registered', projectId: 'p1', taskId: 'legacy2',
      date: bogotaDateString(4), startTime: '09:00', endTime: '10:00', title: 'Ya registrado',
    });
    assert.equal(confirm.status, 200, JSON.stringify(confirm.json));
    await api(a, 'POST', '/api/calendar/discarded', { eventId: 'discarded' });
    const synced = await api(a, 'GET', '/api/calendar/suggestions');
    assert.equal(synced.json.registeredCount, 1);
    assert.deepEqual(calendarEmptySummary(synced.json.events, synced.json.registeredCount), {
      total: 2, discarded: 1, registered: 1, pending: 0,
    });
    assert.ok(registered);

    const old = new Date(Date.now() - 25 * 3600_000).toISOString();
    await sql('UPDATE calendar_sync_state SET last_synced_at=? WHERE user_id=?', old, a.id);
    googleFails = true;
    const failed = await api(a, 'GET', '/api/calendar/suggestions');
    assert.equal(failed.status, 502);
    googleFails = false;
    assert.equal((await api(a, 'GET', '/api/bootstrap')).json.lastCalendarSync, old);

    // A new session of the same user sees the same sync time and events.
    const again = await login('ana');
    assert.equal((await api(again, 'GET', '/api/bootstrap')).json.lastCalendarSync, old);
    googleRequests = [];
    const cached = await api(again, 'GET', '/api/calendar/state');
    assert.equal(cached.json.syncedAt, old);
    assert.equal(cached.json.registeredCount, 1);
    assert.ok(cached.json.events.some((e: any) => e.status === 'discarded'));
    assert.equal(googleRequests.length, 0);
    assert.notEqual((await api(b, 'GET', '/api/bootstrap')).json.lastCalendarSync, old);
    assert.equal((await api(admin, 'GET', '/api/bootstrap')).json.lastCalendarSync, null);

    const fresh = await api(a, 'GET', '/api/calendar/suggestions');
    assert.equal((await api(a, 'GET', '/api/bootstrap')).json.lastCalendarSync, fresh.json.syncedAt);
    assert.notEqual(fresh.json.syncedAt, old);
  });

  await test('relative sync labels and 24-hour warning', () => {
    const now = Date.parse('2026-12-29T20:00:00Z');
    const ago = (ms: number) => new Date(now - ms).toISOString();
    assert.deepEqual(describeCalendarSync(null, now), { label: 'Última sincronización: nunca', stale: true });
    assert.equal(describeCalendarSync(ago(10_000), now).label, 'Última sincronización: justo ahora');
    assert.equal(describeCalendarSync(ago(5 * 60_000), now).label, 'Última sincronización: hace 5 min');
    assert.equal(describeCalendarSync(ago(2 * 3600_000), now).label, 'Última sincronización: hace 2 h');
    assert.equal(describeCalendarSync(ago(24 * 3600_000), now).stale, false);
    assert.equal(describeCalendarSync(ago(24 * 3600_000 + 1), now).stale, true);
    assert.equal(describeCalendarSync('invalid', now).stale, true);
  });

  console.log('\n' + passed + ' UX block 1 tests passed.');
} finally {
  globalThis.fetch = originalFetch;
  await proxy.dispose();
  fs.rmSync(tmp, { recursive: true, force: true });
}
