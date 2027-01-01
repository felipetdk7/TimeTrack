import { Hono } from 'hono';
import type { Env, AppVars } from '../env';
import { requireAuth } from '../middleware/auth';
import { getValidAccessToken } from '../lib/google';

export const sheetsRoutes = new Hono<{ Bindings: Env; Variables: AppVars }>();

sheetsRoutes.post('/sheets/preview', requireAuth, async (c) => {
  const body = await c.req.json<{ spreadsheetId: string; sheetTitle?: string }>();
  const token = await getValidAccessToken(c.env, c.env.DB, c.get('userId'));
  if (!token) {
    return c.json({ error: 'Inicia sesión con Google para leer Sheets.' }, 400);
  }

  const metaRes = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${body.spreadsheetId}`,
    { headers: { Authorization: `Bearer ${token}` } }
  );
  if (!metaRes.ok) {
    return c.json({ error: 'No se pudo leer la metadata del spreadsheet.' }, 400);
  }
  const meta = (await metaRes.json()) as {
    properties?: { title?: string };
    sheets?: Array<{ properties?: { title?: string } }>;
  };
  const sheetTitles =
    meta.sheets?.map((s) => s.properties?.title).filter(Boolean) as string[] ||
    [];
  const tab = body.sheetTitle || sheetTitles[0];
  if (!tab) {
    return c.json({ error: 'Hoja sin pestañas.' }, 400);
  }

  const range = encodeURIComponent(`${tab}!A1:Z500`);
  const valuesRes = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${body.spreadsheetId}/values/${range}`,
    { headers: { Authorization: `Bearer ${token}` } }
  );
  if (!valuesRes.ok) {
    return c.json({ error: 'No se pudo leer filas.' }, 400);
  }
  const valuesJson = (await valuesRes.json()) as { values?: string[][] };
  return c.json({
    title: meta.properties?.title || '',
    sheetTitles,
    sheetTitle: tab,
    rows: valuesJson.values || [],
  });
});

sheetsRoutes.post('/calendar/events', requireAuth, async (c) => {
  const body = await c.req.json<{
    summary: string;
    description?: string;
    date: string;
    startTime: string;
    endTime: string;
    attendeeEmail?: string;
  }>();
  const token = await getValidAccessToken(c.env, c.env.DB, c.get('userId'));
  if (!token) {
    return c.json({ error: 'Reconecta Google Calendar.' }, 400);
  }
  const event = {
    summary: body.summary,
    description: body.description || '',
    start: {
      dateTime: `${body.date}T${body.startTime}:00`,
      timeZone: 'America/Bogota',
    },
    end: {
      dateTime: `${body.date}T${body.endTime}:00`,
      timeZone: 'America/Bogota',
    },
    attendees: body.attendeeEmail
      ? [{ email: body.attendeeEmail }]
      : undefined,
  };
  const res = await fetch(
    'https://www.googleapis.com/calendar/v3/calendars/primary/events',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(event),
    }
  );
  if (!res.ok) {
    return c.json({ error: 'No se pudo crear el evento.' }, 400);
  }
  return c.json({ ok: true });
});