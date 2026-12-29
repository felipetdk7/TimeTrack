import { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch } from '../services/api';
import type { UnlockRequest, UnlockWindow, periodOverview } from './periods';

export type PeriodData = {
  period: ReturnType<typeof periodOverview>;
  requests: UnlockRequest[];
  unlocks: UnlockWindow[];
  pendingCount: number;
  adminRequests: UnlockRequest[];
};

function signature(data: PeriodData | null, now: number): string {
  if (!data) return '';
  return JSON.stringify([
    data.period.today,
    data.period.lockDays,
    data.unlocks.filter((u) => u.expiresAt > now),
  ]);
}

export function usePeriods(userId: string | null, onChange: () => void) {
  const [state, setState] = useState<{ userId: string; data: PeriodData } | null>(null);
  const [error, setError] = useState('');
  const [now, setNow] = useState(() => Date.now());
  const changeRef = useRef(onChange);
  changeRef.current = onChange;
  const userRef = useRef(userId);
  userRef.current = userId;
  const latest = useRef<{ userId: string; data: PeriodData } | null>(null);
  const lastSignature = useRef('');
  const sequence = useRef(0);

  const reload = useCallback(async () => {
    const owner = userRef.current;
    if (!owner) return;
    const seq = ++sequence.current;
    try {
      const data = await apiFetch<PeriodData>('/api/unlock-requests');
      if (owner !== userRef.current || seq !== sequence.current) return;
      const current = Date.now();
      const next = { userId: owner, data };
      latest.current = next;
      const sig = signature(data, current);
      const changed = sig !== lastSignature.current;
      lastSignature.current = sig;
      setState(next);
      setNow(current);
      setError('');
      if (changed) changeRef.current();
    } catch (e) {
      if (owner === userRef.current && seq === sequence.current) {
        setError(e instanceof Error ? e.message : 'No se pudo cargar el estado del período.');
      }
    }
  }, []);

  useEffect(() => {
    sequence.current++;
    latest.current = null;
    lastSignature.current = '';
    setState(null);
    setError('');
    if (!userId) return;
    void reload();
    const poll = setInterval(() => void reload(), 30000);
    const tick = setInterval(() => {
      const current = Date.now();
      setNow(current);
      const data = latest.current;
      if (data) {
        const sig = signature(data.data, current);
        if (sig !== lastSignature.current) {
          lastSignature.current = sig;
          changeRef.current();
          void reload();
        }
      }
    }, 5000);
    const focus = () => void reload();
    window.addEventListener('focus', focus);
    return () => {
      clearInterval(poll);
      clearInterval(tick);
      window.removeEventListener('focus', focus);
      sequence.current++;
    };
  }, [userId, reload]);

  const data = state && state.userId === userId ? state.data : null;
  const unlocks = (data?.unlocks || []).filter((u) => u.expiresAt > now);
  return { data, error, reload, now, unlocks };
}

export type PeriodController = ReturnType<typeof usePeriods>;
