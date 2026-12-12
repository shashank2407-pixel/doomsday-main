import { useCallback, useEffect, useState } from 'react';
import { apiRequest } from '../api/httpClient';

export interface EventSnapshot {
  serverNowMs: number;
  event: {
    event_title: string;
    global_status: string;
    active_round_number: number | null;
    initial_squad_count: number;
    projector_scene: string;
    projector_payload_json: any;
    round_intro_version: number;
    intro_skip_requested: boolean;
    banner_message: string | null;
    banner_severity: 'INFO' | 'WARN' | 'ALERT';
    version: number;
  };
  rounds: Array<{
    id: number;
    slug: string;
    title: string;
    theme_hero: string;
    tagline: string;
    status: string;
    advancement_count: number;
    reference_asset_id: string | null;
    opens_at: string | null;
    closes_at: string | null;
    paused_at: string | null;
    config_json: any;
    results_published: boolean;
  }>;
  teamCounts: Array<{ status: string; count: number }>;
  activeDoomDecree: {
    id: string;
    title: string;
    effect_code: string;
    description: string;
    expires_at: string;
  } | null;
  round1Slots?: Array<{
    slot_number: number;
    title: string;
    reference_asset_id: string | null;
    observation_seconds: number;
  }>;
  round1Schedule?: {
    slotCount: number;
    slotDurationSeconds: number;
    totalDurationSeconds: number;
    observationSeconds: number;
    referenceRemainingSeconds: number;
    isReferenceVisibleNow: boolean;
    roundStatus: string;
    activeSlotNumber: number;
    slotElapsedSeconds: number;
    slotRemainingSeconds: number;
    roundRemainingSeconds: number;
    allSlotsExpired: boolean;
    activeReferenceAssetId: string | null;
    activeSlotTitle: string;
    slots: Array<{
      slot_number: number;
      title: string;
      reference_asset_id: string | null;
      observation_seconds: number;
      status: 'UPCOMING' | 'ACTIVE' | 'EXPIRED';
    }>;
  };
}

export function useEventStream(mode: 'auth' | 'display' = 'auth', enabled = true) {
  const [snapshot, setSnapshot] = useState<EventSnapshot | null>(null);
  const [lastSseEvent, setLastSseEvent] = useState<{ type: string; data: any } | null>(null);
  const [connected, setConnected] = useState(false);

  const fetchSnapshot = useCallback(async () => {
    try {
      const data = await apiRequest<EventSnapshot>('/event/state');
      setSnapshot(data);
    } catch {
      // retry on next cycle
    }
  }, []);

  useEffect(() => {
    if (!enabled) return;
    void fetchSnapshot();
    const endpoint = mode === 'display' ? '/api/v1/sse/display' : '/api/v1/sse/event';
    const es = new EventSource(endpoint, { withCredentials: true });

    es.onopen = () => setConnected(true);
    es.onerror = () => setConnected(false);

    es.addEventListener('state_update', (ev) => {
      try {
        const parsed = JSON.parse((ev as MessageEvent).data);
        if (parsed.event && parsed.rounds) {
          setSnapshot(parsed);
        } else if (parsed.snapshot) {
          setSnapshot(parsed.snapshot);
          setLastSseEvent({ type: parsed.type || 'state_update', data: parsed });
        } else {
          setLastSseEvent({ type: parsed.type || 'state_update', data: parsed });
          void fetchSnapshot();
        }
      } catch {
        void fetchSnapshot();
      }
    });

    for (const evtName of ['r2_buzzer', 'r2_solved', 'r2_featured_chat']) {
      es.addEventListener(evtName, (ev) => {
        try {
          setLastSseEvent({ type: evtName, data: JSON.parse((ev as MessageEvent).data) });
        } catch {
          // ignore malformed payload
        }
      });
    }

    // Automatic resilient polling fallback (every 5s if SSE disconnects, 20s sync otherwise)
    const pollId = window.setInterval(() => {
      if (es.readyState !== EventSource.OPEN) {
        void fetchSnapshot();
      }
    }, 5000);

    return () => {
      es.close();
      clearInterval(pollId);
    };
  }, [mode, enabled, fetchSnapshot]);

  return { snapshot, lastSseEvent, connected, refresh: fetchSnapshot };
}
