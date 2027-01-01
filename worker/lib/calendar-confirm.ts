import type { D1Database } from '@cloudflare/workers-types';
import type { GoogleCalendarEvent } from './google';
import { findPossibleLegacy, legacyEvent, loadLegacyEntries, matchLegacyEntries, type LegacySuggestion } from './calendar-legacy';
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

export type PossibleInfo = {
  entryId: string;
  hours: number;
  projectId: string;
  project: string;
  taskId: string;
  task: string;
  date: string;
  startTime: string;
  endTime: string;
  note: string;
};

export type OverlapInfo = {
  entryId: string;
  project: string;
  task: string;
  date: string;
  startTime: string;
  endTime: string;
  note: string;
};

function entryHours(seconds: number | null | undefined) {
  return Math.round(((seconds || 0) / 3600) * 100) / 100;
}

/** Events for which the user answered "No, registrar igual" to a possible previous record. */
export async function loadLegacyRegisterDecisions(db: D1Database, userId: string): Promise<Set<string>> {
  const rows = await db
    .prepare(
      "SELECT calendar_event_id FROM calendar_legacy_decisions WHERE user_id = ? AND decision = 'register'"
    )
    .bind(userId)
    .all<{ calendar_event_id: string }>();
  return new Set((rows.results || []).map((r) => r.calendar_event_id));
}

// Event -> candidate entry the user dismissed with "No, registrar igual".
// That entry may overlap the event; the user already said it is a different record.
export async function loadLegacyRegisterDecisionEntries(db: D1Database, userId: string): Promise<Map<string, string>> {
  const rows = await db
    .prepare(
      "SELECT calendar_event_id, entry_id FROM calendar_legacy_decisions WHERE user_id = ? AND decision = 'register'"
    )
    .bind(userId)
    .all<{ calendar_event_id: string; entry_id: string }>();
  return new Map((rows.results || []).map((r) => [r.calendar_event_id, r.entry_id]));
}

export function withoutEntry<T extends { id: string }>(slices: T[], entryId: string | undefined): T[] {
  return entryId ? slices.filter((x) => x.id !== entryId) : slices;
}

export async function loadPossibleByEvent(
  db: D1Database,
  userId: string,
  events: GoogleCalendarEvent[],
  suggestions: Map<string, LegacySuggestion>,
  registered: Map<string, RegisteredInfo>
): Promise<Map<string, PossibleInfo>> {
  const out = new Map<string, PossibleInfo>();
  if (events.length === 0) return out;
  const dismissed = await loadLegacyRegisterDecisions(db, userId);
  const possible = findPossibleLegacy(events.map(legacyEvent), await loadLegacyEntries(db, userId), suggestions);
  for (const [eventId, { entry: e }] of possible) {
    if (registered.has(eventId) || dismissed.has(eventId)) continue;
    out.set(eventId, {
      entryId: e.id,
      hours: entryHours(e.duration_seconds),
      projectId: e.project_id,
      project: e.project_name,
      taskId: e.task_id,
      task: e.task_name || '',
      date: bogotaDateFromIso(e.started_at),
      startTime: bogotaTimeFromIso(e.started_at),
      endTime: e.ended_at ? bogotaTimeFromIso(e.ended_at) : '',
      note: e.description || '',
    });
  }
  return out;
}

type UserSlice = {
  id: string;
  project: string;
  task: string;
  date: string;
  startTime: string;
  endTime: string;
  note: string;
};

export async function loadUserSlices(db: D1Database, userId: string): Promise<UserSlice[]> {
  const rows = await db
    .prepare(
      'SELECT e.id, e.started_at, e.ended_at, e.description, p.name AS project_name, t.name AS task_name ' +
        'FROM time_entries e JOIN projects p ON p.id = e.project_id LEFT JOIN tasks t ON t.id = e.task_id ' +
        'WHERE e.user_id = ? AND e.is_running = 0 AND e.ended_at IS NOT NULL'
    )
    .bind(userId)
    .all<{ id: string; started_at: string; ended_at: string; description: string; project_name: string; task_name: string | null }>();
  return (rows.results || []).map((r) => ({
    id: r.id,
    project: r.project_name,
    task: r.task_name || '',
    date: bogotaDateFromIso(r.started_at),
    startTime: bogotaTimeFromIso(r.started_at),
    endTime: bogotaTimeFromIso(r.ended_at),
    note: r.description || '',
  }));
}

