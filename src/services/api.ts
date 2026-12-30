export type CalendarUserRule = {
  id: string;
  type: 'exact_title' | 'prefix' | 'contains';
  pattern: string;
  projectId: string;
  projectName: string;
  taskId: string | null;
  taskName: string | null;
  hitCount: number;
  updatedAt: string;
  learned: boolean;
};

export type AdminPrefixRule = {
  id: string;
  prefix: string;
  projectId: string;
  projectName: string;
  taskId: string | null;
  taskName: string | null;
  updatedAt: string;
};

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public needsGoogleAuth = false
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

async function parseJson<T>(res: Response): Promise<T> {
  const text = await res.text();
  if (!text) return {} as T;
  return JSON.parse(text) as T;
}

export async function apiFetch<T>(
  path: string,
  init?: RequestInit
): Promise<T> {
  const res = await fetch(path, {
    ...init,
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers || {}),
    },
  });
  if (!res.ok) {
    const body = await parseJson<{ error?: string }>(res).catch(
      () => ({}) as { error?: string }
    );
    throw new ApiError(
        body.error || res.statusText,
        res.status,
        Boolean((body as { needsGoogleAuth?: boolean }).needsGoogleAuth)
      );
  }
  return parseJson<T>(res);
}

export const api = {
  health: () => apiFetch<{ ok: boolean; db: string }>('/api/health'),
  me: () => apiFetch<{ user: import('../data/store').User | null }>('/api/auth/me'),
  logout: () =>
    apiFetch<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),
  devLogin: (email: string) =>
    apiFetch<{ user: import('../data/store').User | null }>(
      '/api/auth/dev-login',
      { method: 'POST', body: JSON.stringify({ email }) }
    ),
  bootstrap: () =>
    apiFetch<{
      user: import('../data/store').User | null;
      users: import('../data/store').User[];
      projects: import('../data/store').Project[];
      tasks: import('../data/store').Task[];
      taskOrder?: Record<string, number>;
      entries: import('../data/store').TimeEntry[];
      settings: import('../data/store').SystemSettings;
      timer: import('../data/store').TimerState;
      lastCalendarSync?: string | null;
    }>('/api/bootstrap'),
  importCatalog: (rows: Array<{ Client: string; Project: string; Task: string; estimatedHours?: number | null }>) =>
    apiFetch<{ ok: boolean; tasksAdded: number; projectsUpserted: number }>(
      '/api/admin/import-catalog',
      { method: 'POST', body: JSON.stringify({ rows }) }
    ),
  importCatalogCsv: (csv: string) =>
    fetch('/api/admin/import-catalog', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'text/csv' },
      body: csv,
    }).then(async (res) => {
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new ApiError(
          (body as { error?: string }).error || res.statusText,
          res.status
        );
      }
      return res.json();
    }),
  patchSettings: (settings: Partial<import('../data/store').SystemSettings>) =>
    apiFetch('/api/admin/settings', {
      method: 'PATCH',
      body: JSON.stringify({
        lockDays: settings.lockDays,
        companyDomain: settings.companyDomain,
      }),
    }),
  getTimer: () =>
    apiFetch<{ timer: import('../data/store').TimerState }>('/api/timer'),
  startTimer: (taskId: string, projectId: string) =>
    apiFetch<{
      timer: import('../data/store').TimerState;
      stoppedEntry?: import('../data/store').TimeEntry;
    }>(
      '/api/timer/start',
      { method: 'POST', body: JSON.stringify({ taskId, projectId }) }
    ),
  stopTimer: (note?: string, save = true) =>
    apiFetch<{
      timer: import('../data/store').TimerState;
      entry?: import('../data/store').TimeEntry;
      error?: string;
      suggested?: Record<string, string>;
    }>('/api/timer/stop', {
      method: 'POST',
      body: JSON.stringify({ note, save }),
    }),
  createEntry: (
    data: Omit<import('../data/store').TimeEntry, 'id' | 'durationMinutes'>
  ) =>
    apiFetch<{ entry: import('../data/store').TimeEntry }>('/api/entries', {
      method: 'POST',
      body: JSON.stringify({
        userId: data.userId,
        projectId: data.projectId,
        taskId: data.taskId,
        date: data.date,
        startTime: data.startTime,
        endTime: data.endTime,
        note: data.note,
        source: data.source,
        calendarEventId: data.calendarEventId,
      }),
    }),
  updateEntry: (id: string, data: Partial<import('../data/store').TimeEntry>) =>
    apiFetch<{ entry: import('../data/store').TimeEntry }>(
      `/api/entries/${id}`,
      {
        method: 'PATCH',
        body: JSON.stringify({
          date: data.date,
          startTime: data.startTime,
          endTime: data.endTime,
          note: data.note,
          projectId: data.projectId,
          taskId: data.taskId,
        }),
      }
    ),
  deleteEntry: (id: string) =>
    apiFetch(`/api/entries/${id}`, { method: 'DELETE' }),
  addProject: (data: { name: string; client: string; color: string }) =>
    apiFetch('/api/admin/projects', { method: 'POST', body: JSON.stringify(data) }),
  updateProject: (id: string, data: Partial<import('../data/store').Project>) =>
    apiFetch(`/api/admin/projects/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    }),
  deleteProject: (id: string) =>
    apiFetch(`/api/admin/projects/${id}`, { method: 'DELETE' }),
  addTask: (data: {
    projectId: string;
    name: string;
    status?: string;
    assigneeId?: string;
    estimatedHours?: number | null;
    calendarTitle?: string;
  }) => apiFetch<{ id: string; existed?: boolean }>('/api/tasks', { method: 'POST', body: JSON.stringify(data) }),
  updateTask: (id: string, data: Partial<import('../data/store').Task>) =>
    apiFetch<{ ok: boolean; task: { id: string; status: import('../data/store').Task['status'] } }>(`/api/tasks/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({
        name: data.name,
        status: data.status,
        assigneeId: data.assignedTo,
        estimatedHours: data.estimatedHours,
      }),
    }),
  reorderTasks: (status: import('../data/store').Task['status'], orderedTaskIds: string[]) =>
    apiFetch<{ ok: boolean; status: string; orderedTaskIds: string[] }>('/api/tasks/order', {
      method: 'PUT',
      body: JSON.stringify({ status, orderedTaskIds }),
    }),
  deleteTask: (id: string) =>
    apiFetch(`/api/tasks/${id}`, { method: 'DELETE' }),
  addUser: (data: {
    name: string;
    email: string;
    role: 'Admin' | 'Employee';
  }) => apiFetch('/api/admin/users', { method: 'POST', body: JSON.stringify(data) }),
  updateUserRole: (id: string, role: 'Admin' | 'Employee') =>
    apiFetch(`/api/admin/users/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ role }),
    }),
  removeUser: (id: string) =>
    apiFetch(`/api/admin/users/${id}`, { method: 'DELETE' }),
  listTokens: () =>
    apiFetch<{
      tokens: Array<{
        id: string;
        name: string;
        tokenPrefix: string;
        createdAt: string;
        lastUsedAt: string | null;
      }>;
    }>('/api/tokens'),
  createToken: (name: string) =>
    apiFetch<{
      id: string;
      name: string;
      token: string;
      tokenPrefix: string;
      createdAt: string;
    }>('/api/tokens', { method: 'POST', body: JSON.stringify({ name }) }),
  revokeToken: (id: string) =>
    apiFetch<{ ok: boolean }>('/api/tokens/' + id, { method: 'DELETE' }),
  calendarSuggestions: () =>
    apiFetch<{
      events: import('../data/store').CalendarEvent[];
      syncedAt: string;
      registeredCount?: number;
      discardedIds?: string[];
    } & { needsGoogleAuth?: boolean }>('/api/calendar/suggestions'),
  calendarState: () =>
    apiFetch<{
      events: import('../data/store').CalendarEvent[];
      syncedAt: string | null;
      registeredCount: number;
      discardedIds: string[];
    }>('/api/calendar/state'),
  discardCalendarEvents: (eventIds: string[]) =>
    apiFetch<{ ok: boolean; discardedIds: string[] }>('/api/calendar/discarded', {
      method: 'POST',
      body: JSON.stringify({ eventIds }),
    }),
  restoreCalendarEvents: (eventId?: string) =>
    apiFetch<{ ok: boolean; discardedIds: string[] }>('/api/calendar/discarded', {
      method: 'DELETE',
      body: JSON.stringify(eventId === undefined ? { all: true } : { eventId }),
    }),
  confirmCalendar: (payload: {
    eventId: string;
    projectId: string;
    taskId?: string;
    date: string;
    startTime: string;
    endTime: string;
    title?: string;
    note?: string;
  }) =>
    apiFetch<{ entry: import('../data/store').TimeEntry }>(
      '/api/calendar/confirm',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),
  reportsSummary: (params: { start: string; end: string; userId?: string }) => {
    const q = new URLSearchParams({
      start: params.start,
      end: params.end,
      ...(params.userId ? { userId: params.userId } : {}),
    });
    return apiFetch<{ entries: import('../data/store').TimeEntry[] }>(
      `/api/reports/summary?${q}`
    );
  },
  exportCsvUrl: (params: { start: string; end: string; userId?: string }) => {
    const q = new URLSearchParams({
      start: params.start,
      end: params.end,
      ...(params.userId ? { userId: params.userId } : {}),
    });
    return `/api/reports/export.csv?${q.toString()}`;
  },
  sheetsPreview: (spreadsheetId: string, sheetTitle?: string) =>
    apiFetch<{
      title: string;
      sheetTitles: string[];
      sheetTitle: string;
      rows: string[][];
    }>('/api/sheets/preview', {
      method: 'POST',
      body: JSON.stringify({ spreadsheetId, sheetTitle }),
    }),
  confirmCalendarBatch: (
    events: import('../data/store').CalendarBatchEvent[],
    options: { dryRun?: boolean; label?: string } = {}
  ) =>
    apiFetch<import('../data/store').CalendarConfirmBatchResult>('/api/calendar/confirm-batch', {
      method: 'POST',
      body: JSON.stringify({ events, dryRun: options.dryRun === true, label: options.label || '' }),
    }),
  undoCalendarBatch: (batchId: string) =>
    apiFetch<{ ok: boolean; removed: number; locked: number; alreadyUndone?: boolean; status?: string }>(
      '/api/calendar/confirm-batch/' + encodeURIComponent(batchId) + '/undo',
      { method: 'POST', body: JSON.stringify({}) }
    ),
  decideLegacyMatch: (eventId: string, decision: 'link' | 'register', entryId?: string) =>
    apiFetch<{ ok: boolean }>('/api/calendar/legacy-decision', {
      method: 'POST',
      body: JSON.stringify({ eventId, decision, ...(entryId ? { entryId } : {}) }),
    }),
  myCalendarRules: () => apiFetch<{ rules: CalendarUserRule[] }>('/api/calendar/my-rules'),
  saveMyCalendarRule: (rule: { type: string; pattern: string; projectId: string; taskId?: string | null }) =>
    apiFetch<{ rules: CalendarUserRule[] }>('/api/calendar/my-rules', {
      method: 'POST',
      body: JSON.stringify(rule),
    }),
  updateMyCalendarRule: (
    id: string,
    rule: { type?: string; pattern?: string; projectId?: string; taskId?: string | null }
  ) =>
    apiFetch<{ rules: CalendarUserRule[] }>('/api/calendar/my-rules/' + encodeURIComponent(id), {
      method: 'PUT',
      body: JSON.stringify(rule),
    }),
  deleteMyCalendarRule: (id: string) =>
    apiFetch<{ rules: CalendarUserRule[] }>('/api/calendar/my-rules/' + encodeURIComponent(id), {
      method: 'DELETE',
    }),
  adminPrefixRules: () => apiFetch<{ rules: AdminPrefixRule[] }>('/api/admin/calendar-prefix-rules'),
  addAdminPrefixRule: (rule: { prefix: string; projectId: string; taskId?: string | null }) =>
    apiFetch<{ rule: AdminPrefixRule }>('/api/admin/calendar-prefix-rules', {
      method: 'POST',
      body: JSON.stringify(rule),
    }),
  updateAdminPrefixRule: (id: string, rule: { prefix: string; projectId: string; taskId?: string | null }) =>
    apiFetch<{ rule: AdminPrefixRule }>('/api/admin/calendar-prefix-rules/' + encodeURIComponent(id), {
      method: 'PUT',
      body: JSON.stringify(rule),
    }),
  deleteAdminPrefixRule: (id: string) =>
    apiFetch<{ ok: boolean }>('/api/admin/calendar-prefix-rules/' + encodeURIComponent(id), {
      method: 'DELETE',
    }),
  createCalendarEvent: (payload: {
    summary: string;
    description?: string;
    date: string;
    startTime: string;
    endTime: string;
    attendeeEmail?: string;
  }) =>
    apiFetch('/api/calendar/events', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  exportSheets: (payload: {
    title?: string;
    start?: string;
    end?: string;
    userId?: string;
  }) =>
    apiFetch<{ url: string }>('/api/reports/export-sheets', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
};