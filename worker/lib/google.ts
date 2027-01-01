import type { D1Database } from '@cloudflare/workers-types';
import type { Env } from '../env';
import { decryptSecret, encryptSecret } from './crypto';

const GOOGLE_AUTH = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN = 'https://oauth2.googleapis.com/token';
const CALENDAR_API = 'https://www.googleapis.com/calendar/v3';

export const GOOGLE_SCOPES = [
  'openid',
  'email',
  'profile',
  'https://www.googleapis.com/auth/calendar.readonly',
  'https://www.googleapis.com/auth/spreadsheets',
].join(' ');

export function googleAuthUrl(env: Env, state: string): string {
  const params = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID || '',
    redirect_uri: env.GOOGLE_REDIRECT_URI || '',
    response_type: 'code',
    scope: GOOGLE_SCOPES,
    state,
    access_type: 'offline',
    prompt: 'consent',
  });
  return `${GOOGLE_AUTH}?${params.toString()}`;
}

export async function exchangeCodeForTokens(
  env: Env,
  code: string
): Promise<{
  access_token: string;
  refresh_token?: string;
  expires_in: number;
  id_token?: string;
}> {
  const body = new URLSearchParams({
    code,
    client_id: env.GOOGLE_CLIENT_ID || '',
    client_secret: env.GOOGLE_CLIENT_SECRET || '',
    redirect_uri: env.GOOGLE_REDIRECT_URI || '',
    grant_type: 'authorization_code',
  });
  const res = await fetch(GOOGLE_TOKEN, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Google token exchange failed: ${text}`);
  }
  return res.json();
}

export async function refreshAccessToken(
  env: Env,
  refreshToken: string
): Promise<{ access_token: string; expires_in: number }> {
  const body = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID || '',
    client_secret: env.GOOGLE_CLIENT_SECRET || '',
    refresh_token: refreshToken,
    grant_type: 'refresh_token',
  });
  const res = await fetch(GOOGLE_TOKEN, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  if (!res.ok) {
    throw new Error('Google refresh token failed');
  }
  return res.json();
}

export async function getValidAccessToken(
  env: Env,
  db: D1Database,
  userId: string
): Promise<string | null> {
  const row = await db
    .prepare(
      `SELECT google_access_token_enc, google_refresh_token_enc, token_expires_at
       FROM users WHERE id = ?`
    )
    .bind(userId)
    .first<{
      google_access_token_enc: string | null;
      google_refresh_token_enc: string | null;
      token_expires_at: number | null;
    }>();
  if (!row?.google_refresh_token_enc && !row?.google_access_token_enc) {
    return null;
  }

  const now = Date.now();
  if (
    row.google_access_token_enc &&
    row.token_expires_at &&
    row.token_expires_at > now + 60_000
  ) {
    return decryptSecret(row.google_access_token_enc, env.SESSION_SECRET);
  }

  if (!row.google_refresh_token_enc) return null;
  const refresh = await decryptSecret(
    row.google_refresh_token_enc,
    env.SESSION_SECRET
  );
  const tokens = await refreshAccessToken(env, refresh);
  const encAccess = await encryptSecret(
    tokens.access_token,
    env.SESSION_SECRET
  );
  const expiresAt = Date.now() + tokens.expires_in * 1000;
  await db
    .prepare(
      `UPDATE users SET google_access_token_enc = ?, token_expires_at = ?, updated_at = datetime('now') WHERE id = ?`
    )
    .bind(encAccess, expiresAt, userId)
    .run();
  return tokens.access_token;
}

export type GoogleCalendarEvent = {
  id: string;
  title: string;
  startIso: string;
  endIso: string;
  allDay: boolean;
};

export async function fetchCalendarEvents(
  accessToken: string,
  timeMin: string,
  timeMax: string,
  allPages = false
): Promise<GoogleCalendarEvent[]> {
  const params = new URLSearchParams({
    timeMin,
    timeMax,
    singleEvents: 'true',
    orderBy: 'startTime',
    maxResults: '250',
  });
  type Page = {
    nextPageToken?: string;
    items?: Array<{
      id?: string;
      summary?: string;
      start?: { dateTime?: string; date?: string };
      end?: { dateTime?: string; date?: string };
    }>;
  };
  const data: Page = { items: [] };
  for (let page = 0; ; page++) {
    if (page >= 20) throw new Error('Calendar API error: too many pages');
    const res = await fetch(
      CALENDAR_API + '/calendars/primary/events?' + params.toString(),
      { headers: { Authorization: 'Bearer ' + accessToken } }
    );
    if (!res.ok) {
      throw Object.assign(new Error('Calendar API error: ' + res.status), {
        status: res.status,
      });
    }
    const current = (await res.json()) as Page;
    data.items!.push(...(current.items || []));
    if (!allPages || !current.nextPageToken) break;
    params.set('pageToken', current.nextPageToken);
  }
  const items = data.items || [];
  const out: GoogleCalendarEvent[] = [];
  for (const item of items) {
    if (!item.id || !item.summary) continue;
    const allDay = Boolean(item.start?.date && !item.start?.dateTime);
    if (allDay) continue;
    const startIso = item.start?.dateTime || item.start?.date;
    const endIso = item.end?.dateTime || item.end?.date;
    if (!startIso || !endIso) continue;
    out.push({
      id: item.id,
      title: item.summary,
      startIso,
      endIso,
      allDay,
    });
  }
  return out;
}

export async function createSpreadsheetWithRows(
  accessToken: string,
  title: string,
  rows: string[][]
): Promise<string> {
  const createRes = await fetch('https://sheets.googleapis.com/v4/spreadsheets', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      properties: { title },
      sheets: [{ properties: { title: 'Reporte' } }],
    }),
  });
  if (!createRes.ok) throw new Error('Failed to create spreadsheet');
  const created = (await createRes.json()) as {
    spreadsheetId: string;
    sheets: Array<{ properties: { title: string } }>;
  };
  const sheetTitle = created.sheets[0]?.properties?.title || 'Reporte';
  const range = encodeURIComponent(`${sheetTitle}!A1`);
  const putRes = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${created.spreadsheetId}/values/${range}?valueInputOption=RAW`,
    {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ values: rows }),
    }
  );
  if (!putRes.ok) throw new Error('Failed to write spreadsheet values');
  return `https://docs.google.com/spreadsheets/d/${created.spreadsheetId}`;
}