export function findOverlap(slices: UserSlice[], date: string, startTime: string, endTime: string): OverlapInfo | null {
  const s = toMinutes(startTime);
  const e = toMinutes(endTime);
  const hit = slices.find(
    (x) => x.date === date && s < toMinutes(x.endTime) && toMinutes(x.startTime) < e
  );
  if (!hit) return null;
  return {
    entryId: hit.id,
    project: hit.project,
    task: hit.task,
    date: hit.date,
    startTime: hit.startTime,
    endTime: hit.endTime,
    note: hit.note,
  };
}

export async function loadRegisteredByEvent(
  db: D1Database,
  userId: string,
  events: GoogleCalendarEvent[] = [],
  suggestions?: Map<string, LegacySuggestion>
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
    const legacy = matchLegacyEntries(events.map(legacyEvent), await loadLegacyEntries(db, userId), suggestions);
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

export type CalendarRowStatus = 'registered' | 'discarded' | 'locked' | 'possible' | 'unmatched' | 'pending';

export async function suggestForEvents(db: D1Database, userId: string, events: GoogleCalendarEvent[]) {
  const catalog = await loadCatalog(db);
  const { learned, context } = await loadMatchInputs(db, userId);
  const suggestions = new Map<string, LegacySuggestion>();
  const matches = new Map<string, ReturnType<typeof matchEventToCatalog>>();
  for (const evt of events) {
    const match = matchEventToCatalog(evt.title, catalog.projects, catalog.tasks, catalog.clients, catalog.rules, learned, context);
    matches.set(evt.id, match);
    suggestions.set(evt.id, { projectId: match.projectId || null, taskId: match.taskId || null });
  }
  return { catalog, matches, suggestions };
}

export async function buildCalendarRows(
  db: D1Database,
  userId: string,
  isAdmin: boolean,
  events: GoogleCalendarEvent[]
) {
  const { catalog, matches, suggestions } = await suggestForEvents(db, userId, events);
  const registered = await loadRegisteredByEvent(db, userId, events, suggestions);
  const possible = await loadPossibleByEvent(db, userId, events, suggestions, registered);
  const slices = await loadUserSlices(db, userId);
  const dismissedEntries = await loadLegacyRegisterDecisionEntries(db, userId);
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
    const match = matches.get(evt.id)!;
    const poss = reg ? null : possible.get(evt.id) || null;
    let status: CalendarRowStatus;
    if (reg) {
      status = 'registered';
      registeredCount++;
    } else if (discarded.has(evt.id)) status = 'discarded';
    else if (isLocked(date)) status = 'locked';
    else if (poss) status = 'possible';
    else if (!match.projectId) status = 'unmatched';
    else status = 'pending';
    const open = status === 'pending' || status === 'unmatched' || status === 'possible';
    const overlapSlices = withoutEntry(slices, dismissedEntries.get(evt.id));
    const found = open ? findOverlap(overlapSlices, date, startTime, endTime) : null;
    const overlap = found && poss && found.entryId === poss.entryId ? null : found;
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
      possiblePrevious: poss && status === 'possible' ? poss : null,
      overlap,
    });
  }
  rows.sort((a, b) => (a.date + a.startTime).localeCompare(b.date + b.startTime));
  return { events: rows, registeredCount, discardedIds, lockDays };
}

export type ConfirmSelection = {
  eventId: string;
  projectId?: string | null;
  taskId?: string | null;
  /** Include a low-confidence suggestion in a batch after the user reviewed it. */
  allowLowConfidence?: boolean;
};

