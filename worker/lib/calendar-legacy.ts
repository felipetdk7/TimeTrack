import type { D1Database, D1PreparedStatement } from '@cloudflare/workers-types';
import { bogotaDateFromIso, bogotaTimeFromIso, toMinutes } from './bogota';
import { calendarHistoryKey } from './calendar-parser';

export type LegacyEvent = {
  id: string;
  title: string;
  date: string;
  startTime: string;
  endTime: string;
};

export type LegacyEntry = {
  id: string;
  user_id: string;
  project_id: string;
  task_id: string;
  description: string;
  started_at: string;
  ended_at: string | null;
  duration_seconds: number | null;
  calendar_event_id: string | null;
  project_name: string;
  task_name: string | null;
};

export type LegacyKind = 'same_time' | 'overlap' | 'same_start' | 'same_title';

export type LegacyMatch = { entry: LegacyEntry; kind: LegacyKind; score: number };

export type LegacySuggestion = { projectId?: string | null; taskId?: string | null };

/**
 * A previous entry counts as the event only when the project or task matches the
 * suggestion, the overlap covers at least 80% of both durations, or the
 * normalized titles are equivalent. All of these require a positive time overlap
 * (or exact same_time). Other candidates are only "possible".
 */
export function legacyStrength(
  evt: LegacyEvent,
  entry: LegacyEntry,
  suggestion?: LegacySuggestion | null
): 'strong' | 'weak' {
  if (!entry.started_at || !Number.isFinite(new Date(entry.started_at).getTime())) return 'weak';
  if (bogotaDateFromIso(entry.started_at) !== evt.date) return 'weak';
  const es = /^[0-9][0-9]:[0-9][0-9]/.test(evt.startTime) ? toMinutes(evt.startTime) : NaN;
  const ee = /^[0-9][0-9]:[0-9][0-9]/.test(evt.endTime) ? toMinutes(evt.endTime) : NaN;
  const s = clock(entry.started_at);
  let e = clock(entry.ended_at);
  if (s !== null && (e === null || e <= s) && entry.duration_seconds) {
    e = s + Math.round(entry.duration_seconds / 60);
  }
  if (s === null || e === null || !Number.isFinite(es) || !Number.isFinite(ee)) return 'weak';
  const overlap = Math.max(0, Math.min(e, ee) - Math.max(s, es));
  const sameTime = s === es && e === ee;
  if (sameTime) return 'strong';
  if (overlap <= 0) return 'weak';
  const title = calendarHistoryKey(evt.title || '');
  const desc = calendarHistoryKey(entry.description || '');
  if (title && desc && title === desc) return 'strong';
  if (suggestion) {
    if (suggestion.projectId && suggestion.projectId === entry.project_id) return 'strong';
    if (suggestion.taskId && suggestion.taskId === entry.task_id) return 'strong';
  }
  const eventLen = ee - es;
  const entryLen = e - s;
  if (eventLen > 0 && entryLen > 0 && overlap / eventLen >= 0.8 && overlap / entryLen >= 0.8) return 'strong';
  return 'weak';
}

export async function loadLegacyEntries(db: D1Database, userId: string): Promise<LegacyEntry[]> {
  const rows = await db
    .prepare(
      `SELECT e.id, e.user_id, e.project_id, e.task_id, e.description, e.started_at, e.ended_at,
              e.duration_seconds, e.calendar_event_id, p.name AS project_name, t.name AS task_name
       FROM time_entries e
       JOIN projects p ON p.id = e.project_id
       LEFT JOIN tasks t ON t.id = e.task_id
       WHERE e.user_id = ? AND e.is_running = 0`
    )
    .bind(userId)
    .all<LegacyEntry>();
  return rows.results || [];
}

function clock(iso: string | null): number | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return null;
  return toMinutes(bogotaTimeFromIso(iso));
}

