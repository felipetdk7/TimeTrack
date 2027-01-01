import type { D1Database } from '@cloudflare/workers-types';
import { findPossibleLegacy, legacyEvent, loadLegacyEntries, matchLegacyEntries } from '../lib/calendar-legacy';
import { loadUserLock } from '../lib/unlocks';
import type { GoogleCalendarEvent } from '../lib/google';
import { Hono } from 'hono';
import type { Env, AppVars } from '../env';
import { requireAuth } from '../middleware/auth';
import {
  matchEventToCatalog,
  shouldSkipCalendarTitle,
} from '../lib/calendar-parser';
import { rememberCalendarMatch, rememberEntryMatchStatements } from '../lib/match-memory';
import {
  buildCalendarRows,
  confirmCalendarEvents,
  loadLegacyRegisterDecisions,
  loadLegacyRegisterDecisionEntries,
  withoutEntry,
  loadUserSlices,
  findOverlap,
  suggestForEvents,
  loadDiscardedIds,
  loadSyncedEvents,
  validCalendarEventId,
  type ConfirmSelection,
} from '../lib/calendar-confirm';
import {
  entryWriteError,
  estimateColumns,
  resolveEntryTask,
  validateEntryTime,
  writeEntryWithTask,
} from '../lib/entry-tasks';
import { fetchCalendarEvents, getValidAccessToken } from '../lib/google';
import { bogotaDateFromIso, bogotaDateString, bogotaTimeFromIso } from '../lib/bogota';
import { entryTimesToIso, mapEntry } from '../lib/mappers';
import {
  hasOverlap,
  isEntryLocked,
  loadLockDays,
} from '../lib/entries-logic';

export const calendarRoutes = new Hono<{ Bindings: Env; Variables: AppVars }>();

async function loadCatalog(db: D1Database) {
  const clients =
    (
      await db.prepare('SELECT id, name FROM clients WHERE active = 1').all<{
        id: string;
        name: string;
      }>()
    ).results || [];
  const projects =
    (
      await db.prepare(
        `SELECT p.id, p.name, p.client_id, c.name as client_name
         FROM projects p JOIN clients c ON c.id = p.client_id WHERE p.active = 1`
      ).all<{
        id: string;
        name: string;
        client_id: string;
        client_name: string;
      }>()
    ).results?.map((p) => ({
      id: p.id,
      name: p.name,
      clientId: p.client_id,
      clientName: p.client_name,
    })) || [];
  const tasks =
    (
      await db.prepare(
        'SELECT id, name, project_id FROM tasks WHERE active = 1'
      ).all<{ id: string; name: string; project_id: string }>()
    ).results?.map((t) => ({
      id: t.id,
      name: t.name,
      projectId: t.project_id,
    })) || [];
  const rules =
    (
      await db.prepare(
        'SELECT pattern, project_id, task_id, priority FROM calendar_rules WHERE active = 1'
      ).all<{
        pattern: string;
        project_id: string | null;
        task_id: string | null;
        priority: number;
      }>()
    ).results?.map((r) => ({
      pattern: r.pattern,
      projectId: r.project_id,
      taskId: r.task_id,
      priority: r.priority,
    })) || [];
  return { clients, projects, tasks, rules };
}

