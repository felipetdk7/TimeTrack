import type { D1Database } from '@cloudflare/workers-types';
import { bogotaDateString, toMinutes } from './bogota';
import { getSettings } from './settings';

export function isEntryLocked(
  dateStr: string,
  lockDays: number,
  isAdmin: boolean
): boolean {
  if (!lockDays || isAdmin) return false;
  const todayBogota = bogotaDateString(0);
  const todayDate = new Date(todayBogota + 'T00:00:00Z');
  const entryDate = new Date(dateStr + 'T00:00:00Z');
  const diffDays = Math.floor(
    (todayDate.getTime() - entryDate.getTime()) / (1000 * 60 * 60 * 24)
  );
  return diffDays > lockDays;
}

export type EntrySlice = {
  id: string;
  userId: string;
  date: string;
  startTime: string;
  endTime: string;
};

export function hasOverlap(
  entries: EntrySlice[],
  userId: string,
  date: string,
  startTime: string,
  endTime: string,
  excludeId?: string
): boolean {
  const newStart = toMinutes(startTime);
  const newEnd = toMinutes(endTime);
  return entries.some((entry) => {
    if (entry.userId !== userId || entry.date !== date || entry.id === excludeId) {
      return false;
    }
    const existingStart = toMinutes(entry.startTime);
    const existingEnd = toMinutes(entry.endTime);
    return newStart < existingEnd && newEnd > existingStart;
  });
}

export async function loadLockDays(db: D1Database): Promise<number> {
  const s = await getSettings(db);
  return s.lockDays;
}