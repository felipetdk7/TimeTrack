import { computeMenuPosition } from '../src/data/menuPosition';
import { clearUndoneBatchBanner, loadBatchBanner, saveBatchBanner } from '../src/data/batchUndo';
import assert from 'node:assert/strict';
import { buildWeekDays, getPrimaryActionState, isBatchReady, isPendingReview } from '../src/data/weekList';
import { readInitialNavigation, resolveNavigation } from '../src/data/navigation';
import type { CalendarEvent, TimeEntry } from '../src/data/store';

let passed = 0;
function test(name: string, fn: () => void) {
  try {
    fn();
    passed++;
    console.log('ok - ' + name);
  } catch (err) {
    console.error('FAIL - ' + name);
    throw err;
  }
}

const mkEvt = (over: Partial<CalendarEvent> & { id: string; date: string; startTime: string; endTime: string }): CalendarEvent => ({
  title: 'Reunión',
  durationMinutes: 60,
  status: 'pending',
  matchedProjectId: 'p1',
  matchedTaskId: 't1',
  confidence: 'high',
  ...over,
});

const mkEntry = (over: Partial<TimeEntry> & { id: string; date: string; startTime: string; endTime: string }): TimeEntry => ({
  userId: 'u1',
  projectId: 'p1',
  taskId: 't1',
  durationMinutes: 60,
  notes: 'Trabajo',
  source: 'manual',
  ...over,
});

test('merges events and entries chronologically per day and deduplicates confirmed calendar events', () => {
  const days = buildWeekDays({
    weekStart: '2026-12-28',
    today: '2026-12-30',
    events: [
      mkEvt({ id: 'e-linked', date: '2026-12-30', startTime: '09:00', endTime: '10:00', title: 'Daily', status: 'confirmed', registered: { entryId: 'te-1', projectId: 'p1', projectName: 'P', taskId: 't1', taskName: 'T', durationMinutes: 60, startTime: '09:00', endTime: '10:00', matchedLegacy: false } }),
      mkEvt({ id: 'e-ready', date: '2026-12-30', startTime: '11:00', endTime: '12:00', title: 'Cliente A - Sprint' }),
      mkEvt({ id: 'e-disc', date: '2026-12-30', startTime: '14:00', endTime: '15:00', title: 'Almuerzo', status: 'discarded' }),
    ],
    entries: [
      mkEntry({ id: 'te-1', date: '2026-12-30', startTime: '09:00', endTime: '10:00', notes: 'Daily', source: 'calendar', calendarEventId: 'e-linked' }),
      mkEntry({ id: 'te-manual', date: '2026-12-30', startTime: '10:00', endTime: '11:00', notes: 'Código manual' }),
    ],
    picks: {},
    lockDays: 0,
    isAdmin: false,
    unlocks: [],
  });

  const wed = days.find((d) => d.date === '2026-12-30')!;
  assert.equal(wed.isToday, true);
  assert.equal(wed.registeredMinutes, 120);
  // 1 confirmed event (with linkedEntry), 1 manual entry, 1 pending event; discarded separated
  assert.equal(wed.items.length, 3);
  assert.equal(wed.items[0].kind, 'event');
  assert.equal(wed.items[0].kind === 'event' ? wed.items[0].linkedEntry?.id : null, 'te-1');
  assert.equal(wed.items[1].kind, 'entry');
  assert.equal(wed.items[2].kind, 'event');
  assert.equal(wed.discardedEvents.length, 1);
  assert.equal(wed.batchReadyEvents.length, 1);
  assert.equal(wed.pendingCount, 1);
});

