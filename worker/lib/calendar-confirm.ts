import type { D1Database } from '@cloudflare/workers-types';
import type { GoogleCalendarEvent } from './google';
import { legacyEvent, loadLegacyEntries, matchLegacyEntries } from './calendar-legacy';
import {
  matchEventToCatalog,
  shouldSkipCalendarTitle,
  type CatalogClient,
  type CatalogProject,
  type CatalogTask,
  type CalendarRule,
} from './calendar-parser';
import { loadMatchInputs } from './match-context';
import { rememberEntryMatchStatements } from './match-memory';
import {
  entryWriteError,
  resolveEntryTask,
  validateEntryTime,
  writeEntryWithTask,
} from './entry-tasks';
import { bogotaDateFromIso, bogotaTimeFromIso, toMinutes } from './bogota';
import { entryTimesToIso } from './mappers';
import { hasOverlap } from './entries-logic';
import { loadUserLock } from './unlocks';

export type Catalog = {
  clients: CatalogClient[];
  projects: CatalogProject[];
  tasks: CatalogTask[];
  rules: CalendarRule[];
};

export async function loadCatalog(db: D1Database): Promise<Catalog> {
  const clients =
    (await db.prepare('SELECT id, name FROM clients WHERE active = 1').all<CatalogClient>()).results || [];
  const projects =
    (
      await db
        .prepare(
          `SELECT p.id, p.name, p.client_id, c.name as client_name
           FROM projects p JOIN clients c ON c.id = p.client_id WHERE p.active = 1`
        )
        .all<{ id: string; name: string; client_id: string; client_name: string }>()
    ).results?.map((p) => ({ id: p.id, name: p.name, clientId: p.client_id, clientName: p.client_name })) || [];
  const tasks =
    (
      await db
        .prepare('SELECT id, name, project_id FROM tasks WHERE active = 1')
        .all<{ id: string; name: string; project_id: string }>()
    ).results?.map((t) => ({ id: t.id, name: t.name, projectId: t.project_id })) || [];
  const rules =
    (
      await db
        .prepare('SELECT pattern, project_id, task_id, priority FROM calendar_rules WHERE active = 1')
        .all<{ pattern: string; project_id: string | null; task_id: string | null; priority: number }>()
    ).results?.map((r) => ({ pattern: r.pattern, projectId: r.project_id, taskId: r.task_id, priority: r.priority })) || [];
  return { clients, projects, tasks, rules };
}

export type RegisteredInfo = {
  entryId: string;
  hours: number;
  projectId: string;
  project: string;
  taskId: string;
  task: string;
  matchedLegacy?: boolean;
};

export async function loadRegisteredByEvent(
  db: D1Database,
  userId: string,
  events: GoogleCalendarEvent[] = []
): Promise<Map<string, RegisteredInfo>> {
  const rows =
    (
      await db
        .prepare(
          `SELECT e.id, e.calendar_event_id, e.duration_seconds, e.project_id, e.task_id,
                  p.name AS project_name, t.name AS task_name
           FROM time_entries e
           JOIN projects p ON p.id = e.project_id
           LEFT JOIN tasks t ON t.id = e.task_id
           WHERE e.user_id = ? AND e.calendar_event_id IS NOT NULL`
        )
        .bind(userId)
        .all<{
          id: string;
          calendar_event_id: string;
          duration_seconds: number | null;
          project_id: string;
          task_id: string;
          project_name: string;
          task_name: string | null;
        }>()
    ).results || [];
  const map = new Map<string, RegisteredInfo>();
  for (const r of rows) {
    map.set(r.calendar_event_id, {
      entryId: r.id,
      hours: Math.round(((r.duration_seconds || 0) / 3600) * 100) / 100,
      projectId: r.project_id,
      project: r.project_name,
      taskId: r.task_id,
      task: r.task_name || '',
    });
  }
  if (events.length > 0) {
    const legacy = matchLegacyEntries(events.map(legacyEvent), await loadLegacyEntries(db, userId));
    for (const [eventId, { entry: e }] of legacy) {
      if (map.has(eventId)) continue;
      map.set(eventId, {
        entryId: e.id,
        hours: Math.round(((e.duration_seconds || 0) / 3600) * 100) / 100,
        projectId: e.project_id,
        project: e.project_name,
        taskId: e.task_id,
        task: e.task_name || '',
        matchedLegacy: true,
      });
    }
  }
  return map;
}