export function compareLegacy(evt: LegacyEvent, entry: LegacyEntry): LegacyMatch | null {
  if (!entry.started_at || !Number.isFinite(new Date(entry.started_at).getTime())) return null;
  if (bogotaDateFromIso(entry.started_at) !== evt.date) return null;
  const title = calendarHistoryKey(evt.title || '');
  const desc = calendarHistoryKey(entry.description || '');
  const sameTitle = Boolean(title && desc && title === desc);

  const es = /^[0-9][0-9]:[0-9][0-9]/.test(evt.startTime) ? toMinutes(evt.startTime) : NaN;
  const ee = /^[0-9][0-9]:[0-9][0-9]/.test(evt.endTime) ? toMinutes(evt.endTime) : NaN;
  const s = clock(entry.started_at);
  let e = clock(entry.ended_at);
  if (s !== null && (e === null || e <= s) && entry.duration_seconds) {
    e = s + Math.round(entry.duration_seconds / 60);
  }

  if (s !== null && e !== null && Number.isFinite(es) && Number.isFinite(ee)) {
    const bonus = sameTitle ? 5 : 0;
    if (s === es && e === ee) return { entry, kind: 'same_time', score: 90 + bonus };
    const overlap = Math.max(0, Math.min(e, ee) - Math.max(s, es));
    const longest = Math.max(e - s, ee - es);
    if (overlap > 0 && longest > 0 && overlap / longest >= 0.8) {
      return { entry, kind: 'overlap', score: 80 + bonus };
    }
    if (overlap > 0 && Math.abs(s - es) <= 5) {
      return { entry, kind: 'same_start', score: 70 + bonus };
    }
  }
  if (sameTitle) return { entry, kind: 'same_title', score: 40 };
  return null;
}

/**
 * Pairs each event with at most one unlinked entry of the same user.
 * Entries already linked to another calendar event are not reused.
 * Stronger time matches are assigned before title-only matches.
 */
export function matchLegacyEntries(
  events: LegacyEvent[],
  entries: LegacyEntry[],
  suggestions?: Map<string, LegacySuggestion>
): Map<string, LegacyMatch> {
  return assignLegacy(events, entries, suggestions).strong;
}

export type PossibleLegacy = { entry: LegacyEntry; kind: LegacyKind };

/** Weak candidates for events without a strong previous record, best candidate first. */
export function findPossibleLegacy(
  events: LegacyEvent[],
  entries: LegacyEntry[],
  suggestions?: Map<string, LegacySuggestion>
): Map<string, PossibleLegacy> {
  return assignLegacy(events, entries, suggestions).possible;
}

function assignLegacy(
  events: LegacyEvent[],
  entries: LegacyEntry[],
  suggestions?: Map<string, LegacySuggestion>
): { strong: Map<string, LegacyMatch>; possible: Map<string, PossibleLegacy> } {
  const linked = new Set(entries.map((e) => e.calendar_event_id).filter((v): v is string => Boolean(v)));
  const unlinked = entries.filter((e) => e.calendar_event_id === null);
  const byDate = new Map<string, LegacyEntry[]>();
  for (const e of unlinked) {
    if (!e.started_at || !Number.isFinite(new Date(e.started_at).getTime())) continue;
    const d = bogotaDateFromIso(e.started_at);
    byDate.set(d, [...(byDate.get(d) || []), e]);
  }
  const pairs: Array<{ eventId: string; order: string; match: LegacyMatch }> = [];
  const seen = new Set<string>();
  for (const evt of events) {
    if (linked.has(evt.id) || seen.has(evt.id)) continue;
    seen.add(evt.id);
    for (const entry of byDate.get(evt.date) || []) {
      const match = compareLegacy(evt, entry);
      if (match) pairs.push({ eventId: evt.id, order: evt.date + evt.startTime + evt.id, match });
    }
  }
  pairs.sort((a, b) => b.match.score - a.match.score || a.order.localeCompare(b.order));
  const byId = new Map(events.map((e) => [e.id, e]));
  const isStrong = (p: { eventId: string; match: LegacyMatch }) => {
    const evt = byId.get(p.eventId);
    return Boolean(evt) && legacyStrength(evt!, p.match.entry, suggestions?.get(p.eventId)) === 'strong';
  };
  const result = new Map<string, LegacyMatch>();
  const used = new Set<string>();
  for (const p of pairs) {
    if (!isStrong(p)) continue;
    if (result.has(p.eventId) || used.has(p.match.entry.id)) continue;
    result.set(p.eventId, p.match);
    used.add(p.match.entry.id);
  }
  const possible = new Map<string, PossibleLegacy>();
  for (const p of pairs) {
    if (isStrong(p) || result.has(p.eventId) || possible.has(p.eventId) || used.has(p.match.entry.id)) continue;
    possible.set(p.eventId, { entry: p.match.entry, kind: p.match.kind });
  }
  return { strong: result, possible };
}

export function legacyEvent(evt: { id: string; title: string; startIso: string; endIso: string }): LegacyEvent {
  return {
    id: evt.id,
    title: evt.title,
    date: bogotaDateFromIso(evt.startIso),
    startTime: bogotaTimeFromIso(evt.startIso),
    endTime: bogotaTimeFromIso(evt.endIso),
  };
}

