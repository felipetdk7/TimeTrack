// Backfill calendar_event_id on legacy time entries. Dry-run by default.
//
// node --import tsx scripts/calendar-backfill.ts --remote --user felipe@theideasfactory.com.co [--events events.json]
// node --import tsx scripts/calendar-backfill.ts --local --persist /tmp/db --user ...
// Add --apply to write. Remote apply also requires --bookmark <D1 Time Travel bookmark>.
// --events: JSON array of {id,title,date,startTime,endTime} or {id,title,startIso,endIso},
//           or an object with an "events" array (e.g. MCP timetrack_get_calendar_events output).
// Only time_entries.calendar_event_id NULL values are filled. Nothing is deleted.
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import {
  legacyEvent,
  planBackfill,
  type LegacyEvent,
  type LegacyEntry,
  type BackfillLink,
} from '../worker/lib/calendar-legacy';

const root = path.resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
const has = (k: string) => args.includes(k);
const opt = (k: string) => {
  const i = args.indexOf(k);
  return i >= 0 ? args[i + 1] : undefined;
};
const remote = has('--remote');
const local = has('--local');
const apply = has('--apply');
const email = opt('--user');
if (remote === local || !email) {
  console.error('Usage: calendar-backfill.ts (--local|--remote) --user email [--events file] [--persist dir] [--apply --bookmark id]');
  process.exit(2);
}
if (apply && remote && !opt('--bookmark')) {
  console.error('Take a D1 Time Travel bookmark first and pass --bookmark <id>.');
  process.exit(2);
}

const lit = (v: string) => "'" + v.replaceAll("'", "''") + "'";

async function query(sql: string): Promise<any[]> {
  if (remote) {
    const token = process.env.TIMETRACK_CF_API_TOKEN || process.env.CLOUDFLARE_API_TOKEN;
    const account = process.env.CLOUDFLARE_ACCOUNT_ID;
    const database = process.env.TIMETRACK_D1_DATABASE_ID;
    if (!token || !account || !database) {
      throw new Error('Remote mode needs TIMETRACK_CF_API_TOKEN (or CLOUDFLARE_API_TOKEN), CLOUDFLARE_ACCOUNT_ID and TIMETRACK_D1_DATABASE_ID.');
    }
    const res = await fetch(
      'https://api.cloudflare.com/client/v4/accounts/' + account + '/d1/database/' + database + '/query',
      {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ sql }),
      }
    );
    const d: any = await res.json();
    if (!d.success) throw new Error(JSON.stringify(d.errors));
    return d.result.flatMap((r: any) => r.results || []);
  }
  const persist = opt('--persist');
  if (!persist) throw new Error('Local mode needs --persist <dir>.');
  const out = execFileSync(
    process.execPath,
    [
      path.join(root, 'node_modules/wrangler/bin/wrangler.js'),
      'd1', 'execute', 'timetrack-tif-db', '--local', '--env=', '--json',
      '--persist-to', persist, '--command', sql,
    ],
    { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
  );
  return JSON.parse(out).flatMap((r: any) => r.results || []);
}

function updateSql(l: BackfillLink) {
  return (
    'UPDATE time_entries SET calendar_event_id = ' + lit(l.calendarEventId) +
    ' WHERE id = ' + lit(l.entryId) +
    ' AND user_id = ' + lit(l.userId) +
    ' AND calendar_event_id IS NULL' +
    ' AND NOT EXISTS (SELECT 1 FROM time_entries other WHERE other.user_id = ' + lit(l.userId) +
    ' AND other.calendar_event_id = ' + lit(l.calendarEventId) + ');'
  );
}

const users = await query('SELECT id, email FROM users WHERE email = ' + lit(email));
if (users.length !== 1) throw new Error('User not found.');
const userId: string = users[0].id;

const events: LegacyEvent[] = [];
const states = await query('SELECT events_json FROM calendar_sync_state WHERE user_id = ' + lit(userId));
if (states[0]) {
  try {
    for (const e of JSON.parse(states[0].events_json)) {
      if (e?.id && e.startIso && e.endIso) events.push(legacyEvent(e));
    }
  } catch {
    // Ignore an unreadable cached list.
  }
}
const extra = opt('--events');
if (extra) {
  const parsed = JSON.parse(fs.readFileSync(extra, 'utf8'));
  const list = Array.isArray(parsed) ? parsed : parsed.events;
  if (!Array.isArray(list)) throw new Error('Invalid events file.');
  const live: LegacyEvent[] = list.map((e: any) =>
    e.startIso
      ? legacyEvent(e)
      : { id: e.calendar_event_id || e.id, title: e.title, date: e.date, startTime: e.startTime, endTime: e.endTime }
  );
  // Live events replace cached copies of the same id.
  const ids = new Set(live.map((e) => e.id));
  const kept = events.filter((e) => !ids.has(e.id));
  events.splice(0, events.length, ...kept, ...live);
}

const entries: LegacyEntry[] = await query(
  'SELECT e.id, e.user_id, e.project_id, e.task_id, e.description, e.started_at, e.ended_at, ' +
    'e.duration_seconds, e.calendar_event_id, p.name AS project_name, t.name AS task_name ' +
    'FROM time_entries e JOIN projects p ON p.id = e.project_id LEFT JOIN tasks t ON t.id = e.task_id ' +
    'WHERE e.is_running = 0 AND e.user_id = ' + lit(userId) + ' ORDER BY e.started_at'
);
const plan = planBackfill(events, entries);

console.log(JSON.stringify({
  mode: apply ? 'apply' : 'dry-run',
  user: email,
  events: events.length,
  links: plan.links.length,
  skipped: plan.skipped.length,
  ...(apply && remote ? { bookmark: opt('--bookmark') } : {}),
}, null, 2));
for (const l of plan.links) {
  console.log((apply ? 'link ' : 'would-link ') + l.date + ' ' + l.startTime + '-' + l.endTime + ' | ' + l.entryId + ' | ' + l.description.trim() + ' -> ' + l.calendarEventId + ' (' + l.eventTitle.trim() + ', ' + l.kind + ')');
}
for (const s of plan.skipped) {
  console.log('skip ' + s.date + ' | ' + s.entryId + ' | ' + s.description.trim() + ' | ' + s.reason);
}

if (apply && plan.links.length > 0) {
  for (let i = 0; i < plan.links.length; i += 20) {
    const chunk = plan.links.slice(i, i + 20);
    if (remote) await query(chunk.map(updateSql).join(String.fromCharCode(10)));
    else for (const l of chunk) await query(updateSql(l));
  }
  const after: any[] = await query(
    'SELECT id, calendar_event_id FROM time_entries WHERE user_id = ' + lit(userId)
  );
  const map = new Map(after.map((r) => [r.id, r.calendar_event_id]));
  const linked = plan.links.filter((l) => map.get(l.entryId) === l.calendarEventId).length;
  console.log(JSON.stringify({ applied: linked }));
}