export async function loadDiscardedIds(db: D1Database, userId: string): Promise<string[]> {
  const rows = await db
    .prepare(
      'SELECT calendar_event_id FROM calendar_discarded_events WHERE user_id = ? ORDER BY discarded_at, calendar_event_id'
    )
    .bind(userId)
    .all<{ calendar_event_id: string }>();
  return (rows.results || []).map((r) => r.calendar_event_id);
}

export async function loadSyncedEvents(
  db: D1Database,
  userId: string
): Promise<{ events: GoogleCalendarEvent[]; syncedAt: string | null }> {
  const state = await db
    .prepare('SELECT last_synced_at, events_json FROM calendar_sync_state WHERE user_id = ?')
    .bind(userId)
    .first<{ last_synced_at: string; events_json: string }>();
  if (!state) return { events: [], syncedAt: null };
  try {
    const parsed = JSON.parse(state.events_json);
    return { events: Array.isArray(parsed) ? parsed : [], syncedAt: state.last_synced_at };
  } catch {
    return { events: [], syncedAt: state.last_synced_at };
  }
}

export type CalendarRowStatus = 'registered' | 'discarded' | 'locked' | 'unmatched' | 'pending';

export async function buildCalendarRows(
  db: D1Database,
  userId: string,
  isAdmin: boolean,
  events: GoogleCalendarEvent[]
) {
  const catalog = await loadCatalog(db);
  const { learned, context } = await loadMatchInputs(db, userId);
  const registered = await loadRegisteredByEvent(db, userId, events);
  const discardedIds = await loadDiscardedIds(db, userId);
  const discarded = new Set(discardedIds);
  const { lockDays, isLocked } = await loadUserLock(db, userId, isAdmin);

  const rows = [];
  let registeredCount = 0;
  for (const evt of events) {
    if (shouldSkipCalendarTitle(evt.title)) continue;
    const date = bogotaDateFromIso(evt.startIso);
    const startTime = bogotaTimeFromIso(evt.startIso);
    const endTime = bogotaTimeFromIso(evt.endIso);
    const durationMinutes = Math.max(0, toMinutes(endTime) - toMinutes(startTime));
    const reg = registered.get(evt.id) || null;
    const match = matchEventToCatalog(
      evt.title,
      catalog.projects,
      catalog.tasks,
      catalog.clients,
      catalog.rules,
      learned,
      context
    );
    let status: CalendarRowStatus;
    if (reg) {
      status = 'registered';
      registeredCount++;
    } else if (discarded.has(evt.id)) status = 'discarded';
    else if (isLocked(date)) status = 'locked';
    else if (!match.projectId) status = 'unmatched';
    else status = 'pending';
    rows.push({
      id: evt.id,
      calendarEventId: evt.id,
      title: evt.title,
      date,
      startTime,
      endTime,
      durationMinutes,
      matchedProjectId: match.projectId,
      matchedTaskId: match.taskId,
      matchSource: match.matchSource,
      confidence: match.confidence ?? null,
      status,
      registered: reg
        ? {
            entryId: reg.entryId,
            hours: reg.hours,
            projectId: reg.projectId,
            project: reg.project,
            taskId: reg.taskId,
            task: reg.task,
            ...(reg.matchedLegacy ? { matchedLegacy: true } : {}),
          }
        : null,
    });
  }
  rows.sort((a, b) => (b.date + b.startTime).localeCompare(a.date + a.startTime));
  return { events: rows, registeredCount, discardedIds, lockDays };
}

export type ConfirmSelection = {
  eventId: string;
  projectId?: string | null;
  taskId?: string | null;
};

export type ConfirmOutcome = {
  eventId: string;
  title?: string;
  result: 'registered' | 'would_register' | 'already_registered' | 'skipped';
  reason?:
    | 'already_registered'
    | 'matched_legacy'
    | 'discarded'
    | 'no_project'
    | 'locked'
    | 'overlap'
    | 'not_found'
    | 'out_of_window'
    | 'lookup_unavailable'
    | 'invalid'
    | 'error';
  error?: string;
  entryId?: string;
  projectId?: string;
  project?: string;
  taskId?: string | null;
  task?: string;
  date?: string;
  startTime?: string;
  endTime?: string;
  hours?: number;
};

function plural(n: number, one: string, many: string) {
  return n + ' ' + (n === 1 ? one : many);
}