calendarRoutes.get('/calendar/suggestions', requireAuth, async (c) => {
  const userId = c.get('userId');
  let token: string | null = null;
  try {
    token = await getValidAccessToken(c.env, c.env.DB, userId);
  } catch {
    return c.json(
      {
        error:
          'Tu autorización de Google Calendar expiró o fue revocada. Vuelve a conectar Google Calendar.',
        needsGoogleAuth: true,
      },
      401
    );
  }
  if (!token) {
    return c.json(
      {
        error:
          'Google Calendar no está autorizado para tu sesión. Conecta Google Calendar para continuar.',
        needsGoogleAuth: true,
      },
      401
    );
  }

  const minDate = bogotaDateString(-7);
  const maxDate = bogotaDateString(7);
  const timeMin = `${minDate}T00:00:00-05:00`;
  const timeMax = `${maxDate}T23:59:59-05:00`;

  let events: Awaited<ReturnType<typeof fetchCalendarEvents>>;
  try {
    events = await fetchCalendarEvents(token, timeMin, timeMax);
  } catch (e) {
    const status = (e as { status?: number }).status;
    if (status === 401 || status === 403) {
      return c.json(
        {
          error:
            'Google rechazó el acceso a tu Calendar (permiso faltante o vencido). Vuelve a conectar Google Calendar.',
          needsGoogleAuth: true,
        },
        403
      );
    }
    return c.json(
      {
        error: `No se pudo leer Google Calendar${status ? ` (error ${status})` : ''}. Intenta de nuevo en unos minutos.`,
      },
      502
    );
  }

  const syncedEvents: GoogleCalendarEvent[] = events.filter((evt) => !shouldSkipCalendarTitle(evt.title));
  const syncedAt = new Date().toISOString();
  await c.env.DB.prepare(
    `INSERT INTO calendar_sync_state (user_id, last_synced_at, events_json)
     VALUES (?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET
       last_synced_at = excluded.last_synced_at,
       events_json = excluded.events_json`
  )
    .bind(userId, syncedAt, JSON.stringify(syncedEvents))
    .run();

  return c.json(await buildCalendarResponse(c.env.DB, userId, syncedEvents, syncedAt, c.get('userRole') === 'admin'));
});

async function discardedEventIds(db: D1Database, userId: string): Promise<string[]> {
  return loadDiscardedIds(db, userId);
}

async function buildCalendarResponse(
  db: D1Database,
  userId: string,
  events: GoogleCalendarEvent[],
  syncedAt: string | null,
  isAdmin: boolean
) {
  const rows = await buildCalendarRows(db, userId, isAdmin, events);
  return { ...rows, syncedAt };
}

// Restores the last synced list after a reload without changing the sync time.
calendarRoutes.get('/calendar/state', requireAuth, async (c) => {
  const userId = c.get('userId');
  const state = await c.env.DB.prepare(
    'SELECT last_synced_at, events_json FROM calendar_sync_state WHERE user_id = ?'
  )
    .bind(userId)
    .first<{ last_synced_at: string; events_json: string }>();
  if (!state) {
    return c.json({
      events: [],
      syncedAt: null,
      registeredCount: 0,
      discardedIds: await discardedEventIds(c.env.DB, userId),
      lockDays: null,
    });
  }
  let events: GoogleCalendarEvent[] = [];
  try {
    const parsed = JSON.parse(state.events_json);
    if (Array.isArray(parsed)) events = parsed;
  } catch {
    events = [];
  }
  return c.json(await buildCalendarResponse(c.env.DB, userId, events, state.last_synced_at, c.get('userRole') === 'admin'));
});

function validEventId(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= 1024;
}

calendarRoutes.post('/calendar/discarded', requireAuth, async (c) => {
  const userId = c.get('userId');
  const body = await c.req.json<Record<string, unknown>>().catch(() => null);
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return c.json({ error: 'Solicitud inválida.' }, 400);
  }
  const keys = Object.keys(body);
  let ids: unknown;
  if (keys.length === 1 && keys[0] === 'eventId') ids = [body.eventId];
  else if (keys.length === 1 && keys[0] === 'eventIds') ids = body.eventIds;
  if (
    !Array.isArray(ids) ||
    ids.length === 0 ||
    ids.length > 1000 ||
    !ids.every(validEventId)
  ) {
    return c.json({ error: 'Evento de calendario inválido.' }, 400);
  }
  await c.env.DB.prepare(
    `INSERT INTO calendar_discarded_events (user_id, calendar_event_id, discarded_at)
     SELECT ?1, value, ?3 FROM json_each(?2) WHERE true
     ON CONFLICT(user_id, calendar_event_id) DO NOTHING`
  )
    .bind(userId, JSON.stringify([...new Set(ids)]), new Date().toISOString())
    .run();
  return c.json({ ok: true, discardedIds: await discardedEventIds(c.env.DB, userId) });
});

