import { decodePolyline, offsetMeters, walkPolyline } from '@nav/shared';
import type { GpsFix, LatLng } from '@nav/shared';

/** Built-in GPS simulator: replays any NavigationBundle polyline at 1x/2x/5x + wrong-turn injection. */
export class GpsSim {
  running = false;
  speedMul = 1;
  private pts: Array<LatLng & { heading: number }> = [];
  private idx = 0;
  private wrongLeft = 0;
  private timer: ReturnType<typeof setInterval> | undefined;

  load(encodedPolyline: string): void {
    this.pts = walkPolyline(decodePolyline(encodedPolyline), 12);
    this.idx = 0;
    this.wrongLeft = 0;
  }

  start(onFix: (f: GpsFix) => void): void {
    this.stop();
    this.running = true;
    this.timer = setInterval(() => {
      if (!this.pts.length) return;
      const base = this.pts[Math.min(this.idx, this.pts.length - 1)];
      let p: LatLng = base;
      if (this.wrongLeft > 0) {
        this.wrongLeft--;
        p = offsetMeters(base, 0, 70);
      } else if (this.idx < this.pts.length - 1) {
        this.idx++;
      }
      onFix({ lat: p.lat, lng: p.lng, speedMps: 10 * this.speedMul, heading: base.heading, accuracy: 5 });
    }, Math.max(200, Math.round(1000 / this.speedMul)));
  }

  setSpeed(mul: number, onFix: (f: GpsFix) => void): void {
    this.speedMul = mul;
    if (this.running) this.start(onFix);
  }

  triggerWrongTurn(): void { this.wrongLeft = 4; }

  stop(): void {
    this.running = false;
    clearInterval(this.timer);
  }
}
