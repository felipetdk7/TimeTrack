import {
  bogotaDateFromIso,
  bogotaTimeFromIso,
  isoFromBogotaDateTime,
} from './bogota';

export type DbUser = {
  id: string;
  email: string;
  name: string;
  avatar_url: string | null;
  role: 'admin' | 'employee';
};

export function mapUser(u: DbUser) {
  return {
    id: u.id,
    email: u.email,
    name: u.name,
    role: u.role === 'admin' ? ('Admin' as const) : ('Employee' as const),
    avatar: u.avatar_url || undefined,
  };
}

export function mapProject(
  row: {
    id: string;
    name: string;
    color: string;
    active: number;
    client_name: string;
  }
) {
  return {
    id: row.id,
    name: row.name,
    client: row.client_name,
    color: row.color,
    active: Boolean(row.active),
  };
}

export function mapTask(
  row: {
    id: string;
    project_id: string;
    name: string;
    status: string;
    assignee_id: string | null;
    estimated_hours: number;
    unestimated?: number;
    can_change_status?: number | null;
  }
) {
  const status =
    row.status === 'In progress' || row.status === 'Done'
      ? row.status
      : ('To do' as const);
  return {
    id: row.id,
    projectId: row.project_id,
    name: row.name,
    description: '',
    estimatedHours: row.unestimated ? null : row.estimated_hours ?? null,
    assignedTo: row.assignee_id || '',
    status: status as 'To do' | 'In progress' | 'Done',
    canChangeStatus: Boolean(row.can_change_status),
  };
}

export function mapEntry(row: {
  id: string;
  user_id: string;
  project_id: string;
  task_id: string;
  description: string;
  started_at: string;
  ended_at: string | null;
  duration_seconds: number | null;
  source: string;
  calendar_event_id: string | null;
  is_running: number;
}) {
  const date = bogotaDateFromIso(row.started_at);
  const startTime = bogotaTimeFromIso(row.started_at);
  const endTime = row.ended_at
    ? bogotaTimeFromIso(row.ended_at)
    : startTime;
  const durationMinutes = row.duration_seconds
    ? Math.round(row.duration_seconds / 60)
    : 0;
  return {
    id: row.id,
    userId: row.user_id,
    projectId: row.project_id,
    taskId: row.task_id,
    date,
    startTime,
    endTime,
    durationMinutes,
    note: row.description,
    source: row.source as 'manual' | 'timer' | 'calendar',
    calendarEventId: row.calendar_event_id || undefined,
    isRunning: Boolean(row.is_running),
  };
}

export function entryTimesToIso(
  date: string,
  startTime: string,
  endTime: string
): { startedAt: string; endedAt: string; durationSeconds: number } {
  const startedAt = isoFromBogotaDateTime(date, startTime);
  const endedAt = isoFromBogotaDateTime(date, endTime);
  const durationSeconds = Math.max(
    60,
    Math.floor((new Date(endedAt).getTime() - new Date(startedAt).getTime()) / 1000)
  );
  return { startedAt, endedAt, durationSeconds };
}