export function summarizeConfirm(outcomes: ConfirmOutcome[], dryRun: boolean) {
  const registered = outcomes.filter((o) => o.result === 'registered' || o.result === 'would_register').length;
  const count = (reason: ConfirmOutcome['reason']) =>
    outcomes.filter((o) => o.result !== 'registered' && o.result !== 'would_register' && o.reason === reason).length;
  const parts: string[] = [];
  const noProject = count('no_project');
  const locked = count('locked');
  const already = count('already_registered') + count('matched_legacy');
  const discarded = count('discarded');
  const overlap = count('overlap');
  const outside = count('out_of_window');
  const unavailable = count('lookup_unavailable');
  const other = outcomes.filter(
    (o) =>
      o.result !== 'registered' &&
      o.result !== 'would_register' &&
      !['no_project', 'locked', 'already_registered', 'matched_legacy', 'discarded', 'overlap', 'out_of_window', 'lookup_unavailable'].includes(o.reason || '')
  ).length;
  if (noProject) parts.push(noProject + ' sin proyecto');
  if (locked) parts.push(plural(locked, 'bloqueado', 'bloqueados'));
  if (already) parts.push(plural(already, 'ya registrado', 'ya registrados'));
  if (discarded) parts.push(plural(discarded, 'descartado', 'descartados'));
  if (overlap) parts.push(overlap + ' con cruce de horario');
  if (outside) parts.push(outside + ' fuera del rango');
  if (unavailable) parts.push(unavailable + ' sin consultar en Calendar');
  if (other) parts.push(plural(other, 'con error', 'con error'));
  const skipped = outcomes.length - registered;
  const head = (dryRun ? 'Se registrarían ' : 'Registrados ') + registered;
  return {
    text: parts.length ? head + ' · Omitidos ' + parts.join(' · ') : head + (skipped ? '' : ''),
    registered,
    skipped,
    skippedNoProject: noProject,
    skippedLocked: locked,
    skippedAlreadyRegistered: already,
    skippedDiscarded: discarded,
    skippedOverlap: overlap,
    skippedOther: other,
  };
}

/**
 * Confirms calendar events one by one. Each event is written in its own D1
 * batch (atomic per event); an event already registered by this user with the
 * same calendar_event_id is never written twice.
 */
