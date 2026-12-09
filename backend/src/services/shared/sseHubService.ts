import { Response } from 'express';

type Channel = 'event:auth' | 'event:display' | `team:${string}` | 'admin:ops';

interface SseClient {
  id: string;
  res: Response;
  channels: Set<Channel>;
}

class SseHubService {
  private clients = new Map<string, SseClient>();
  private heartbeatTimer: NodeJS.Timeout | null = null;

  startHeartbeat() {
    if (this.heartbeatTimer) return;
    this.heartbeatTimer = setInterval(() => {
      for (const client of this.clients.values()) {
        try {
          client.res.write(': keepalive\n\n');
        } catch {
          this.removeClient(client.id);
        }
      }
    }, 20_000);
    this.heartbeatTimer.unref();
  }

  addClient(id: string, res: Response, channels: Channel[]) {
    this.startHeartbeat();
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();
    res.write(`event: connected\ndata: ${JSON.stringify({ serverNowMs: Date.now() })}\n\n`);

    this.clients.set(id, { id, res, channels: new Set(channels) });
  }

  removeClient(id: string) {
    this.clients.delete(id);
  }

  emit(channel: Channel, eventName: string, payload: Record<string, unknown>) {
    const line = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const client of this.clients.values()) {
      if (client.channels.has(channel)) {
        try {
          client.res.write(line);
        } catch {
          this.removeClient(client.id);
        }
      }
    }
  }

  broadcastPublicState(payload: Record<string, unknown>) {
    this.emit('event:display', 'state_update', payload);
    this.emit('event:auth', 'state_update', payload);
  }

  getConnectedCount(): number {
    return this.clients.size;
  }
}

export const sseHub = new SseHubService();
