import { useEffect, useState } from 'react';

export function useServerClock(closesAtIso: string | null | undefined) {
  const [offsetMs, setOffsetMs] = useState(0);
  const [remainingMs, setRemainingMs] = useState(0);

  useEffect(() => {
    let cancelled = false;
    async function sync() {
      let bestRtt = Infinity;
      let bestOffset = 0;
      for (let i = 0; i < 3; i++) {
        const t0 = performance.now();
        const res = await fetch('/api/v1/time', { cache: 'no-store' }).catch(() => null);
        const t1 = performance.now();
        if (!res || !res.ok) continue;
        const { serverNowMs } = (await res.json()) as { serverNowMs: number };
        const rtt = t1 - t0;
        if (rtt < bestRtt) {
          bestRtt = rtt;
          bestOffset = serverNowMs + rtt / 2 - Date.now();
        }
      }
      if (!cancelled && bestRtt < Infinity) setOffsetMs(bestOffset);
    }
    void sync();
    const id = window.setInterval(() => void sync(), 60_000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, []);

  useEffect(() => {
    if (!closesAtIso) {
      setRemainingMs(0);
      return;
    }
    const targetMs = Date.parse(closesAtIso);
    const tick = () => setRemainingMs(Math.max(0, targetMs - (Date.now() + offsetMs)));
    tick();
    const id = window.setInterval(tick, 250);
    return () => clearInterval(id);
  }, [closesAtIso, offsetMs]);

  return { remainingMs, remainingSeconds: Math.ceil(remainingMs / 1000) };
}
