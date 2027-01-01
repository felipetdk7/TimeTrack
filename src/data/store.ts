import { useState, useCallback, useRef, useEffect } from 'react';
import { api, ApiError } from '../services/api';
import { usePeriods } from './usePeriods';

export interface User {
  id: string;
  name: string;
  email: string;
  role: 'Admin' | 'Employee';
  avatar?: string;
}

export interface Project {
  id: string;
  name: string;
  client: string;
  color: string;
  active: boolean;
}

export interface Task {
  id: string;
  projectId: string;
  name: string;
  description: string;
  estimatedHours: number | null;
  assignedTo: string;
  status: 'To do' | 'In progress' | 'Done';
  dueDate?: string;
  canChangeStatus?: boolean;
}

export interface TimeEntry {
  id: string;
  userId: string;
  projectId: string;
  taskId: string;
  date: string;
  startTime: string;
  endTime: string;
  durationMinutes: number;
  note: string;
  source: 'manual' | 'timer' | 'calendar';
  calendarEventId?: string;
}

export interface CalendarEvent {
  id: string;
  title: string;
  startTime: string;
  endTime: string;
  date: string;
  matchedProjectId?: string;
  matchedTaskId?: string;
  matchSource?: 'history' | 'exact' | 'suggested' | 'admin_rule' | 'user_rule';
  confidence?: 'high' | 'medium' | 'low' | null;
  status: 'pending' | 'confirmed' | 'discarded' | 'locked' | 'unmatched' | 'possible';
  durationMinutes?: number;
  registered?: {
    entryId: string;
    hours: number;
    projectId: string;
    project: string;
    taskId: string;
    task: string;
    matchedLegacy?: boolean;
  } | null;
  possiblePrevious?: CalendarEntryRef | null;
  overlap?: CalendarOverlapRef | null;
}