calendarRoutes.delete('/calendar/discarded', requireAuth, async (c) => {
  const userId = c.get('userId');
  let body: Record<string, unknown> | null = null;
  try {
    body = await c.req.json<Record<string, unknown>>();
  } catch {
    body = null;
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return c.json({ error: 'Solicitud inválida.' }, 400);
  }
  const keys = Object.keys(body);
  if (keys.length === 1 && body.all === true) {
    await c.env.DB.prepare('DELETE FROM calendar_discarded_events WHERE user_id = ?')
      .bind(userId)
      .run();
  } else if (keys.length === 1 && validEventId(body.eventId)) {
    await c.env.DB.prepare(
      'DELETE FROM calendar_discarded_events WHERE user_id = ? AND calendar_event_id = ?'
    )
      .bind(userId, body.eventId)
      .run();
  } else {
    return c.json({ error: 'Evento de calendario inválido.' }, 400);
  }
  return c.json({ ok: true, discardedIds: await discardedEventIds(c.env.DB, userId) });
});

calendarRoutes.post('/calendar/confirm', requireAuth, async (c) => {
  const body = await c.req.json<{
    eventId: string;
    projectId: string;
    taskId?: string | null;
    taskTitle?: string | null;
    note?: string;
    date?: string;
    startTime?: string;
    endTime?: string;
    title?: string;
  }>().catch(() => null);
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return c.json({ error: 'Solicitud inválida.' }, 400);
  }

  const userId = c.get('userId');
  const role = c.get('userRole');

  if (!validEventId(body.eventId)) {
    return c.json({ error: 'Evento de calendario inválido.' }, 400);
  }
  if (
    (body.note != null && typeof body.note !== 'string') ||
    (body.title != null && typeof body.title !== 'string')
  ) {
    return c.json({ error: 'Solicitud inválida.' }, 400);
  }

  const dup = await c.env.DB.prepare(
    `SELECT id FROM time_entries WHERE user_id = ? AND calendar_event_id = ?`
  )
    .bind(userId, body.eventId)
    .first();
  if (dup) {
    return c.json({ error: 'Evento ya registrado.' }, 400);
  }

  {
    const synced = await loadSyncedEvents(c.env.DB, userId);
    const stored = synced.events.find((e) => e.id === body.eventId);
    const targets = stored ? [legacyEvent(stored)] : [];
    if (
      typeof body.date === 'string' &&
      typeof body.startTime === 'string' &&
      typeof body.endTime === 'string'
    ) {
      targets.push({
        id: stored ? body.eventId + ':request' : body.eventId,
        title: body.title || stored?.title || '',
        date: body.date,
        startTime: body.startTime,
        endTime: body.endTime,
      });
    }
    const others = synced.events.filter((e) => e.id !== body.eventId).map(legacyEvent);
    const legacyEntries = await loadLegacyEntries(c.env.DB, userId);
    const suggestionSource = stored ? [stored] : [];
    const { suggestions } = await suggestForEvents(c.env.DB, userId, suggestionSource);
    const legacy = matchLegacyEntries([...targets, ...others], legacyEntries, suggestions);
    let found = targets.map((t) => legacy.get(t.id)).find(Boolean);
    // The requested title may differ from the stored one; also try the saved notes.
    if (!found && body.note) {
      const entries = await loadLegacyEntries(c.env.DB, userId);
      found = matchLegacyEntries(
        [{ id: body.eventId, title: body.note, date: String(body.date || ''), startTime: String(body.startTime || ''), endTime: String(body.endTime || '') }],
        entries,
        suggestions
      ).get(body.eventId);
    }
    if (found) {
      return c.json(
        { error: 'Evento ya registrado.', matched_legacy: true, entryId: found.entry.id },
        400
      );
    }
    const decided = await loadLegacyRegisterDecisions(c.env.DB, userId);
    if (!decided.has(body.eventId)) {
      const possible = findPossibleLegacy([...targets, ...others], legacyEntries, suggestions);
      const candidate = targets.map((t) => possible.get(t.id)).find(Boolean);
      if (candidate) {
        return c.json(
          {
            error: 'Posible registro previo. Indica si esa entrada es este evento antes de registrarlo.',
            possible_previous: true,
            entryId: candidate.entry.id,
          },
          409
        );
      }
    }
  }

  const date = body.date!;
  const startTime = body.startTime!;
  const endTime = body.endTime!;

  const { isLocked } = await loadUserLock(c.env.DB, userId, role === 'admin');
  if (isLocked(date)) {
    return c.json({ error: 'Período cerrado.' }, 400);
  }
  const validation = validateEntryTime(date, startTime, endTime);
  if (validation) return c.json({ error: validation }, 400);

  const slices = (
    await c.env.DB.prepare(
      `SELECT id, user_id, started_at, ended_at FROM time_entries WHERE user_id = ? AND is_running = 0`
    )
      .bind(userId)
      .all()
  ).results?.map((r) => {
    const row = r as {
      id: string;
      user_id: string;
      started_at: string;
      ended_at: string;
    };
    return {
      id: row.id,
      userId: row.user_id,
      date: bogotaDateFromIso(row.started_at),
      startTime: bogotaTimeFromIso(row.started_at),
      endTime: bogotaTimeFromIso(row.ended_at),
    };
  }) || [];

  const dismissedEntry = (await loadLegacyRegisterDecisionEntries(c.env.DB, userId)).get(body.eventId);
  if (hasOverlap(withoutEntry(slices, dismissedEntry), userId, date, startTime, endTime)) {
    const overlapWith = findOverlap(withoutEntry(await loadUserSlices(c.env.DB, userId), dismissedEntry), date, startTime, endTime);
    return c.json({ error: 'Cruce de horario.', overlapWith }, 400);
  }

  const { startedAt, endedAt, durationSeconds } = entryTimesToIso(
    date,
    startTime,
    endTime
  );

  const task = await resolveEntryTask(c.env.DB, {
    userId,
    projectId: body.projectId,
    taskId: body.taskId,
    taskTitle: body.taskTitle,
  });
  if (task.error !== undefined) return c.json({ error: task.error }, task.status);

  const id = 'entry-' + crypto.randomUUID();
  const learning =
    body.title && body.projectId
      ? rememberEntryMatchStatements(c.env.DB, userId, body.title, body.projectId, id)
      : [];
  try {
    await writeEntryWithTask(
      c.env.DB,
      task,
      {
        id,
        userId,
        projectId: body.projectId,
        description: body.note || `Calendario: ${body.title || body.eventId}`,
        startedAt,
        endedAt,
        durationSeconds,
        source: 'calendar',
        calendarEventId: body.eventId,
      },
      [
        ...learning,
        c.env.DB.prepare(
          'DELETE FROM calendar_discarded_events WHERE user_id = ? AND calendar_event_id = ?'
        ).bind(userId, body.eventId),
      ]
    );
  } catch (error) {
    return c.json({ error: entryWriteError(error) }, 400);
  }

  const row = await c.env.DB.prepare('SELECT * FROM time_entries WHERE id = ?')
    .bind(id)
    .first();
  return c.json({
    entry: row ? mapEntry(row as Parameters<typeof mapEntry>[0]) : null,
  });
});