export async function confirmCalendarEvents(
  db: D1Database,
  user: { id: string; isAdmin: boolean },
  selections: ConfirmSelection[],
  knownEvents: GoogleCalendarEvent[],
  options: {
    dryRun?: boolean;
    unresolved?: Map<string, 'out_of_window' | 'lookup_unavailable'>;
  } = {}
) {
  const dryRun = options.dryRun === true;
  const catalog = await loadCatalog(db);
  const { learned, context } = await loadMatchInputs(db, user.id);
  const registered = await loadRegisteredByEvent(db, user.id, knownEvents);
  const discarded = new Set(await loadDiscardedIds(db, user.id));
  const { isLocked } = await loadUserLock(db, user.id, user.isAdmin);
  const byId = new Map(knownEvents.map((e) => [e.id, e]));

  const slices =
    (
      await db
        .prepare('SELECT id, user_id, started_at, ended_at FROM time_entries WHERE user_id = ? AND is_running = 0')
        .bind(user.id)
        .all<{ id: string; user_id: string; started_at: string; ended_at: string }>()
    ).results?.map((row) => ({
      id: row.id,
      userId: row.user_id,
      date: bogotaDateFromIso(row.started_at),
      startTime: bogotaTimeFromIso(row.started_at),
      endTime: bogotaTimeFromIso(row.ended_at),
    })) || [];

  const outcomes: ConfirmOutcome[] = [];
  const seen = new Set<string>();
  for (const sel of selections) {
    const eventId = sel.eventId;
    if (seen.has(eventId)) continue;
    seen.add(eventId);
    const evt = byId.get(eventId);
    if (!evt || shouldSkipCalendarTitle(evt.title)) {
      const reason = options.unresolved?.get(eventId);
      if (reason) {
        outcomes.push({
          eventId,
          result: 'skipped',
          reason,
          error:
            reason === 'out_of_window'
              ? 'Evento fuera del rango consultado. Confírmalo en un lote más pequeño o indica date_from y date_to.'
              : 'No se pudo consultar el evento en Google Calendar. Inténtalo de nuevo.',
        });
      } else {
        outcomes.push({ eventId, result: 'skipped', reason: 'not_found', error: 'Evento no encontrado en la última sincronización.' });
      }
      continue;
    }
    const date = bogotaDateFromIso(evt.startIso);
    const startTime = bogotaTimeFromIso(evt.startIso);
    const endTime = bogotaTimeFromIso(evt.endIso);
    const base = { eventId, title: evt.title, date, startTime, endTime };

    const existing = registered.get(eventId);
    if (existing) {
      outcomes.push({
        ...base,
        result: 'already_registered',
        reason: existing.matchedLegacy ? 'matched_legacy' : 'already_registered',
        entryId: existing.entryId,
        projectId: existing.projectId,
        project: existing.project,
        taskId: existing.taskId,
        task: existing.task,
        hours: existing.hours,
      });
      continue;
    }
    if (discarded.has(eventId)) {
      outcomes.push({ ...base, result: 'skipped', reason: 'discarded' });
      continue;
    }
    if (isLocked(date)) {
      outcomes.push({ ...base, result: 'skipped', reason: 'locked', error: 'Período cerrado.' });
      continue;
    }

    const match = matchEventToCatalog(
      evt.title,
      catalog.projects,
      catalog.tasks,
      catalog.clients,
      catalog.rules,
      learned,
      context
    );
    const projectId = typeof sel.projectId === 'string' && sel.projectId ? sel.projectId : match.projectId;
    if (!projectId) {
      outcomes.push({ ...base, result: 'skipped', reason: 'no_project' });
      continue;
    }
    const project = catalog.projects.find((p) => p.id === projectId);
    if (!project) {
      outcomes.push({ ...base, result: 'skipped', reason: 'invalid', error: 'Proyecto no encontrado.' });
      continue;
    }
    let taskId: string | null | undefined;
    if (sel.taskId !== undefined) taskId = sel.taskId || null;
    else taskId = projectId === match.projectId ? match.taskId || null : null;

    const timeError = validateEntryTime(date, startTime, endTime);
    if (timeError) {
      outcomes.push({ ...base, result: 'skipped', reason: 'invalid', error: timeError });
      continue;
    }
    if (hasOverlap(slices, user.id, date, startTime, endTime)) {
      outcomes.push({ ...base, result: 'skipped', reason: 'overlap', error: 'Cruce de horario.' });
      continue;
    }

    const task = await resolveEntryTask(db, { userId: user.id, projectId, taskId, strictProject: true });
    if (task.error !== undefined) {
      outcomes.push({ ...base, result: 'skipped', reason: 'invalid', error: task.error });
      continue;
    }
    const { startedAt, endedAt, durationSeconds } = entryTimesToIso(date, startTime, endTime);
    const hours = Math.round((durationSeconds / 3600) * 100) / 100;

    if (dryRun) {
      outcomes.push({
        ...base,
        result: 'would_register',
        projectId,
        project: project.name,
        taskId: task.id,
        task: task.name,
        hours,
      });
      slices.push({ id: 'dry-' + eventId, userId: user.id, date, startTime, endTime });
      continue;
    }

    const id = 'entry-' + crypto.randomUUID();
    try {
      await writeEntryWithTask(
        db,
        task,
        {
          id,
          userId: user.id,
          projectId,
          description: 'Calendario: ' + evt.title,
          startedAt,
          endedAt,
          durationSeconds,
          source: 'calendar',
          calendarEventId: eventId,
        },
        [
          ...rememberEntryMatchStatements(db, user.id, evt.title, projectId, id),
          db
            .prepare('DELETE FROM calendar_discarded_events WHERE user_id = ? AND calendar_event_id = ?')
            .bind(user.id, eventId),
        ]
      );
    } catch (error) {
      const message = entryWriteError(error);
      if (message === 'Evento ya registrado.') {
        outcomes.push({ ...base, result: 'already_registered', reason: 'already_registered' });
      } else {
        outcomes.push({ ...base, result: 'skipped', reason: 'error', error: message });
      }
      continue;
    }
    const written = await db
      .prepare('SELECT task_id FROM time_entries WHERE id = ?')
      .bind(id)
      .first<{ task_id: string }>();
    const writtenTask = written
      ? await db.prepare('SELECT name FROM tasks WHERE id = ?').bind(written.task_id).first<{ name: string }>()
      : null;
    outcomes.push({
      ...base,
      result: 'registered',
      entryId: id,
      projectId,
      project: project.name,
      taskId: written?.task_id ?? task.id,
      task: writtenTask?.name ?? task.name,
      hours,
    });
    registered.set(eventId, {
      entryId: id,
      hours,
      projectId,
      project: project.name,
      taskId: written?.task_id ?? '',
      task: writtenTask?.name ?? task.name,
    });
    slices.push({ id, userId: user.id, date, startTime, endTime });
  }

  const summary = summarizeConfirm(outcomes, dryRun);
  return { dryRun, summary: summary.text, counts: summary, results: outcomes };
}

export function validCalendarEventId(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= 1024;
}