test('primary action and Confirmar día counts exclude low-conf, overlap, possible, unmatched, locked and discarded', () => {
  const ready = mkEvt({ id: 'e1', date: '2026-12-30', startTime: '09:00', endTime: '10:00' });
  const low = mkEvt({ id: 'e2', date: '2026-12-30', startTime: '10:00', endTime: '11:00', confidence: 'low' });
  const overlap = mkEvt({ id: 'e3', date: '2026-12-30', startTime: '11:00', endTime: '12:00', overlap: { entryId: 'x', startTime: '11:00', endTime: '11:30', projectName: 'P', taskName: 'T', notes: 'N' } });
  const possible = mkEvt({ id: 'e4', date: '2026-12-30', startTime: '12:00', endTime: '13:00', status: 'possible', possiblePrevious: { entryId: 'y', date: '2026-12-30', startTime: '12:00', endTime: '13:00', durationMinutes: 60, projectId: 'p1', projectName: 'P', taskId: 't1', taskName: 'T', notes: 'N', kind: 'same_title' } });
  const unmatched = mkEvt({ id: 'e5', date: '2026-12-30', startTime: '13:00', endTime: '14:00', status: 'unmatched', matchedProjectId: undefined, confidence: undefined });
  const locked = mkEvt({ id: 'e6', date: '2026-12-28', startTime: '09:00', endTime: '10:00' });
  const discarded = mkEvt({ id: 'e7', date: '2026-12-30', startTime: '15:00', endTime: '16:00', status: 'discarded' });

  assert.equal(isBatchReady(ready, {}, false), true);
  assert.equal(isBatchReady(low, {}, false), false);
  assert.equal(isBatchReady(low, { e2: { projectId: 'p1', taskId: 't1' } }, false), true);
  assert.equal(isBatchReady(overlap, {}, false), false);
  assert.equal(isBatchReady(possible, {}, false), false);
  assert.equal(isBatchReady(unmatched, {}, false), false);
  assert.equal(isBatchReady(locked, {}, true), false);
  assert.equal(isBatchReady(discarded, {}, false), false);
  assert.equal(isPendingReview(low), true);
  assert.equal(isPendingReview(discarded), false);

  const days = buildWeekDays({
    weekStart: '2026-12-28',
    today: '2026-12-30',
    events: [ready, low, overlap, possible, unmatched, locked, discarded],
    entries: [],
    picks: {},
    lockDays: 1, // Dec 28 locked, Dec 29-30 open
    isAdmin: false,
    unlocks: [],
  });

  const mon = days.find((d) => d.date === '2026-12-28')!;
  const wed = days.find((d) => d.date === '2026-12-30')!;
  assert.equal(mon.locked, true);
  assert.equal(mon.batchReadyEvents.length, 0);
  assert.equal(wed.batchReadyEvents.length, 1);
  assert.equal(wed.pendingCount, 5);

  const primary = getPrimaryActionState(days, true);
  assert.deepEqual(primary, { mode: 'confirm', batchReadyCount: 1, pendingCount: 6 });

  const reviewOnlyDays = buildWeekDays({
    weekStart: '2026-12-28',
    today: '2026-12-30',
    events: [low, unmatched],
    entries: [],
    picks: {},
    lockDays: 0,
    isAdmin: false,
    unlocks: [],
  });
  assert.deepEqual(getPrimaryActionState(reviewOnlyDays, true), { mode: 'review', batchReadyCount: 0, pendingCount: 2 });

  const doneDays = buildWeekDays({
    weekStart: '2026-12-28',
    today: '2026-12-30',
    events: [discarded],
    entries: [mkEntry({ id: 'te', date: '2026-12-30', startTime: '09:00', endTime: '10:00' })],
    picks: {},
    lockDays: 0,
    isAdmin: false,
    unlocks: [],
  });
  assert.deepEqual(getPrimaryActionState(doneDays, true), { mode: 'done', batchReadyCount: 0, pendingCount: 0 });
  const emptyDays = buildWeekDays({ weekStart: '2026-12-28', today: '2026-12-30', events: [], entries: [], picks: {}, lockDays: 0, isAdmin: false, unlocks: [] });
  assert.deepEqual(getPrimaryActionState(emptyDays, false), { mode: 'connect', batchReadyCount: 0, pendingCount: 0 });
});

