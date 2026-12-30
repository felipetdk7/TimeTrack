// Criterio UX review tests: in-memory D1 and mocked Google Calendar.
// Run: node --import tsx scripts/ux-criterio.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { getPlatformProxy } from 'wrangler';
import worker from '../worker/index';
import { encryptSecret } from '../worker/lib/crypto';
import { bogotaDateString } from '../worker/lib/bogota';
import { compareLegacy, findPossibleLegacy, legacyStrength, matchLegacyEntries, type LegacyEntry } from '../worker/lib/calendar-legacy';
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

const today = bogotaDateString(0);
const yesterday = bogotaDateString(-1);

try {
  const files = fs.readdirSync(path.join(root, 'migrations')).filter((f) => f.endsWith('.sql')).sort();
  for (const file of files) {
    await db.batch(splitSql(fs.readFileSync(path.join(root, 'migrations', file), 'utf8')).map((s) => db.prepare(s)));
  }
  await sql("INSERT INTO clients(id,name) VALUES ('c-tif','TIF'), ('c-bml','BML - BESPOKE MODULAR LIVING')");
  await sql("INSERT INTO projects(id,client_id,name) VALUES ('p-tif','c-tif','TIF-GENERAL'), ('p-bml','c-bml','BML - Web'), ('p-bmld','c-bml','BML - Design')");
  await sql("INSERT INTO tasks(id,project_id,name) VALUES ('t-tif','p-tif','Reunión'), ('t-bml','p-bml','Wireframes')");
  const a = await login('ana');
  const b = await login('bruno');
  for (const u of [a, b]) {
    await sql(
      'UPDATE users SET google_access_token_enc=?, token_expires_at=? WHERE id=?',
      await encryptSecret('fake-google-token', secret), Date.now() + 3600_000, u.id
    );
  }

  let n = 0;
  async function entry(user: User, date: string, start: string, end: string, description: string, project = 'p-tif', task: string | null = 't-tif') {
    const id = 'cr-' + ++n;
    const secs = (Number(end.slice(0, 2)) * 60 + Number(end.slice(3)) - Number(start.slice(0, 2)) * 60 - Number(start.slice(3))) * 60;
    await sql(
      "INSERT INTO time_entries(id,user_id,project_id,task_id,description,started_at,ended_at,duration_seconds,source) VALUES (?,?,?,?,?,?,?,?,'manual')",
      id, user.id, project, task, description, date + 'T' + start + ':00-05:00', date + 'T' + end + ':00-05:00', secs
    );
    return id;
  }
  function ev(id: string, summary: string, start: string, end: string, date = today) {
    return { id, summary, start: { dateTime: date + 'T' + start + ':00-05:00' }, end: { dateTime: date + 'T' + end + ':00-05:00' } };
  }
  const rows = async (user: User) => {
    const r = await api(user, 'GET', '/api/calendar/suggestions');
    assert.equal(r.status, 200, JSON.stringify(r.json));
    return r.json.events as any[];
  };
  const count = async () => (await sql('SELECT COUNT(*) AS n FROM time_entries'))[0].n;

  // P0-1 example: 4 h BML event starting when a 1 h TIF meeting was logged.
  const meeting = await entry(a, today, '09:00', '10:00', 'TIF Reunión semanal');
  // Strong by identical time range, different project and title.
  const sameTime = await entry(a, today, '14:00', '15:00', 'Nota manual');
  // Overlap with an existing entry that is not a legacy candidate by start, used for P0-3.
  googleEvents = [
    ev('bml-wire', 'BML - Wireframes home', '09:00', '13:00'),
    ev('same-time', 'Otro evento', '14:00', '15:00'),
    ev('late', 'Evento tarde', '18:00', '19:00'),
    ev('early', 'Evento temprano', '07:00', '08:00'),
    ev('loose', 'BML revisión cliente', '16:00', '17:00'),
  ] as any;

  await test('P0-1: a weak same-start candidate is "possible", not registered', async () => {
    const list = await rows(a);
    const bml = list.find((e) => e.id === 'bml-wire');
    assert.equal(bml.status, 'possible', JSON.stringify(bml));
    assert.equal(bml.possiblePrevious.entryId, meeting);
    assert.equal(bml.possiblePrevious.hours, 1);
    assert.equal(bml.registered ?? null, null);
    const same = list.find((e) => e.id === 'same-time');
    assert.equal(same.status, 'registered', JSON.stringify(same));
    assert.equal(same.registered.matchedLegacy, true);
    assert.equal(same.registered.entryId, sameTime);
  });

  await test('P1: chronological order and low-confidence suggestion for a client named without dash', async () => {
    const list = await rows(a);
    const keys = list.map((e) => e.date + ' ' + e.startTime);
    assert.deepEqual(keys, [...keys].sort());
    const loose = list.find((e) => e.id === 'loose');
    assert.ok(loose.matchedProjectId === 'p-bml' || loose.matchedProjectId === 'p-bmld', JSON.stringify(loose));
    assert.equal(loose.confidence, 'low');
    const plain = list.find((e) => e.id === 'early');
    assert.equal(plain.matchedProjectId || '', '');
  });

  await test('MCP get_calendar_events exposes possible_previous', async () => {
    const mcp = await tool(a, 'timetrack_get_calendar_events', {});
    const bml = mcp.events.find((e: any) => e.id === 'bml-wire');
    assert.equal(bml.possible_previous.entry_id, meeting, JSON.stringify(bml));
    assert.equal(bml.registered, null);
  });

  await test('batch, single confirm and MCP skip an unresolved possible event', async () => {
    const before = await count();
    const dry = await api(a, 'POST', '/api/calendar/confirm-batch', { events: [{ eventId: 'bml-wire', projectId: 'p-bml' }], dryRun: true });
    assert.equal(dry.json.results[0].reason, 'possible_previous', JSON.stringify(dry.json));
    const batch = await api(a, 'POST', '/api/calendar/confirm-batch', { events: [{ eventId: 'bml-wire', projectId: 'p-bml' }] });
    assert.equal(batch.json.counts.registered, 0, JSON.stringify(batch.json));
    const single = await api(a, 'POST', '/api/calendar/confirm', {
      eventId: 'bml-wire', projectId: 'p-bml', date: today, startTime: '09:00', endTime: '13:00', title: 'BML - Wireframes home',
    });
    assert.equal(single.status, 409, JSON.stringify(single.json));
    const mcp = await tool(a, 'timetrack_confirm_events', { event_ids: ['bml-wire'] });
    assert.equal(mcp.counts.registered, 0, JSON.stringify(mcp));
    const log = await tool(a, 'timetrack_log_time', {
      project_id: 'p-bml', date: today, start_time: '09:00', end_time: '13:00', notes: 'BML - Wireframes home', calendar_event_id: 'bml-wire',
    });
    assert.equal(log.possible_previous, true, JSON.stringify(log));
    assert.equal(await count(), before);
  });

  await test('"No, registrar igual" lets the event confirm normally', async () => {
    const before = (await rows(a)).find((e) => e.id === 'bml-wire');
    assert.equal(before.status, 'possible', JSON.stringify(before));
    const bad = await api(b, 'POST', '/api/calendar/legacy-decision', { eventId: 'bml-wire', decision: 'register' });
    assert.equal(bad.status, 409);
    const res = await api(a, 'POST', '/api/calendar/legacy-decision', { eventId: 'bml-wire', decision: 'register', entryId: meeting });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    const after = (await rows(a)).find((e) => e.id === 'bml-wire');
    assert.equal(after.overlap, null, JSON.stringify(after));
    assert.notEqual(after.status, 'possible');
    assert.notEqual(after.status, 'registered');
  });

  await test('P0-2: dry run writes nothing; batch stores an id; undo removes only that batch', async () => {
    const before = await count();
    const payload = { events: [{ eventId: 'bml-wire', projectId: 'p-bml' }, { eventId: 'late', projectId: 'p-tif' }, { eventId: 'loose' }], label: 'Hoy' };
    const dry = await api(a, 'POST', '/api/calendar/confirm-batch', { ...payload, dryRun: true });
    assert.equal(dry.json.dryRun, true);
    assert.equal(await count(), before);
    const looseDry = dry.json.results.find((r: any) => r.eventId === 'loose');
    assert.equal(looseDry.reason, 'low_confidence', JSON.stringify(dry.json));
    assert.equal(dry.json.results.find((r: any) => r.eventId === 'bml-wire').result, 'would_register', JSON.stringify(dry.json));

    const manual = await entry(a, yesterday, '08:00', '09:00', 'Manual previo');
    const res = await api(a, 'POST', '/api/calendar/confirm-batch', payload);
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.json.counts.registered, 2, JSON.stringify(res.json));
    assert.ok(res.json.batchId);
    assert.equal(res.json.undoWindowHours, 24);
    const tagged = await sql('SELECT id, calendar_event_id FROM time_entries WHERE confirm_batch_id = ?', res.json.batchId);
    assert.equal(tagged.length, 2);

    const foreign = await api(b, 'POST', '/api/calendar/confirm-batch/' + res.json.batchId + '/undo', {});
    assert.equal(foreign.status, 404);
    const undo = await api(a, 'POST', '/api/calendar/confirm-batch/' + res.json.batchId + '/undo', {});
    assert.equal(undo.status, 200, JSON.stringify(undo.json));
    assert.equal(undo.json.removed, 2);
    assert.equal((await sql('SELECT COUNT(*) AS n FROM time_entries WHERE id = ?', manual))[0].n, 1);
    assert.equal((await sql('SELECT COUNT(*) AS n FROM time_entries WHERE id = ?', meeting))[0].n, 1);
    const again = await api(a, 'POST', '/api/calendar/confirm-batch/' + res.json.batchId + '/undo', {});
    assert.equal(again.status, 409);
  });

  await test('P0-2: including a reviewed low-confidence suggestion registers it', async () => {
    const res = await api(a, 'POST', '/api/calendar/confirm-batch', {
      events: [{ eventId: 'loose', allowLowConfidence: true }],
    });
    assert.equal(res.json.counts.registered, 1, JSON.stringify(res.json));
  });

  await test('P0-2: undo refuses batches older than the window and keeps locked entries', async () => {
    const old = await api(a, 'POST', '/api/calendar/confirm-batch', { events: [{ eventId: 'early', projectId: 'p-tif' }] });
    assert.ok(old.json.batchId, JSON.stringify(old.json));
    await sql("UPDATE calendar_confirm_batches SET created_at = ? WHERE id = ?", new Date(Date.now() - 25 * 3600_000).toISOString(), old.json.batchId);
    const expired = await api(a, 'POST', '/api/calendar/confirm-batch/' + old.json.batchId + '/undo', {});
    assert.equal(expired.status, 400);
    assert.equal((await sql('SELECT COUNT(*) AS n FROM time_entries WHERE confirm_batch_id = ?', old.json.batchId))[0].n, 1);
  });

  await test('P0-3: an event blocked by overlap names the conflicting entry', async () => {
    googleEvents = [...googleEvents, ev('clash', 'Reunión que choca', '09:30', '10:30')] as any;
    const list = await rows(a);
    const clash = list.find((e) => e.id === 'clash');
    assert.ok(clash.overlap, JSON.stringify(clash));
    assert.equal(clash.overlap.entryId, meeting);
    const dry = await api(a, 'POST', '/api/calendar/confirm-batch', { events: [{ eventId: 'clash', projectId: 'p-tif' }], dryRun: true });
    const r = dry.json.results[0];
    assert.equal(r.reason, 'overlap', JSON.stringify(dry.json));
    assert.equal(r.overlapWith.entryId, meeting);
  });

  await test('"Sí, es este" links the candidate entry to the event', async () => {
    const cand = await entry(a, yesterday, '11:00', '12:00', 'Algo distinto');
    googleEvents = [...googleEvents, ev('maybe', 'BML - Otra tarea larga', '11:00', '15:00', yesterday)] as any;
    const row = (await rows(a)).find((e) => e.id === 'maybe');
    assert.equal(row.status, 'possible', JSON.stringify(row));
    assert.equal(row.possiblePrevious.entryId, cand);
    const res = await api(a, 'POST', '/api/calendar/legacy-decision', { eventId: 'maybe', decision: 'link', entryId: cand });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal((await sql('SELECT calendar_event_id FROM time_entries WHERE id = ?', cand))[0].calendar_event_id, 'maybe');
    const after = (await rows(a)).find((e) => e.id === 'maybe');
    assert.equal(after.status, 'registered');
  });

  await test('UI distinguishes legacy matches, possible records, overlap and weekly goal', () => {
    const app = fs.readFileSync(path.join(root, 'src/App.tsx'), 'utf8');
    const weekList = fs.readFileSync(path.join(root, 'src/components/WeekList.tsx'), 'utf8');
    const statusBadge = fs.readFileSync(path.join(root, 'src/components/StatusBadge.tsx'), 'utf8');
    const ui = app + '\n' + weekList + '\n' + statusBadge;
    assert.match(ui, /¿Ya lo registraste\?/);
    assert.match(ui, /Sí, ya está|Sí, es este/);
    assert.match(ui, /No, registrar/);
    assert.match(ui, /Choca con|Se cruza con/);
    assert.match(ui, /data-testid="batch-preview"/);
    assert.match(ui, /data-testid="confirm-week"/);
    assert.match(ui, /Confirmar día/);
    assert.match(ui, /Deshacer/);
    assert.match(app, /settings\.weeklyGoalHours \?\? 43/);
    assert.doesNotMatch(app, /\/ 2400/);
    assert.doesNotMatch(app, /hrs \/ 40/);
    const sheet = fs.readFileSync(path.join(root, 'src/Timesheet.tsx'), 'utf8');
    assert.match(sheet, /ArrowRight/);
    assert.match(sheet, /timesheet-mobile/);
  });

  await test('repeated daily meeting on the same day: only the overlapping event is registered', async () => {
    const logged = await entry(b, today, '09:00', '09:15', 'Daily TIF', 'p-tif', 't-tif');
    const saved = googleEvents;
    const afternoon = ev('daily-afternoon', 'Daily TIF', '15:00', '15:15');
    const morning = ev('daily-morning', 'Daily TIF', '09:00', '09:15');

    // The morning calendar event is absent, so only the afternoon one competes for the entry.
    googleEvents = [afternoon] as any;
    let list = await rows(b);
    const only = list.find((e) => e.id === 'daily-afternoon');
    assert.equal(only.status, 'possible', JSON.stringify(only));
    assert.equal(only.registered ?? null, null);
    assert.equal(only.possiblePrevious.entryId, logged);

    const mcp = await tool(b, 'timetrack_get_calendar_events', {});
    const mc = mcp.events.find((e: any) => e.id === 'daily-afternoon');
    assert.equal(mc.registered, null, JSON.stringify(mc));
    assert.equal(mc.possible_previous.entry_id, logged);

    const before = await count();
    const dry = await api(b, 'POST', '/api/calendar/confirm-batch', { events: [{ eventId: 'daily-afternoon', projectId: 'p-tif' }], dryRun: true });
    assert.equal(dry.json.results[0].reason, 'possible_previous', JSON.stringify(dry.json));
    const confirm = await tool(b, 'timetrack_confirm_events', { event_ids: ['daily-afternoon'], dry_run: true });
    assert.equal(confirm.results[0].reason, 'possible_previous', JSON.stringify(confirm));
    const log = await tool(b, 'timetrack_log_time', {
      project_id: 'p-tif', date: today, start_time: '15:00', end_time: '15:15',
      notes: 'Daily TIF', calendar_event_id: 'daily-afternoon', dry_run: true,
    });
    assert.equal(log.possible_previous, true, JSON.stringify(log));
    assert.equal(await count(), before);

    googleEvents = [afternoon, morning] as any;
    list = await rows(b);
    const m = list.find((e) => e.id === 'daily-morning');
    assert.equal(m.status, 'registered', JSON.stringify(m));
    assert.equal(m.registered.entryId, logged);
    assert.notEqual(list.find((e) => e.id === 'daily-afternoon').status, 'registered');

    const base: LegacyEntry = {
      id: 'daily', user_id: 'u', project_id: 'p', task_id: 't', description: 'Daily TIF',
      started_at: today + 'T09:00:00-05:00', ended_at: today + 'T09:15:00-05:00',
      duration_seconds: 900, calendar_event_id: null, project_name: 'P', task_name: 'T',
    };
    const later = { id: 'later', title: 'DAILY TIF (equipo)', date: today, startTime: '15:00', endTime: '15:15' };
    assert.equal(compareLegacy(later, base)?.kind, 'same_title');
    assert.equal(legacyStrength(later, base), 'weak');
    const projectOnly = { ...later, title: 'Otro asunto' };
    assert.equal(legacyStrength(projectOnly, base, { projectId: 'p' }), 'weak');
    assert.equal(legacyStrength(projectOnly, base, { taskId: 't' }), 'weak');

    const adjacent = { ...later, startTime: '09:15', endTime: '09:30' };
    assert.equal(matchLegacyEntries([adjacent], [base]).size, 0);
    assert.equal(findPossibleLegacy([adjacent], [base]).get('later')?.entry.id, 'daily');

    const partial = { ...later, startTime: '09:10', endTime: '10:00' };
    assert.equal(legacyStrength(partial, base), 'strong');
    assert.equal(legacyStrength({ ...projectOnly, startTime: '09:10', endTime: '10:00' }, base, { projectId: 'p' }), 'strong');
    assert.equal(legacyStrength({ ...projectOnly, startTime: '09:00', endTime: '09:15' }, base), 'strong');

    await sql('DELETE FROM time_entries WHERE id = ?', logged);
    googleEvents = saved;
    await rows(b);
  });

  await test('the same title on a different day is not a candidate', async () => {
    const base: LegacyEntry = {
      id: 'daily-prev', user_id: 'u', project_id: 'p', task_id: 't', description: 'Daily TIF',
      started_at: yesterday + 'T09:00:00-05:00', ended_at: yesterday + 'T09:15:00-05:00',
      duration_seconds: 900, calendar_event_id: null, project_name: 'P', task_name: 'T',
    };
    for (const [startTime, endTime] of [['09:00', '09:15'], ['15:00', '15:15']]) {
      const evt = { id: 'next-day', title: 'Daily TIF', date: today, startTime, endTime };
      assert.equal(compareLegacy(evt, base), null);
      assert.equal(legacyStrength(evt, base, { projectId: 'p', taskId: 't' }), 'weak');
      assert.equal(matchLegacyEntries([evt], [base]).size, 0);
      assert.equal(findPossibleLegacy([evt], [base]).size, 0);
    }
    const logged = await entry(b, yesterday, '15:00', '15:15', 'Daily distinto', 'p-tif', 't-tif');
    const saved = googleEvents;
    googleEvents = [ev('other-day', 'Daily distinto', '15:00', '15:15', today)] as any;
    const row = (await rows(b)).find((e) => e.id === 'other-day');
    assert.notEqual(row.status, 'registered', JSON.stringify(row));
    assert.notEqual(row.status, 'possible', JSON.stringify(row));
    assert.equal(row.possiblePrevious ?? null, null);
    await sql('DELETE FROM time_entries WHERE id = ?', logged);
    googleEvents = saved;
  });

  console.log(passed + ' criterio tests passed.');
} finally {
  globalThis.fetch = originalFetch;
  await proxy.dispose();
  fs.rmSync(tmp, { recursive: true, force: true });
}