// Batch confirm for "Confirmar día" / "Confirmar semana".
// Body: { events: [{ eventId, projectId?, taskId? }] } or { eventIds: [...] }, optional dryRun.
calendarRoutes.post('/calendar/confirm-batch', requireAuth, async (c) => {
  const userId = c.get('userId');
  const body = await c.req.json<Record<string, unknown>>().catch(() => null);
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return c.json({ error: 'Solicitud inválida.' }, 400);
  }
  if (body.dryRun !== undefined && typeof body.dryRun !== 'boolean') {
    return c.json({ error: 'dryRun debe ser true o false.' }, 400);
  }
  const selections: ConfirmSelection[] = [];
  if (Array.isArray(body.events)) {
    for (const item of body.events) {
      if (!item || typeof item !== 'object' || !validCalendarEventId((item as Record<string, unknown>).eventId)) {
        return c.json({ error: 'Evento de calendario inválido.' }, 400);
      }
      const row = item as Record<string, unknown>;
      if (row.projectId != null && typeof row.projectId !== 'string') {
        return c.json({ error: 'Proyecto inválido.' }, 400);
      }
      if (row.taskId != null && typeof row.taskId !== 'string') {
        return c.json({ error: 'Tarea inválida.' }, 400);
      }
      selections.push({
        eventId: row.eventId as string,
        ...(row.projectId !== undefined ? { projectId: row.projectId as string | null } : {}),
        ...(row.taskId !== undefined ? { taskId: row.taskId as string | null } : {}),
        ...(row.allowLowConfidence === true ? { allowLowConfidence: true } : {}),
      });
    }
  } else if (Array.isArray(body.eventIds)) {
    for (const id of body.eventIds) {
      if (!validCalendarEventId(id)) return c.json({ error: 'Evento de calendario inválido.' }, 400);
      selections.push({ eventId: id });
    }
  } else {
    return c.json({ error: 'Indica events o eventIds.' }, 400);
  }
  if (selections.length === 0 || selections.length > 500) {
    return c.json({ error: 'Indica entre 1 y 500 eventos.' }, 400);
  }
  if (body.label !== undefined && typeof body.label !== 'string') {
    return c.json({ error: 'Etiqueta inválida.' }, 400);
  }
  const synced = await loadSyncedEvents(c.env.DB, userId);
  const dryRun = body.dryRun === true;
  const batchId = dryRun ? undefined : 'batch-' + crypto.randomUUID();
  if (batchId) {
    await c.env.DB.prepare(
      'INSERT INTO calendar_confirm_batches (id, user_id, label, created_at) VALUES (?, ?, ?, ?)'
    )
      .bind(batchId, userId, String(body.label || '').slice(0, 200), new Date().toISOString())
      .run();
  }
  const result = await confirmCalendarEvents(
    c.env.DB,
    { id: userId, isAdmin: c.get('userRole') === 'admin' },
    selections,
    synced.events,
    { dryRun, skipLowConfidence: true, ...(batchId ? { batchId } : {}) }
  );
  const created = result.results.filter((r) => r.result === 'registered').length;
  if (batchId && created === 0) {
    await c.env.DB.prepare('DELETE FROM calendar_confirm_batches WHERE id = ?').bind(batchId).run();
  }
  return c.json({ ...result, batchId: batchId && created > 0 ? batchId : null, undoWindowHours: UNDO_WINDOW_HOURS });
});