test('legacy routes and URLs redirect cleanly for Employee and Admin', () => {
  assert.deepEqual(resolveNavigation('calendar', false), { tab: 'week', weekView: 'list' });
  assert.deepEqual(resolveNavigation('entries', false), { tab: 'week', weekView: 'list' });
  assert.deepEqual(resolveNavigation('timesheet', false), { tab: 'week', weekView: 'timesheet' });
  assert.deepEqual(resolveNavigation('projects', false), { tab: 'settings', settingsSection: 'projects' });
  assert.deepEqual(resolveNavigation('agents', false), { tab: 'settings', settingsSection: 'agents' });
  assert.deepEqual(resolveNavigation('rules', false), { tab: 'settings', settingsSection: 'rules' });
  assert.deepEqual(resolveNavigation('reports', true), { tab: 'reports' });
  assert.deepEqual(resolveNavigation('reports', false), { tab: 'week', weekView: 'list' });
  assert.deepEqual(readInitialNavigation('?tab=timesheet', '', false), { tab: 'week', weekView: 'timesheet' });
  assert.deepEqual(readInitialNavigation('', '#projects', false), { tab: 'settings', settingsSection: 'projects' });
  assert.equal(readInitialNavigation('', '', false), null);
});

test('undone batch banner stays cleared after reload and is scoped to its user', () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const data = new Map<string, string>();
  const storage = {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => { data.set(k, String(v)); },
    removeItem: (k: string) => { data.delete(k); },
  };
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true });
  try {
    const banner = { batchId: 'batch-1', count: 2, summary: 'Se registraron 2 eventos.' };
    assert.equal(saveBatchBanner('u1', banner), true);
    assert.equal(loadBatchBanner('u1')?.batchId, 'batch-1');
    assert.equal(loadBatchBanner('u2'), null);
    const stale = data.get('tt_batch_banner:u1')!;
    clearUndoneBatchBanner('u1', 'batch-1');
    assert.equal(loadBatchBanner('u1'), null);
    data.set('tt_batch_banner:u1', stale);
    assert.equal(loadBatchBanner('u1'), null);
    assert.equal(saveBatchBanner('u1', banner), false);
    assert.equal(saveBatchBanner('u1', { ...banner, batchId: 'batch-2' }), true);
    clearUndoneBatchBanner('u1', 'batch-1');
    assert.equal(loadBatchBanner('u1')?.batchId, 'batch-2');
  } finally {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  }
});

test('desktop action menu aligns right, flips upward and stays inside the viewport', () => {
  const viewport = { width: 1280, height: 800 };
  const menu = { width: 180, height: 120 };
  assert.deepEqual(
    computeMenuPosition({ top: 100, bottom: 130, left: 560, right: 600 }, menu, viewport),
    { left: 420, top: 134, placement: 'bottom' }
  );
  assert.deepEqual(
    computeMenuPosition({ top: 750, bottom: 780, left: 1240, right: 1278 }, menu, viewport),
    { left: 1092, top: 626, placement: 'top' }
  );
  assert.equal(computeMenuPosition({ top: 100, bottom: 130, left: 0, right: 44 }, menu, viewport).left, 8);
  for (const top of [0, 10, 100, 380, 780, 800]) {
    for (const right of [0, 20, 640, 1280]) {
      const p = computeMenuPosition({ top, bottom: top + 28, left: right - 40, right }, menu, viewport);
      assert.ok(p.left >= 8 && p.left + menu.width <= viewport.width - 8);
      assert.ok(p.top >= 8 && p.top + menu.height <= viewport.height - 8);
    }
  }
  const short = computeMenuPosition({ top: 70, bottom: 100, left: 100, right: 140 }, { width: 180, height: 184 }, { width: 700, height: 200 });
  assert.equal(short.top, 8);
});

console.log(passed + ' restructure tests passed.');
