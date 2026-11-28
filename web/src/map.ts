import type { LatLng } from '@nav/shared';

export interface RouteLine { id: string; pts: LatLng[]; label?: string; recommended?: boolean }

export interface TurnPin { lat: number; lng: number; num: number; label: string; isHighRisk: boolean; onClick?: () => void }

export interface MapAdapter {
  init(el: HTMLElement, center: LatLng, onPick: (p: LatLng) => void, onPan: () => void): Promise<void>;
  drawRoutes(lines: RouteLine[], activeId: string): void;
  setActive(pts: LatLng[]): void;
  setTurns(pins: TurnPin[]): void;
  focusTurn(idx: number, html: string): void;
  showJunction(el: HTMLElement, center: LatLng, pts: LatLng[]): void;
  setUser(p: LatLng, heading: number, follow: boolean, zoom?: number, navMode?: boolean): void;
  fit(pts: LatLng[]): void;
}

const loadScript = (src: string) => new Promise<void>((res, rej) => {
  const s = document.createElement('script');
  s.src = src; s.async = true; s.onload = () => res(); s.onerror = rej;
  document.head.appendChild(s);
});
const loadCss = (href: string) => {
  const c = document.createElement('link');
  c.rel = 'stylesheet'; c.href = href;
  document.head.appendChild(c);
};

/** 100% free OpenStreetMap adapter using Leaflet loaded lazily from jsDelivr. */
export class OsmMapAdapter implements MapAdapter {
  private L!: typeof import('leaflet');
  private map!: import('leaflet').Map;
  private lines: import('leaflet').Polyline[] = [];
  private callouts: import('leaflet').Marker[] = [];
  private active?: import('leaflet').Polyline;
  private pins: import('leaflet').Marker[] = [];
  private me?: import('leaflet').Marker;
  private arrow?: HTMLElement;
  private juncMap?: import('leaflet').Map;
  private juncLine?: import('leaflet').Polyline;

  async init(el: HTMLElement, center: LatLng, onPick: (p: LatLng) => void, onPan: () => void) {
    loadCss('https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.min.css');
    if (!(window as unknown as { L?: unknown }).L) {
      await loadScript('https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.min.js');
    }
    this.L = (window as unknown as { L: typeof import('leaflet') }).L;
    this.map = this.L.map(el, { zoomControl: false, preferCanvas: true }).setView([center.lat, center.lng], 14);
    this.L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19, updateWhenIdle: true, keepBuffer: 1, attribution: '© OpenStreetMap',
    }).addTo(this.map);
    this.map.on('click', (e) => onPick({ lat: e.latlng.lat, lng: e.latlng.lng }));
    this.map.on('dragstart', onPan);
  }
  drawRoutes(lines: RouteLine[], activeId: string) {
    this.lines.forEach((l) => l.remove());
    this.callouts.forEach((c) => c.remove());
    this.lines = lines.map((l) => this.L.polyline(l.pts.map((p) => [p.lat, p.lng]), {
      color: l.id === activeId ? '#0b5fff' : '#80868b', weight: l.id === activeId ? 7 : 5, opacity: l.id === activeId ? 0.95 : 0.65,
    }).addTo(this.map));
    this.callouts = lines.filter((l) => l.label && l.pts.length >= 2).map((l) => {
      const mid = l.pts[Math.floor(l.pts.length / 2)];
      const icon = this.L.divIcon({
        className: `route-callout${l.id === activeId ? ' rec' : ''}`,
        html: l.label!,
        iconSize: undefined,
      });
      return this.L.marker([mid.lat, mid.lng], { icon, interactive: false }).addTo(this.map);
    });
  }
  setActive(pts: LatLng[]) {
    this.lines.forEach((l) => l.remove()); this.lines = [];
    this.callouts.forEach((c) => c.remove()); this.callouts = [];
    this.active?.remove();
    this.active = this.L.polyline(pts.map((p) => [p.lat, p.lng]), { color: '#0b5fff', weight: 8 }).addTo(this.map);
  }
  showJunction(el: HTMLElement, center: LatLng, pts: LatLng[]) {
    if (!this.juncMap) {
      this.juncMap = this.L.map(el, { zoomControl: false, attributionControl: false, dragging: false, scrollWheelZoom: false }).setView([center.lat, center.lng], 18);
      this.L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19 }).addTo(this.juncMap);
    } else {
      this.juncMap.setView([center.lat, center.lng], 18);
    }
    this.juncLine?.remove();
    if (pts.length >= 2) this.juncLine = this.L.polyline(pts.map((p) => [p.lat, p.lng]), { color: '#f9ab00', weight: 7 }).addTo(this.juncMap);
    this.juncMap.invalidateSize();
  }
  setTurns(pins: TurnPin[]) {
    this.pins.forEach((m) => m.remove());
    this.pins = pins.map((t) => {
      const icon = this.L.divIcon({
        className: `turn-pin${t.isHighRisk ? ' hr' : ''}`,
        html: `<span>${t.num}</span>`,
        iconSize: [26, 26],
        iconAnchor: [13, 13],
      });
      const m = this.L.marker([t.lat, t.lng], { icon }).bindTooltip(t.label, { direction: 'top', offset: [0, -10] }).addTo(this.map);
      if (t.onClick) m.on('click', t.onClick);
      return m;
    });
  }
  focusTurn(idx: number, html: string) {
    const m = this.pins[idx];
    if (!m) return;
    this.map.setView(m.getLatLng(), 18, { animate: true });
    m.bindPopup(html, { minWidth: 210, maxWidth: 280 }).openPopup();
  }
  setUser(p: LatLng, heading: number, follow: boolean, zoom?: number, navMode = false) {
    if (!this.me) {
      const icon = this.L.divIcon({
        className: 'me',
        html: '<div class="me-halo"><svg viewBox="0 0 24 24" width="24" height="24"><path d="M12 2L4.5 20.5 12 17l7.5 3.5z" fill="#0b8f8c" stroke="#fff" stroke-width="2" stroke-linejoin="round"/></svg></div>',
        iconSize: [44, 44],
        iconAnchor: [22, 22],
      });
      this.me = this.L.marker([p.lat, p.lng], { icon }).addTo(this.map);
      this.arrow = this.me.getElement()?.querySelector('svg') as HTMLElement | undefined;
    } else {
      this.me.setLatLng([p.lat, p.lng]);
    }
    if (this.arrow) this.arrow.style.transform = `rotate(${Math.round(heading)}deg)`;
    if (follow) {
      const z = zoom ?? this.map.getZoom();
      if (navMode) {
        // Offset camera ahead of heading so the puck sits in the lower ~30% and shows the road ahead
        const lookM = z >= 17 ? 110 : 220;
        const rad = (heading * Math.PI) / 180;
        const dLat = (lookM * Math.cos(rad)) / 111_320;
        const dLng = (lookM * Math.sin(rad)) / (111_320 * Math.cos((p.lat * Math.PI) / 180));
        this.map.setView([p.lat + dLat, p.lng + dLng], z, { animate: true });
      } else {
        this.map.setView([p.lat, p.lng], z, { animate: true });
      }
    }
  }
  fit(pts: LatLng[]) {
    if (pts.length) this.map.fitBounds(pts.map((p) => [p.lat, p.lng] as [number, number]), { padding: [48, 48] });
  }
}

export function createMap(): MapAdapter {
  return new OsmMapAdapter();
}