const UNDO_WINDOW_HOURS = 24;

// Undoes one "Confirmar día/semana" batch: deletes only the entries it created, if still unlocked.
calendarRoutes.post('/calendar/confirm-batch/:id/undo', requireAuth, async (c) => {
  const userId = c.get('userId');
  const batchId = c.req.param('id');
  const batch = await c.env.DB.prepare(
    'SELECT id, created_at, undone_at FROM calendar_confirm_batches WHERE id = ? AND user_id = ?'
  )
    .bind(batchId, userId)
    .first<{ id: string; created_at: string; undone_at: string | null }>();
  if (!batch) return c.json({ error: 'Lote no encontrado.' }, 404);
  if (batch.undone_at) return c.json({ error: 'Este lote ya se deshizo.' }, 409);
  if (Date.now() - Date.parse(batch.created_at) > UNDO_WINDOW_HOURS * 3600_000) {
    return c.json({ error: 'El plazo para deshacer este lote (' + UNDO_WINDOW_HOURS + ' horas) ya pasó.' }, 400);
  }
  const rows =
    (
      await c.env.DB.prepare(
        'SELECT id, started_at FROM time_entries WHERE user_id = ? AND confirm_batch_id = ?'
      )
        .bind(userId, batchId)
        .all<{ id: string; started_at: string }>()
    ).results || [];
  const { isLocked } = await loadUserLock(c.env.DB, userId, c.get('userRole') === 'admin');
  const removable = rows.filter((r) => !isLocked(bogotaDateFromIso(r.started_at)));
  if (removable.length > 0) {
    await c.env.DB.batch(
      removable.map((r) =>
        c.env.DB.prepare('DELETE FROM time_entries WHERE id = ? AND user_id = ? AND confirm_batch_id = ?').bind(r.id, userId, batchId)
      )
    );
  }
  const locked = rows.length - removable.length;
  if (locked === 0) {
    await c.env.DB.prepare("UPDATE calendar_confirm_batches SET undone_at = ? WHERE id = ?")
      .bind(new Date().toISOString(), batchId)
      .run();
  }
  return c.json({ ok: true, removed: removable.length, locked, removedIds: removable.map((r) => r.id) });
});

