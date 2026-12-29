import type { GoogleCalendarEvent } from './google';
import { shiftDate } from '../../src/data/periods';

const API = 'https://www.googleapis.com/calendar/v3/calendars/primary/events';

type Item = {
  id?: string;
  status?: string;
  summary?: string;
  eventType?: string;
  start?: { date?: string; dateTime?: string };
  end?: { date?: string; dateTime?: string };
  recurrence?: string[];
  attendees?: Array<{ self?: boolean; responseStatus?: string }>;
};

function normalize(value: string): string {
  return value
    .normalize('NFD')
    .split('')
    .filter((ch) => {
      const c = ch.charCodeAt(0);
      return c < 0x300 || c > 0x36f;
    })
    .join('')
    .toLowerCase();
}

export function isOutOfOffice(item: { summary?: string; eventType?: string }): boolean {
  if (item.eventType === 'outOfOffice') return true;
  const title = normalize(item.summary || '');
  const words = title
    .split('')
    .map((ch) => ((ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9') ? ch : ' '))
    .join('')
    .split(' ')
    .filter(Boolean);
  const text = ' ' + words.join(' ') + ' ';
  return [
    ' out of office ',
    ' out of the office ',
    ' ooo ',
    ' fuera de la oficina ',
    ' fuera de oficina ',
  ].some((p) => text.includes(p));
}

export async function fetchOutOfOfficeDays(
  accessToken: string,
  weekStart: string,
  weekEnd: string
): Promise<Array<{ date: string; label: string }>> {
  const out: Array<{ date: string; label: string }> = [];
  let pageToken = '';
  for (let page = 0; page < 10; page++) {
    const params = new URLSearchParams({
      timeMin: weekStart + 'T00:00:00-05:00',
      timeMax: shiftDate(weekEnd, 1) + 'T00:00:00-05:00',
      singleEvents: 'true',
      orderBy: 'startTime',
      maxResults: '250',
    });
    if (pageToken) params.set('pageToken', pageToken);
    const res = await fetch(API + '?' + params.toString(), {
      headers: { Authorization: 'Bearer ' + accessToken },
    });
    if (!res.ok) throw new Error('Google Calendar error ' + res.status);
    const data = (await res.json()) as { items?: Item[]; nextPageToken?: string };
    for (const item of data.items || []) {
      if (item.status === 'cancelled') continue;
      if (!item.start?.date || item.start.dateTime) continue;
      if (item.attendees?.some((a) => a.self && a.responseStatus === 'declined')) continue;
      if (!isOutOfOffice(item)) continue;
      const end = item.end?.date && item.end.date > item.start.date ? item.end.date : shiftDate(item.start.date, 1);
      let count = 0;
      for (let d = item.start.date; d < end && d <= weekEnd && count < 400; d = shiftDate(d, 1), count++) {
        if (d >= weekStart) out.push({ date: d, label: item.summary || 'Fuera de la oficina' });
      }
    }
    if (!data.nextPageToken) break;
    pageToken = data.nextPageToken;
  }
  return out;
}

export type EventLookup =
  | { kind: 'found'; event: GoogleCalendarEvent }
  | { kind: 'unavailable' }
  | { kind: 'missing' }
  | { kind: 'error' };

/** Resolves a specific event of the user's primary calendar, independent of any date window. */
export async function fetchCalendarEventById(accessToken: string, id: string): Promise<EventLookup> {
  try {
    const res = await fetch(API + '/' + encodeURIComponent(id), {
      headers: { Authorization: 'Bearer ' + accessToken },
    });
    if (res.status === 404 || res.status === 410 || res.status === 400) return { kind: 'missing' };
    if (!res.ok) return { kind: 'error' };
    const item = (await res.json()) as Item;
    if (!item || !item.id || item.id !== id) return { kind: 'missing' };
    if (item.status === 'cancelled') return { kind: 'missing' };
    if (!item.summary || !item.start?.dateTime || !item.end?.dateTime || (item.recurrence && item.recurrence.length > 0)) {
      return { kind: 'unavailable' };
    }
    return {
      kind: 'found',
      event: {
        id: item.id,
        title: item.summary,
        startIso: item.start.dateTime,
        endIso: item.end.dateTime,
        allDay: false,
      },
    };
  } catch {
    return { kind: 'error' };
  }
}