function confident(evt: LegacyEvent, entry: LegacyEntry): LegacyMatch | null {
  const m = compareLegacy(evt, entry);
  if (!m || m.kind === 'same_title') return null;
  if (m.kind === 'same_time') return m;
  // Shifted times are confident only when the titles also agree.
  const t = calendarHistoryKey(evt.title || '');
  return t && t === calendarHistoryKey(entry.description || '') ? m : null;
}

export type BackfillLink = {
  entryId: string;
  userId: string;
  calendarEventId: string;
  date: string;
  startTime: string;
  endTime: string;
  description: string;
  eventTitle: string;
  kind: LegacyKind;
};

/** Plans a backfill: only mutually unique, confident matches over NULL calendar_event_id. */
export function planBackfill(events: LegacyEvent[], entries: LegacyEntry[]) {
  const linked = new Set(entries.map((e) => e.calendar_event_id).filter((v): v is string => Boolean(v)));
  const uniqueEvents = [...new Map(events.map((e) => [e.id, e])).values()].filter((e) => !linked.has(e.id));
  const unlinked = entries.filter((e) => e.calendar_event_id === null);

  const eventCandidates = new Map<string, Array<{ entry: LegacyEntry; match: LegacyMatch }>>();
  const entryCandidates = new Map<string, Set<string>>();
  for (const evt of uniqueEvents) {
    for (const entry of unlinked) {
      const m = confident(evt, entry);
      if (!m) continue;
      eventCandidates.set(evt.id, [...(eventCandidates.get(evt.id) || []), { entry, match: m }]);
      const set = entryCandidates.get(entry.id) || new Set<string>();
      set.add(evt.id);
      entryCandidates.set(entry.id, set);
    }
  }

  const links: BackfillLink[] = [];
  for (const evt of uniqueEvents) {
    let candidates = eventCandidates.get(evt.id) || [];
    // Prefer an exact time + title match only if it is itself unique.
    const exact = candidates.filter((c) => c.match.score === 95);
    if (exact.length === 1) {
      const only = exact[0];
      const competing = uniqueEvents.filter((other) => {
        const m = confident(other, only.entry);
        return m && m.score === 95;
      });
      if (competing.length === 1) candidates = [only];
    }
    if (candidates.length !== 1) continue;
    const { entry, match } = candidates[0];
    const entriesForOthers = entryCandidates.get(entry.id) || new Set<string>();
    if (entriesForOthers.size !== 1) {
      const exactOwners = [...entriesForOthers].filter((id) => {
        const other = uniqueEvents.find((e) => e.id === id)!;
        return confident(other, entry)?.score === 95;
      });
      if (!(match.score === 95 && exactOwners.length === 1 && exactOwners[0] === evt.id)) continue;
    }
    if (links.some((l) => l.entryId === entry.id || l.calendarEventId === evt.id)) continue;
    links.push({
      entryId: entry.id,
      userId: entry.user_id,
      calendarEventId: evt.id,
      date: evt.date,
      startTime: evt.startTime,
      endTime: evt.endTime,
      description: entry.description,
      eventTitle: evt.title,
      kind: match.kind,
    });
  }
  links.sort((a, b) => (a.date + a.startTime).localeCompare(b.date + b.startTime));
  const linkedEntryIds = new Set(links.map((l) => l.entryId));
  const skipped = unlinked
    .filter((e) => !linkedEntryIds.has(e.id))
    .map((e) => ({
      entryId: e.id,
      date: bogotaDateFromIso(e.started_at),
      description: e.description,
      reason: (entryCandidates.get(e.id)?.size || 0) > 0 ? ('ambiguous' as const) : ('no_confident_match' as const),
    }));
  return { links, skipped };
}

export const BACKFILL_SQL =
  `UPDATE time_entries SET calendar_event_id = ?1
   WHERE id = ?2 AND user_id = ?3 AND calendar_event_id IS NULL
     AND NOT EXISTS (
       SELECT 1 FROM time_entries other
       WHERE other.user_id = ?3 AND other.calendar_event_id = ?1
     )`;

export function backfillStatements(db: D1Database, links: BackfillLink[]): D1PreparedStatement[] {
  return links.map((l) => db.prepare(BACKFILL_SQL).bind(l.calendarEventId, l.entryId, l.userId));
}