// Resolves a "Posible registro previo": link the candidate entry, or allow registering the event.
calendarRoutes.post('/calendar/legacy-decision', requireAuth, async (c) => {
  const userId = c.get('userId');
  const body = await c.req.json<Record<string, unknown>>().catch(() => null);
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return c.json({ error: 'Solicitud inválida.' }, 400);
  }
  if (!validEventId(body.eventId) || (body.decision !== 'link' && body.decision !== 'register')) {
    return c.json({ error: 'Solicitud inválida.' }, 400);
  }
  const eventId = body.eventId as string;
  const synced = await loadSyncedEvents(c.env.DB, userId);
  const state = await buildCalendarRows(c.env.DB, userId, c.get('userRole') === 'admin', synced.events);
  const row = state.events.find((e) => e.id === eventId);
  if (!row || row.status !== 'possible' || !row.possiblePrevious) {
    return c.json({ error: 'Este evento no tiene un posible registro previo pendiente.' }, 409);
  }
  const entryId = row.possiblePrevious.entryId;
  if (body.entryId !== undefined && body.entryId !== entryId) {
    return c.json({ error: 'La entrada candidata cambió. Actualiza la página.' }, 409);
  }
  const now = new Date().toISOString();
  if (body.decision === 'register') {
    await c.env.DB.prepare(
      "INSERT INTO calendar_legacy_decisions (user_id, calendar_event_id, entry_id, decision, decided_at) VALUES (?, ?, ?, 'register', ?) " +
        "ON CONFLICT(user_id, calendar_event_id) DO UPDATE SET entry_id = excluded.entry_id, decision = 'register', decided_at = excluded.decided_at"
    )
      .bind(userId, eventId, entryId, now)
      .run();
    return c.json({ ok: true, decision: 'register' });
  }
  const linked = await c.env.DB.prepare(
    'UPDATE time_entries SET calendar_event_id = ?1 WHERE id = ?2 AND user_id = ?3 AND calendar_event_id IS NULL ' +
      'AND NOT EXISTS (SELECT 1 FROM time_entries o WHERE o.user_id = ?3 AND o.calendar_event_id = ?1)'
  )
    .bind(eventId, entryId, userId)
    .run();
  if (!linked.meta.changes) {
    return c.json({ error: 'La entrada ya está vinculada a otro evento.' }, 409);
  }
  await c.env.DB.prepare(
    "INSERT INTO calendar_legacy_decisions (user_id, calendar_event_id, entry_id, decision, decided_at) VALUES (?, ?, ?, 'linked', ?) " +
      "ON CONFLICT(user_id, calendar_event_id) DO UPDATE SET entry_id = excluded.entry_id, decision = 'linked', decided_at = excluded.decided_at"
  )
    .bind(userId, eventId, entryId, now)
    .run();
  return c.json({ ok: true, decision: 'link', entryId });
});