export type CalendarEntryRef = {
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

export type CalendarOverlapRef = {
  entryId: string;
  project: string;
  task: string;
  date: string;
  startTime: string;
  endTime: string;
  note: string;
};

export type CalendarConfirmBatchResult = {
  dryRun: boolean;
  summary: string;
  counts: {
    registered: number;
    skipped: number;
    skippedNoProject: number;
    skippedLocked: number;
    skippedAlreadyRegistered: number;
    skippedDiscarded: number;
    skippedOverlap: number;
    skippedOther: number;
  };
  results: Array<{
    eventId: string;
    title?: string;
    result: 'registered' | 'would_register' | 'already_registered' | 'skipped';
    reason?: string;
    error?: string;
    entryId?: string;
    project?: string;
    task?: string;
    date?: string;
    startTime?: string;
    endTime?: string;
    hours?: number;
    confidence?: 'high' | 'medium' | 'low' | null;
    possiblePrevious?: CalendarEntryRef;
    overlapWith?: CalendarOverlapRef | null;
  }>;
  batchId?: string | null;
  undoWindowHours?: number;
}

export type CalendarBatchEvent = {
  eventId: string;
  projectId?: string;
  taskId?: string;
  allowLowConfidence?: boolean;
};

export interface SystemSettings {
  lockDays: number;
  companyDomain: string;
  weeklyGoalHours?: number;
}

export interface TimerState {
  taskId: string | null;
  startTime: string | null;
}

export const getBogotaDateString = (dateOffset: number = 0): string => {
  const now = new Date();
  const target = new Date(now.getTime() + dateOffset * 24 * 60 * 60 * 1000);
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Bogota',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(target);
};

export const getBogotaTimeString = (dateObj: Date): string => {
  const formatted = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'America/Bogota',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(dateObj);
  return formatted.startsWith('24:') ? '23:59' : formatted;
};

export const getBogotaDateFromObj = (dateObj: Date): string => {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Bogota',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(dateObj);
};

export const getBogotaWeekDates = (): string[] => {
  const todayBogota = getBogotaDateString(0);
  const [y, m, d] = todayBogota.split('-').map(Number);
  const utcDate = new Date(Date.UTC(y, m - 1, d));
  const dayOfWeek = utcDate.getUTCDay();
  const diffToMonday = -((dayOfWeek + 6) % 7);

  const dates: string[] = [];
  for (let i = 0; i < 7; i++) {
    const curr = new Date(utcDate.getTime() + (diffToMonday + i) * 86400000);
    const yyyy = curr.getUTCFullYear();
    const mm = String(curr.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(curr.getUTCDate()).padStart(2, '0');
    dates.push(`${yyyy}-${mm}-${dd}`);
  }
  return dates;
};

export const DEMO_MODE_KEY = 'tt_demo_mode';

const LEGACY_DISCARDED_KEY = 'tt_discarded_calendar_ids';

async function migrateLegacyDiscards(): Promise<void> {
  try {
    const raw = localStorage.getItem(LEGACY_DISCARDED_KEY);
    if (raw === null) return;
    let parsed: unknown = [];
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = [];
    }
    const ids = Array.isArray(parsed)
      ? [...new Set(parsed.filter((id): id is string => typeof id === 'string' && id.trim().length > 0 && id.length <= 1024))]
      : [];
    for (let i = 0; i < ids.length; i += 1000) {
      await api.discardCalendarEvents(ids.slice(i, i + 1000));
    }
    localStorage.removeItem(LEGACY_DISCARDED_KEY);
  } catch {
    // Keep the legacy value for a later retry; the server remains the source of truth.
  }
}

function calendarStatus(
  evt: CalendarEvent,
  logged: Set<string>,
  discarded: Set<string>
): CalendarEvent['status'] {
  if ((evt.status as string) === 'registered' || logged.has(evt.id)) return 'confirmed';
  if (discarded.has(evt.id) || evt.status === 'discarded') return 'discarded';
  if (evt.status === 'locked') return 'locked';
  if (evt.status === 'possible') return 'possible';
  if (evt.status === 'unmatched') return 'unmatched';
  return 'pending';
}

export const useTimeTrackStore = () => {
  const [users, setUsers] = useState<User[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [entries, setEntries] = useState<TimeEntry[]>([]);
  const [calendarEvents, setCalendarEvents] = useState<CalendarEvent[]>([]);
  const [discardedCalIds, setDiscardedCalIds] = useState<string[]>([]);
  const [calendarRegisteredCount, setCalendarRegisteredCount] = useState(0);
  const calendarOwner = useRef<string | null>(null);
  const calendarGeneration = useRef(0);
  const calendarInit = useRef<Promise<void> | null>(null);
  const [settings, setSettings] = useState<SystemSettings>({
    lockDays: 5,
    companyDomain: '',
  });
  const [activeUser, setActiveUser] = useState<User | null>(null);
  const [timer, setTimer] = useState<TimerState>({ taskId: null, startTime: null });
  const [isCalendarConnected, setIsCalendarConnected] = useState<boolean>(true);
  const [lastCalendarSync, setLastCalendarSync] = useState<string | null>(null);

  const pendingTaskStatuses = useRef(new Map<string, Task['status']>());
  const taskStatusChanges = useRef(
    new Map<string, { revision: number; status: Task['status'] }>()
  );
  const taskStatusRevision = useRef(0);

  type OrderOperation = { orderedTaskIds: string[] };
  const [taskOrder, setTaskOrder] = useState<Record<string, number>>({});
  const confirmedTaskOrder = useRef<Record<string, number>>({});
  const pendingTaskOrders = useRef<OrderOperation[]>([]);
  const taskOrderQueue = useRef<Promise<void>>(Promise.resolve());
  const taskOrderRevision = useRef(0);
  const taskOrderSession = useRef(0);
  const taskOrderUser = useRef<string | null>(null);

  const publishTaskOrder = useCallback(() => {
    const next = { ...confirmedTaskOrder.current };
    for (const operation of pendingTaskOrders.current) {
      operation.orderedTaskIds.forEach((id, index) => {
        next[id] = index;
      });
    }
    setTaskOrder(next);
  }, []);

  const resetTaskOrder = useCallback(() => {
    taskOrderSession.current++;
    taskOrderRevision.current++;
    confirmedTaskOrder.current = {};
    pendingTaskOrders.current = [];
    taskOrderUser.current = null;
    setTaskOrder({});
  }, []);

  const applyBootstrap = useCallback(
    (data: Awaited<ReturnType<typeof api.bootstrap>>) => {
      setUsers(data.users);
      setProjects(data.projects);
      setTasks(data.tasks);
      setEntries(data.entries);
      setSettings(data.settings);
      setTimer(data.timer);
      if (data.user) setActiveUser(data.user);
    },
    []
  );

  const refreshFromServer = useCallback(async () => {
    const startedAt = taskStatusRevision.current;
    const orderStartedAt = taskOrderRevision.current;
    const session = taskOrderSession.current;
    const data = await api.bootstrap();
    const loadedUser = data.user?.id || null;
    if (session === taskOrderSession.current) {
      if (taskOrderUser.current !== loadedUser) {
        resetTaskOrder();
        taskOrderUser.current = loadedUser;
        confirmedTaskOrder.current = { ...(data.taskOrder || {}) };
        publishTaskOrder();
      } else if (
        orderStartedAt === taskOrderRevision.current &&
        pendingTaskOrders.current.length === 0
      ) {
        confirmedTaskOrder.current = { ...(data.taskOrder || {}) };
        publishTaskOrder();
      }
    }
    applyBootstrap({
      ...data,
      tasks: data.tasks.map((task) => {
        const pending = pendingTaskStatuses.current.get(task.id);
        if (pending) return { ...task, status: pending };
        const change = taskStatusChanges.current.get(task.id);
        return change && change.revision > startedAt
          ? { ...task, status: change.status }
          : task;
      }),
    });
  }, [applyBootstrap, publishTaskOrder, resetTaskOrder]);

  const resetCalendarState = useCallback(() => {
    calendarGeneration.current++;
    calendarOwner.current = null;
    calendarInit.current = null;
    setCalendarEvents([]);
    setDiscardedCalIds([]);
    setCalendarRegisteredCount(0);
    setLastCalendarSync(null);
  }, []);

  const setSessionUser = useCallback(
    async (user: User | null) => {
      if (!user) {
        setActiveUser(user);
        resetTaskOrder();
      }
      if (user) {
        if (calendarOwner.current !== user.id) {
          resetCalendarState();
          calendarOwner.current = user.id;
          const generation = calendarGeneration.current;
          calendarInit.current = (async () => {
            await migrateLegacyDiscards();
            try {
              const state = await api.calendarState();
              if (generation !== calendarGeneration.current) return;
              setCalendarEvents(
                state.events.map((evt) => ({
                  ...evt,
                  status: calendarStatus(evt, new Set<string>(), new Set(state.discardedIds || [])),
                }))
              );
              setDiscardedCalIds(state.discardedIds || []);
              setCalendarRegisteredCount(state.registeredCount || 0);
              setLastCalendarSync(state.syncedAt);
            } catch {
              // The user can still sync Calendar manually.
            }
          })();
        }
        await calendarInit.current;
        setActiveUser(user);
        await refreshFromServer();
      } else {
        resetCalendarState();
        setUsers([]);
        setProjects([]);
        setTasks([]);
        setEntries([]);
        setTimer({ taskId: null, startTime: null });
      }
    },
    [refreshFromServer, resetTaskOrder, resetCalendarState]
  );

  const clearAuthenticatedUser = useCallback(() => {
    resetCalendarState();
    setActiveUser(null);
    resetTaskOrder();
    setTimer({ taskId: null, startTime: null });
    localStorage.removeItem(DEMO_MODE_KEY);
  }, [resetTaskOrder, resetCalendarState]);

  const enterDemoMode = useCallback(async () => {
    const res = await api.devLogin('digital@theideasfactory.com.co');
    if (res.user) {
      await setSessionUser(res.user);
      localStorage.setItem(DEMO_MODE_KEY, 'true');
    }
  }, [setSessionUser]);

  const upsertAuthenticatedUser = useCallback(
    (): { allowed: boolean; user?: User; error?: string } => {
      return { allowed: true, user: activeUser || undefined };
    },
    [activeUser]
  );

  const periods = usePeriods(activeUser?.id || null, () => {
    const generation = calendarGeneration.current;
    void api.calendarState().then((state) => {
      if (generation !== calendarGeneration.current) return;
      setCalendarEvents(
        state.events.map((evt) => ({
          ...evt,
          status: calendarStatus(evt, new Set<string>(), new Set(state.discardedIds || [])),
        }))
      );
      setDiscardedCalIds(state.discardedIds || []);
      setCalendarRegisteredCount(state.registeredCount || 0);
    }).catch(() => undefined);
  });

  const isEntryLocked = (dateStr: string): boolean => {
    if (!settings.lockDays || activeUser?.role === 'Admin') return false;
    const todayBogota = getBogotaDateString(0);
    const todayDate = new Date(todayBogota + 'T00:00:00Z');
    const entryDate = new Date(dateStr + 'T00:00:00Z');
    const diffDays = Math.floor(
      (todayDate.getTime() - entryDate.getTime()) / (1000 * 60 * 60 * 24)
    );
    if (diffDays <= settings.lockDays) return false;
    const now = Date.now();
    return !periods.unlocks.some(
      (u) => u.expiresAt > now && u.startDate <= dateStr && u.endDate >= dateStr
    );
  };

  const timerBusy = useRef(false);
  const startTimer = async (taskId: string): Promise<{ success: boolean; error?: string }> => {
    const task = tasks.find((t) => t.id === taskId);
    if (!task) return { success: false, error: 'Tarea no encontrada.' };
    if (timerBusy.current) return { success: false, error: 'Espera a que termine el cambio de temporizador.' };
    timerBusy.current = true;
    try {
      const res = await api.startTimer(taskId, task.projectId);
      setTimer(res.timer);
      if (res.stoppedEntry) {
        const saved = res.stoppedEntry;
        setEntries((prev) => [saved, ...prev.filter((e) => e.id !== saved.id)]);
        await refreshFromServer().catch(() => undefined);
      }
      return { success: true };
    } catch (e) {
      await refreshFromServer().catch(() => undefined);
      return {
        success: false,
        error: e instanceof ApiError ? e.message : 'No se pudo iniciar el temporizador.',
      };
    } finally {
      timerBusy.current = false;
    }
  };

  const timerRef = useRef(timer);
  timerRef.current = timer;
  useEffect(() => {
    if (!activeUser?.id) return;
    let cancelled = false;
    const sync = async () => {
      if (timerBusy.current) return;
      try {
        const res = await api.getTimer();
        if (cancelled || timerBusy.current) return;
        const prev = timerRef.current;
        if (prev.taskId !== res.timer.taskId || prev.startTime !== res.timer.startTime) {
          setTimer(res.timer);
          await refreshFromServer().catch(() => undefined);
        }
      } catch {
        // Keep the current state until the next sync.
      }
    };
    const interval = setInterval(() => void sync(), 30000);
    window.addEventListener('focus', sync);
    return () => {
      cancelled = true;
      clearInterval(interval);
      window.removeEventListener('focus', sync);
    };
  }, [activeUser?.id, refreshFromServer]);

  const stopTimer = async (save: boolean = true, note: string = '') => {
    if (!timer.taskId || !timer.startTime || !activeUser) return null;
    try {
      const res = await api.stopTimer(note, save);
      setTimer(res.timer);
      if (res.entry) {
        setEntries((prev) => [res.entry!, ...prev]);
        await refreshFromServer().catch(() => undefined);
        return res.entry;
      }
      if (res.error && res.suggested) {
        const task = tasks.find((t) => t.id === timer.taskId);
        return {
          error: res.error,
          suggested: {
            projectId: res.suggested.projectId || task?.projectId || '',
            taskId: res.suggested.taskId || timer.taskId,
            date: res.suggested.date,
            startTime: res.suggested.startTime,
            endTime: res.suggested.endTime,
            durationMinutes: 0,
            note: note || '',
          },
        };
      }
      return null;
    } catch (e) {
      const msg = e instanceof ApiError ? e.message : 'Error al detener temporizador';
      return { error: msg };
    }
  };

  const addTimeEntry = async (
    entryData: Omit<TimeEntry, 'id' | 'durationMinutes'>
  ): Promise<{ success: boolean; error?: string }> => {
    try {
      const res = await api.createEntry(entryData);
      if (res.entry) {
        setEntries((prev) => [res.entry, ...prev]);
        if (
          !entryData.taskId ||
          !tasks.some((t) => t.id === res.entry.taskId && t.assignedTo)
        ) {
          await refreshFromServer().catch(() => undefined);
        }
        if (entryData.calendarEventId) {
          setCalendarEvents((prev) =>
            prev.map((c) =>
              c.id === entryData.calendarEventId
                ? { ...c, status: 'confirmed' as const }
                : c
            )
          );
        }
      }
      return { success: true };
    } catch (e) {
      return {
        success: false,
        error: e instanceof ApiError ? e.message : 'No se pudo guardar',
      };
    }
  };

  const updateTimeEntry = async (
    id: string,
    updatedData: Partial<TimeEntry>
  ): Promise<{ success: boolean; error?: string }> => {
    try {
      const res = await api.updateEntry(id, updatedData);
      if (res.entry) {
        setEntries((prev) =>
          prev.map((e) => (e.id === id ? res.entry : e))
        );
        if (updatedData.taskId === '') {
          await refreshFromServer().catch(() => undefined);
        }
      }
      return { success: true };
    } catch (e) {
      return {
        success: false,
        error: e instanceof ApiError ? e.message : 'No se pudo actualizar',
      };
    }
  };

  const deleteTimeEntry = async (
    id: string
  ): Promise<{ success: boolean; error?: string }> => {
    try {
      await api.deleteEntry(id);
      setEntries((prev) => prev.filter((e) => e.id !== id));
      return { success: true };
    } catch (e) {
      return {
        success: false,
        error: e instanceof ApiError ? e.message : 'No se pudo eliminar',
      };
    }
  };

  const syncGoogleCalendar = useCallback(async (): Promise<{
    success: boolean;
    count?: number;
    events?: CalendarEvent[];
    authExpired?: boolean;
    error?: string;
  }> => {
    const generation = calendarGeneration.current;
    try {
      await calendarInit.current;
      const res = await api.calendarSuggestions();
      if (!Array.isArray(res.events)) {
        return {
          success: false,
          error: 'Respuesta inesperada del servidor al sincronizar calendario.',
        };
      }
      if (generation !== calendarGeneration.current) {
        return { success: false, error: 'La sesión cambió.' };
      }
      const discarded = new Set(
        res.discardedIds ||
          res.events.filter((evt) => evt.status === 'discarded').map((evt) => evt.id)
      );
      const logged = new Set(
        entries.map((e) => e.calendarEventId).filter(Boolean) as string[]
      );
      const events = res.events.map((evt) => ({
        ...evt,
        status: calendarStatus(evt, logged, discarded),
      }));
      setDiscardedCalIds([...discarded]);
      setCalendarRegisteredCount(res.registeredCount || 0);
      setCalendarEvents(events);
      setLastCalendarSync(res.syncedAt);
      return { success: true, count: events.length + (res.registeredCount || 0), events };
    } catch (e) {
      const msg = e instanceof ApiError ? e.message : 'Error de sincronización';
      if (
        (e instanceof ApiError && (e.needsGoogleAuth || e.status === 401)) ||
        msg.includes('Google')
      ) {
        return { success: false, authExpired: true, error: msg };
      }
      return { success: false, error: msg };
    }
  }, [entries]);

  const confirmCalendarSuggestion = async (
    eventId: string,
    customNote?: string,
    projectId?: string,
    taskId?: string
  ): Promise<{ success: boolean; error?: string }> => {
    const evt = calendarEvents.find((e) => e.id === eventId);
    if (!evt || !activeUser) {
      return { success: false, error: 'Evento no encontrado.' };
    }
    const pId = projectId || evt.matchedProjectId;
    // An explicitly empty selection means General; do not fall back to the suggested task.
    const tId =
      taskId !== undefined
        ? taskId
        : pId === evt.matchedProjectId
          ? evt.matchedTaskId || ''
          : '';
    if (!pId) {
      return {
        success: false,
        error: 'Selecciona proyecto antes de confirmar.',
      };
    }
    try {
      const res = await api.confirmCalendar({
        eventId: evt.id,
        projectId: pId,
        taskId: tId,
        date: evt.date,
        startTime: evt.startTime,
        endTime: evt.endTime,
        title: evt.title,
        note: customNote || `Sincronizado de Calendar: ${evt.title}`,
      });
      if (res.entry) {
        setEntries((prev) => [res.entry, ...prev]);
        setCalendarEvents((prev) =>
          prev.map((c) =>
            c.id === eventId ? { ...c, status: 'confirmed' as const } : c
          )
        );
        if (!tId || !tasks.some((t) => t.id === res.entry.taskId && t.assignedTo)) {
          await refreshFromServer().catch(() => undefined);
        }
      }
      return { success: true };
    } catch (e) {
      return {
        success: false,
        error: e instanceof ApiError ? e.message : 'No se pudo confirmar',
      };
    }
  };

  const changeDiscardedCalendarEvents = async (
    action: 'discard' | 'restore' | 'restoreAll',
    eventId?: string
  ): Promise<{ success: boolean; error?: string }> => {
    const generation = calendarGeneration.current;
    try {
      const res =
        action === 'discard'
          ? await api.discardCalendarEvents([eventId!])
          : await api.restoreCalendarEvents(action === 'restoreAll' ? undefined : eventId!);
      if (generation !== calendarGeneration.current) return { success: false };
      const discarded = new Set(res.discardedIds);
      setDiscardedCalIds(res.discardedIds);
      setCalendarEvents((prev) =>
        prev.map((e) =>
          e.status === 'confirmed'
            ? e
            : {
                ...e,
                status: discarded.has(e.id)
                  ? ('discarded' as const)
                  : e.status === 'discarded'
                    ? e.matchedProjectId
                      ? ('pending' as const)
                      : ('unmatched' as const)
                    : e.status,
              }
        )
      );
      return { success: true };
    } catch (e) {
      return {
        success: false,
        error: e instanceof ApiError ? e.message : 'No se pudo actualizar el evento.',
      };
    }
  };

  const refreshCalendarState = async (generation: number) => {
    try {
      const state = await api.calendarState();
      if (generation === calendarGeneration.current) {
        setCalendarEvents(
          state.events.map((evt) => ({
            ...evt,
            status: calendarStatus(evt, new Set<string>(), new Set(state.discardedIds || [])),
          }))
        );
        setDiscardedCalIds(state.discardedIds || []);
        setCalendarRegisteredCount(state.registeredCount || 0);
      }
    } catch {
      // The list refreshes on the next load.
    }
  };

  const confirmCalendarBatch = async (
    events: CalendarBatchEvent[],
    options: { dryRun?: boolean; label?: string } = {}
  ): Promise<{ success: boolean; error?: string; result?: CalendarConfirmBatchResult }> => {
    const generation = calendarGeneration.current;
    try {
      const result = await api.confirmCalendarBatch(events, options);
      if (generation !== calendarGeneration.current) return { success: false };
      if (!options.dryRun) {
        await refreshFromServer().catch(() => undefined);
        await refreshCalendarState(generation);
      }
      return { success: true, result };
    } catch (e) {
      return {
        success: false,
        error: e instanceof ApiError ? e.message : 'No se pudieron confirmar los eventos.',
      };
    }
  };

  const undoCalendarBatch = async (
    batchId: string
  ): Promise<{ success: boolean; alreadyUndone?: boolean; error?: string; removed?: number; locked?: number }> => {
    const generation = calendarGeneration.current;
    try {
      const res = await api.undoCalendarBatch(batchId);
      await refreshFromServer().catch(() => undefined);
      await refreshCalendarState(generation);
      if (res.alreadyUndone || res.status === 'already_undone') return { success: false, alreadyUndone: true };
      return { success: true, removed: res.removed, locked: res.locked };
    } catch (e) {
      if (
        e instanceof ApiError &&
        (e.status === 404 ||
          (e.status === 409 && /ya se deshizo|already[_ ]undone/i.test(e.message)))
      ) {
        await refreshFromServer().catch(() => undefined);
        await refreshCalendarState(generation);
        return { success: false, alreadyUndone: true };
      }
      return { success: false, error: e instanceof ApiError ? e.message : 'No se pudo deshacer el lote.' };
    }
  };

  const decideLegacyMatch = async (
    eventId: string,
    decision: 'link' | 'register',
    entryId?: string
  ): Promise<{ success: boolean; error?: string }> => {
    const generation = calendarGeneration.current;
    try {
      await api.decideLegacyMatch(eventId, decision, entryId);
      await refreshFromServer().catch(() => undefined);
      await refreshCalendarState(generation);
      return { success: true };
    } catch (e) {
      return { success: false, error: e instanceof ApiError ? e.message : 'No se pudo guardar la decisión.' };
    }
  };

  const discardCalendarSuggestion = (eventId: string) =>
    changeDiscardedCalendarEvents('discard', eventId);
  const restoreCalendarSuggestion = (eventId: string) =>
    changeDiscardedCalendarEvents('restore', eventId);
  const restoreAllCalendarSuggestions = () => changeDiscardedCalendarEvents('restoreAll');

  const addTask = async (taskData: Omit<Task, 'id'>) => {
    await api.addTask({
      projectId: taskData.projectId,
      name: taskData.name,
      status: taskData.status,
      assigneeId: taskData.assignedTo,
      estimatedHours: taskData.estimatedHours,
    });
    await refreshFromServer();
  };

  const updateTask = async (id: string, updatedData: Partial<Task>) => {
    await api.updateTask(id, updatedData);
    await refreshFromServer();
  };

  const changeTaskStatus = async (
    id: string,
    status: Task['status']
  ): Promise<{ success: boolean; error?: string }> => {
    const task = tasks.find((t) => t.id === id);
    if (!task) return { success: false, error: 'Tarea no encontrada.' };
    if (pendingTaskStatuses.current.has(id)) {
      return { success: false, error: 'Espera a que se guarde el cambio anterior.' };
    }
    if (task.status === status) return { success: true };

    const previous = task.status;
    pendingTaskStatuses.current.set(id, status);
    taskStatusChanges.current.set(id, {
      revision: ++taskStatusRevision.current,
      status,
    });
    setTasks((prev) => prev.map((t) => (t.id === id ? { ...t, status } : t)));

    let next = status;
    let result: { success: boolean; error?: string } = { success: true };
    try {
      const response = await api.updateTask(id, { status });
      if (!response.ok || response.task?.status !== status) {
        throw new Error('El servidor no confirmó el cambio de estado.');
      }
    } catch (e) {
      next = previous;
      result = {
        success: false,
        error:
          e instanceof Error && e.message
            ? e.message
            : 'Error de conexión. Inténtalo de nuevo.',
      };
    }
    pendingTaskStatuses.current.delete(id);
    taskStatusChanges.current.set(id, {
      revision: ++taskStatusRevision.current,
      status: next,
    });
    setTasks((prev) => prev.map((t) => (t.id === id ? { ...t, status: next } : t)));
    return result;
  };

  const reorderTasks = (
    task: Task,
    status: Task['status'],
    orderedTaskIds: string[]
  ): Promise<{ success: boolean; error?: string }> => {
    const session = taskOrderSession.current;
    const operation: OrderOperation = { orderedTaskIds };
    pendingTaskOrders.current.push(operation);
    taskOrderRevision.current++;
    publishTaskOrder();

    const changingStatus = task.status !== status;
    const statusChange = changingStatus
      ? changeTaskStatus(task.id, status)
      : Promise.resolve({ success: true } as { success: boolean; error?: string });

    const run = async (): Promise<{ success: boolean; error?: string }> => {
      let savedStatus = false;
      try {
        const changed = await statusChange;
        if (!changed.success) {
          return {
            success: false,
            error:
              'No se pudo cambiar el estado: ' +
              (changed.error || 'Inténtalo de nuevo.'),
          };
        }
        savedStatus = changingStatus;
        if (session !== taskOrderSession.current) {
          return { success: false };
        }
        const response = await api.reorderTasks(status, orderedTaskIds);
        if (!response.ok) {
          throw new Error('El servidor no confirmó el nuevo orden.');
        }
        if (session === taskOrderSession.current) {
          const confirmed = { ...confirmedTaskOrder.current };
          (response.orderedTaskIds || orderedTaskIds).forEach((id, index) => {
            confirmed[id] = index;
          });
          confirmedTaskOrder.current = confirmed;
        }
        return { success: true };
      } catch (e) {
        const detail =
          e instanceof Error && e.message
            ? e.message
            : 'Error de conexión. Inténtalo de nuevo.';
        return {
          success: false,
          error: savedStatus
            ? 'El estado cambió, pero no se pudo guardar el orden: ' + detail
            : 'No se pudo guardar el orden: ' + detail,
        };
      } finally {
        if (session === taskOrderSession.current) {
          pendingTaskOrders.current = pendingTaskOrders.current.filter(
            (item) => item !== operation
          );
          taskOrderRevision.current++;
          publishTaskOrder();
        }
      }
    };

    const result = taskOrderQueue.current.then(run, run);
    taskOrderQueue.current = result.then(
      () => undefined,
      () => undefined
    );
    return result;
  };

  const deleteTask = async (
    id: string
  ): Promise<{ success: boolean; error?: string }> => {
    try {
      await api.deleteTask(id);
      const remaining = { ...confirmedTaskOrder.current };
      delete remaining[id];
      confirmedTaskOrder.current = remaining;
      publishTaskOrder();
      await refreshFromServer();
      return { success: true };
    } catch (e) {
      return {
        success: false,
        error: e instanceof ApiError ? e.message : 'No se pudo eliminar la tarea.',
      };
    }
  };

  const addProject = async (projData: Omit<Project, 'id' | 'active'>) => {
    await api.addProject({
      name: projData.name,
      client: projData.client,
      color: projData.color,
    });
    await refreshFromServer();
  };

  const updateProject = async (id: string, updatedData: Partial<Project>) => {
    await api.updateProject(id, updatedData);
    await refreshFromServer();
  };

  const deleteProject = async (id: string) => {
    await api.deleteProject(id);
    await refreshFromServer();
  };

  const addTeamMember = async (
    name: string,
    email: string,
    role: 'Admin' | 'Employee'
  ): Promise<{ success: boolean; error?: string }> => {
    try {
      await api.addUser({ name, email, role });
      await refreshFromServer();
      return { success: true };
    } catch (e) {
      return {
        success: false,
        error: e instanceof ApiError ? e.message : 'Error al agregar',
      };
    }
  };

  const updateUserRole = async (userId: string, role: 'Admin' | 'Employee') => {
    await api.updateUserRole(userId, role);
    await refreshFromServer();
    if (activeUser?.id === userId) {
      setActiveUser((u) => (u ? { ...u, role } : u));
    }
  };

  const removeTeamMember = async (userId: string) => {
    if (activeUser?.id === userId) return;
    await api.removeUser(userId);
    await refreshFromServer();
  };

  const saveSettings = async (newSettings: SystemSettings) => {
    if (activeUser?.role === 'Admin') {
      await api.patchSettings(newSettings);
    }
    setSettings(newSettings);
  };

  const importProjectsAndTasksFromSheet = async (
    incomingProjects: Array<{
      name: string;
      client: string;
      color: string;
      active: boolean;
    }>,
    incomingTasks: Array<{
      projectName: string;
      name: string;
      description: string;
      estimatedHours: number | null;
      assigneeEmail?: string;
    }> = []
  ) => {
    const rows: Array<{ Client: string; Project: string; Task: string; estimatedHours?: number | null }> = [];
    const projectKeys = new Set<string>();
    for (const p of incomingProjects) {
      const key = `${p.client}::${p.name}`;
      if (!projectKeys.has(key)) {
        projectKeys.add(key);
        rows.push({ Client: p.client, Project: p.name, Task: '' });
      }
    }
    for (const t of incomingTasks) {
      const proj = incomingProjects.find(
        (p) => p.name.toLowerCase() === t.projectName.toLowerCase()
      );
      rows.push({
        Client: proj?.client || 'General',
        Project: t.projectName,
        Task: t.name,
        estimatedHours: t.estimatedHours ?? null,
      });
    }
    const res = await api.importCatalog(rows);
    await refreshFromServer();
    return {
      addedProjects: res.projectsUpserted,
      updatedProjects: 0,
      addedTasks: res.tasksAdded,
    };
  };

  const importCatalogFile = async (csv: string) => {
    const res = await api.importCatalogCsv(csv);
    await refreshFromServer();
    return res;
  };

  const extractTasksFromCalendarEvents = async (
    selections: Array<{
      eventId: string;
      projectId: string;
      taskName: string;
      estimatedHours: number | null;
      dueDate?: string;
      description?: string;
      calendarTitle?: string;
    }>
  ): Promise<{ created: number; skipped: number }> => {
    let created = 0;
    let skipped = 0;
    for (const sel of selections) {
      if (!sel.taskName.trim() || !sel.projectId) {
        skipped++;
        continue;
      }
      try {
        const res = await api.addTask({
          projectId: sel.projectId,
          name: sel.taskName.trim(),
          estimatedHours: sel.estimatedHours,
          assigneeId: activeUser?.id,
          calendarTitle: sel.calendarTitle,
        });
        if (res?.existed) skipped++;
        else created++;
      } catch {
        skipped++;
      }
    }
    if (created > 0) await refreshFromServer();
    return { created, skipped };
  };

  const setCalendarConnectedState = (connected: boolean) => {
    setIsCalendarConnected(connected);
  };

  return {
    periods,
    users,
    projects,
    tasks,
    taskOrder,
    entries,
    calendarEvents,
    discardedCalIds,
    calendarRegisteredCount,
    settings,
    activeUser,
    timer,
    isCalendarConnected,
    lastCalendarSync,
    isEntryLocked,
    upsertAuthenticatedUser,
    clearAuthenticatedUser,
    enterDemoMode,
    setSessionUser,
    refreshFromServer,
    addTeamMember,
    updateUserRole,
    removeTeamMember,
    startTimer,
    stopTimer,
    addTimeEntry,
    updateTimeEntry,
    deleteTimeEntry,
    confirmCalendarSuggestion,
    discardCalendarSuggestion,
    restoreCalendarSuggestion,
    restoreAllCalendarSuggestions,
    confirmCalendarBatch,
    undoCalendarBatch,
    decideLegacyMatch,
    addTask,
    updateTask,
    changeTaskStatus,
    reorderTasks,
    deleteTask,
    addProject,
    updateProject,
    deleteProject,
    importProjectsAndTasksFromSheet,
    importCatalogFile,
    extractTasksFromCalendarEvents,
    syncGoogleCalendar,
    setCalendarConnectedState,
    saveSettings,
  };
};