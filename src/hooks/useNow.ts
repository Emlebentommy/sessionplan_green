/**
 * useNow — The current time (epoch ms), re-rendering every `intervalMs`,
 * aligned to whole intervals so second countdowns tick together.
 * Used by: LiveCountdown, LiveCardStatus, LivePresenterView
 */
import { useEffect, useState } from 'react';

export function useNow(intervalMs: number, enabled = true): number {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!enabled) return;
    let timeout: ReturnType<typeof setTimeout>;
    const schedule = () => {
      const current = Date.now();
      setNow(current);
      timeout = setTimeout(schedule, intervalMs - (current % intervalMs) || intervalMs);
    };
    timeout = setTimeout(schedule, intervalMs - (Date.now() % intervalMs) || intervalMs);
    return () => clearTimeout(timeout);
  }, [intervalMs, enabled]);

  return now;
}
