// Remembers the latest confirmation banner per user so an undone batch stays hidden after reload.
export type SavedBatchBanner = {
  batchId: string;
  count: number;
  summary: string;
  savedAt: number;
};

const key = (userId: string) => 'tt_batch_banner:' + userId;
const undoneKey = (userId: string) => 'tt_batch_undone:' + userId;
const WINDOW_MS = 24 * 3600_000;

function undoneIds(userId: string): string[] {
  try {
    const value = JSON.parse(localStorage.getItem(undoneKey(userId)) || '[]');
    return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

export function loadBatchBanner(userId: string): SavedBatchBanner | null {
  try {
    const value = JSON.parse(localStorage.getItem(key(userId)) || 'null') as SavedBatchBanner | null;
    if (!value || typeof value.batchId !== 'string' || typeof value.summary !== 'string') return null;
    if (!(Date.now() - value.savedAt < WINDOW_MS)) return null;
    if (undoneIds(userId).includes(value.batchId)) return null;
    return value;
  } catch {
    return null;
  }
}

export function saveBatchBanner(userId: string, banner: Omit<SavedBatchBanner, 'savedAt'> | null): boolean {
  if (banner && undoneIds(userId).includes(banner.batchId)) return false;
  try {
    if (banner) localStorage.setItem(key(userId), JSON.stringify({ ...banner, savedAt: Date.now() }));
    else localStorage.removeItem(key(userId));
  } catch {
    // The current session still updates if browser storage is unavailable.
  }
  return true;
}

export function clearUndoneBatchBanner(userId: string, batchId: string): void {
  try {
    const ids = undoneIds(userId).filter((id) => id !== batchId);
    ids.push(batchId);
    localStorage.setItem(undoneKey(userId), JSON.stringify(ids.slice(-50)));
  } catch {
    // Still try to remove the saved banner below.
  }
  try {
    const current = JSON.parse(localStorage.getItem(key(userId)) || 'null') as SavedBatchBanner | null;
    if (!current || current.batchId === batchId) localStorage.removeItem(key(userId));
  } catch {
    try { localStorage.removeItem(key(userId)); } catch { /* Storage unavailable. */ }
  }
}

export function isBatchBannerStorageKey(userId: string, changed: string | null): boolean {
  return changed === null || changed === key(userId) || changed === undoneKey(userId);
}
