import type { ClientMsg, ServerMsg } from '@nav/shared';
import { wsUrl } from './api';

/** WebSocket with exponential backoff, heartbeat/zombie detection and a manual "force offline" switch. */
export class WsClient {
  online = false;
  wsMs = 0;
  onMessage: (m: ServerMsg) => void = () => {};
  onStatus: (online: boolean) => void = () => {};
  private ws: WebSocket | null = null;
  private retry = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private hb: ReturnType<typeof setInterval> | undefined;
  private lastPing = 0;
  private pongAt = 0;
  private forced = false;

  connect(): void {
    if (this.forced || this.ws) return;
    let ws: WebSocket;
    try { ws = new WebSocket(wsUrl()); } catch { return this.schedule(); }
    this.ws = ws;
    ws.onopen = () => {
      this.retry = 0;
      this.pongAt = Date.now();
      this.setOnline(true);
      this.hb = setInterval(() => this.beat(), 10_000);
    };
    ws.onmessage = (ev) => {
      let m: ServerMsg;
      try { m = JSON.parse(ev.data as string) as ServerMsg; } catch { return; }
      if (m.type === 'pong') { this.pongAt = Date.now(); this.wsMs = this.pongAt - this.lastPing; return; }
      this.onMessage(m);
    };
    ws.onclose = () => this.dropped(ws);
    ws.onerror = () => ws.close();
  }

  private beat(): void {
    if (Date.now() - this.pongAt > 25_000) { this.ws?.close(); return; } // zombie socket (tunnel / dead signal)
    this.lastPing = Date.now();
    this.send({ type: 'ping' });
  }

  private dropped(ws: WebSocket): void {
    if (this.ws !== ws) return;
    this.ws = null;
    clearInterval(this.hb);
    this.setOnline(false);
    this.schedule();
  }

  private schedule(): void {
    if (this.forced) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.connect(), Math.min(15_000, 1000 * 2 ** this.retry++));
  }

  private setOnline(v: boolean): void {
    if (this.online === v) return;
    this.online = v;
    this.onStatus(v);
  }

  send(m: ClientMsg): boolean {
    if (this.ws?.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify(m));
    return true;
  }

  /** Debug/simulator: behave as if the signal is gone (tunnel). */
  forceOffline(v: boolean): void {
    this.forced = v;
    if (v) { clearTimeout(this.timer); this.ws?.close(); } else { this.retry = 0; this.connect(); }
  }
  get isForcedOffline(): boolean { return this.forced; }
}