calendarRoutes.post('/tasks', requireAuth, async (c) => {
  const userId = c.get('userId');
  const role = c.get('userRole');
  const body = await c.req.json<{
    projectId?: string;
    name?: string;
    status?: string;
    assigneeId?: string;
    estimatedHours?: number;
    calendarTitle?: string;
  }>();
  const name = (body.name || '').trim();
  if (!body.projectId || !name) {
    return c.json({ error: 'Proyecto y nombre de tarea son obligatorios.' }, 400);
  }
  const project = await c.env.DB.prepare(
    'SELECT id FROM projects WHERE id = ? AND active = 1'
  )
    .bind(body.projectId)
    .first();
  if (!project) return c.json({ error: 'Proyecto no encontrado.' }, 404);

  const existing = await c.env.DB.prepare(
    'SELECT id FROM tasks WHERE project_id = ? AND lower(name) = lower(?) AND active = 1'
  )
    .bind(body.projectId, name)
    .first<{ id: string }>();
  const inactive = existing
    ? null
    : await c.env.DB.prepare(
        'SELECT id FROM tasks WHERE project_id = ? AND lower(name) = lower(?) AND active = 0'
      )
        .bind(body.projectId, name)
        .first<{ id: string }>();
  if (inactive) {
    const assignee = role === 'admin' ? body.assigneeId || userId : userId;
    await c.env.DB.prepare(
      'UPDATE tasks SET active = 1, assignee_id = ? WHERE id = ?'
    )
      .bind(assignee, inactive.id)
      .run();
    if (body.calendarTitle) {
    const rememberedId = inactive.id;
    await rememberCalendarMatch(c.env.DB, userId, body.calendarTitle, body.projectId, rememberedId);
  }
  return c.json({ id: inactive.id, existed: false });
  }

  if (existing) {
    // Make an existing unassigned catalog task visible to the user who extracted it.
    await c.env.DB.prepare(
      'UPDATE tasks SET assignee_id = ? WHERE id = ? AND assignee_id IS NULL'
    )
      .bind(role === 'admin' ? body.assigneeId || userId : userId, existing.id)
      .run();
    if (body.calendarTitle) {
    const rememberedId = existing.id;
    await rememberCalendarMatch(c.env.DB, userId, body.calendarTitle, body.projectId, rememberedId);
  }
  return c.json({ id: existing.id, existed: true });
  }

  const assignee = role === 'admin' ? body.assigneeId || userId : userId;
  const id = 'task-' + crypto.randomUUID();
  await c.env.DB.prepare(
    `INSERT INTO tasks (id, project_id, name, status, assignee_id, estimated_hours, unestimated, active, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)`
  )
    .bind(id, body.projectId, name, body.status || 'To do', assignee, ...estimateColumns(body.estimatedHours), userId)
    .run();
  if (body.calendarTitle && body.projectId) {
    await rememberCalendarMatch(c.env.DB, userId, body.calendarTitle, body.projectId, id);
  }
  return c.json({ id, existed: false });
});

calendarRoutes.delete('/tasks/:id', requireAuth, async (c) => {
  const userId = c.get('userId');
  const role = c.get('userRole');
  const id = c.req.param('id');
  const task = await c.env.DB.prepare(
    'SELECT id, assignee_id, active FROM tasks WHERE id = ?'
  )
    .bind(id)
    .first<{ id: string; assignee_id: string | null; active: number }>();
  if (!task || task.active !== 1) {
    return c.json({ error: 'Tarea no encontrada.' }, 404);
  }
  if (role !== 'admin' && task.assignee_id !== userId) {
    return c.json(
      { error: 'Solo puedes eliminar tareas asignadas a ti.' },
      403
    );
  }

  const refs = await c.env.DB.prepare(
    'SELECT (SELECT COUNT(*) FROM time_entries WHERE task_id = ?) AS entries, (SELECT COUNT(*) FROM calendar_rules WHERE task_id = ?) AS rules'
  )
    .bind(id, id)
    .first<{ entries: number; rules: number }>();
  const referenced = (refs?.entries || 0) + (refs?.rules || 0) > 0;
  if (referenced) {
    // Keep time history and rules intact: hide the task instead of breaking foreign keys.
    await c.env.DB.prepare('UPDATE tasks SET active = 0 WHERE id = ?').bind(id).run();
    return c.json({ ok: true, mode: 'archived' });
  }
  await c.env.DB.prepare('DELETE FROM tasks WHERE id = ?').bind(id).run();
  return c.json({ ok: true, mode: 'deleted' });
});