export type ConfirmOutcome = {
  eventId: string;
  title?: string;
  result: 'registered' | 'would_register' | 'already_registered' | 'skipped';
  reason?:
    | 'already_registered'
    | 'matched_legacy'
    | 'possible_previous'
    | 'low_confidence'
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
  confidence?: 'high' | 'medium' | 'low' | null;
  possiblePrevious?: PossibleInfo;
  overlapWith?: OverlapInfo | null;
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
  const possible = count('possible_previous');
  const low = count('low_confidence');
  const overlap = count('overlap');
  const outside = count('out_of_window');
  const unavailable = count('lookup_unavailable');
  const other = outcomes.filter(
    (o) =>
      o.result !== 'registered' &&
      o.result !== 'would_register' &&
      !['no_project', 'locked', 'already_registered', 'matched_legacy', 'discarded', 'possible_previous', 'low_confidence', 'overlap', 'out_of_window', 'lookup_unavailable'].includes(o.reason || '')
  ).length;
  if (noProject) parts.push(noProject + ' sin proyecto');
  if (locked) parts.push(plural(locked, 'bloqueado', 'bloqueados'));
  if (already) parts.push(plural(already, 'ya registrado', 'ya registrados'));
  if (discarded) parts.push(plural(discarded, 'descartado', 'descartados'));
  if (possible) parts.push(possible + ' con posible registro previo');
  if (low) parts.push(low + ' con confianza baja');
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
    skippedPossiblePrevious: possible,
    skippedLowConfidence: low,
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
    /** Set for web batches: created entries get this id so the batch can be undone. */
    batchId?: string;
    /** Set for web batches: low-confidence suggestions are skipped unless allowed. */
    skipLowConfidence?: boolean;
  } = {}
) {
  const dryRun = options.dryRun === true;
  const catalog = await loadCatalog(db);
  const { learned, context } = await loadMatchInputs(db, user.id);
  const suggestions = new Map<string, LegacySuggestion>();
  for (const evt of knownEvents) {
    const m = matchEventToCatalog(evt.title, catalog.projects, catalog.tasks, catalog.clients, catalog.rules, learned, context);
    suggestions.set(evt.id, { projectId: m.projectId || null, taskId: m.taskId || null });
  }
  const registered = await loadRegisteredByEvent(db, user.id, knownEvents, suggestions);
  const possible = await loadPossibleByEvent(db, user.id, knownEvents, suggestions, registered);
  const detailSlices = await loadUserSlices(db, user.id);
  const dismissedEntries = await loadLegacyRegisterDecisionEntries(db, user.id);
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
    const possibleMatch = possible.get(eventId);
    if (possibleMatch) {
      outcomes.push({ ...base, result: 'skipped', reason: 'possible_previous', possiblePrevious: possibleMatch });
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
    const explicitProject = typeof sel.projectId === 'string' && Boolean(sel.projectId);
    const projectId = explicitProject ? sel.projectId : match.projectId;
    if (!projectId) {
      outcomes.push({ ...base, result: 'skipped', reason: 'no_project' });
      continue;
    }
    if (
      options.skipLowConfidence &&
      (!explicitProject || projectId === match.projectId) &&
      match.confidence === 'low' &&
      sel.allowLowConfidence !== true
    ) {
      outcomes.push({
        ...base,
        result: 'skipped',
        reason: 'low_confidence',
        confidence: 'low',
        projectId,
        project: catalog.projects.find((p) => p.id === projectId)?.name,
      });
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
    const dismissedEntry = dismissedEntries.get(eventId);
    if (hasOverlap(withoutEntry(slices, dismissedEntry), user.id, date, startTime, endTime)) {
      outcomes.push({
        ...base,
        result: 'skipped',
        reason: 'overlap',
        error: 'Cruce de horario.',
        overlapWith: findOverlap(withoutEntry(detailSlices, dismissedEntry), date, startTime, endTime),
      });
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
        confidence: explicitProject && projectId !== match.projectId ? null : match.confidence ?? null,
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
    if (options.batchId) {
      await db.prepare('UPDATE time_entries SET confirm_batch_id = ? WHERE id = ?').bind(options.batchId, id).run();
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
      confidence: explicitProject && projectId !== match.projectId ? null : match.confidence ?? null,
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
