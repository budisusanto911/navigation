import './styles.css';
import {
  NavEngine, WRONG_TURN_OFFLINE, alertFromEvent, arrivedText, bearing, clarifyText, confirmedText, decodePolyline, maneuverPhrase, roundDist,
} from '@nav/shared';
import type { AgentTurn, GpsFix, LaneType, LatLng, NavigationBundle, PlaceHit, PlaceRecommendation, Pref, RouteOption, ServerMsg, TurnAlert, Vehicle } from '@nav/shared';
import { agentChat, getConfig, getTurnInfo, resolveUrl, reverseGeocode, searchPlaces } from './api';
import { createMap } from './map';
import type { MapAdapter } from './map';
import { WsClient } from './net';
import { GpsSim } from './sim';
import { store } from './store';
import { Voice } from './voice';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const DEFAULT_POS: LatLng = { lat: -6.2447, lng: 106.7993 }; // Blok M
const ARROWS: Record<string, string> = {
  TURN_LEFT: '↰', TURN_SLIGHT_LEFT: '↖', TURN_SHARP_LEFT: '↰', FORK_LEFT: '↖', RAMP_LEFT: '↖', KEEP_LEFT: '↖',
  TURN_RIGHT: '↱', TURN_SLIGHT_RIGHT: '↗', TURN_SHARP_RIGHT: '↱', FORK_RIGHT: '↗', RAMP_RIGHT: '↗', KEEP_RIGHT: '↗',
  ROUNDABOUT_LEFT: '↺', ROUNDABOUT_RIGHT: '↻', UTURN_LEFT: '↶', UTURN_RIGHT: '↷', MERGE: '↑',
};

let map: MapAdapter;
const ws = new WsClient();
const voice = new Voice();
const sim = new GpsSim();

let origin: LatLng = DEFAULT_POS;
let dest: LatLng | null = null;
let destName = '';
let vehicle: Vehicle = store.prefs().vehicle;
let pref: Pref = (store.prefs().pref as Pref) || 'ANTI_NYASAR';
let sessionId = '';
let routes: RouteOption[] = [];
let selectedId = '';
let bundle: NavigationBundle | null = null;
let localEng: NavEngine | null = null;
let phase: 'plan' | 'routes' | 'nav' | 'arrived' = 'plan';
let follow = true;
let watchId: number | null = null;
let lastGpsSent = 0;
let wakeLock: WakeLockSentinel | null = null;
let lastTel = '';
let shownStepIdx = -1;
const agentHistory: AgentTurn[] = [];

function updateTripPill() {
  const o = ($('inOrigin') as HTMLInputElement | null)?.value.trim() || 'Lokasi saya';
  const d = destName ? destName.split(',')[0] : 'Belum ada tujuan';
  const p = pref === 'FASTEST' ? 'Tercepat' : pref === 'MAIN_ROADS' ? 'Jalan Besar' : 'Anti-Nyasar';
  $('tripPill').textContent = `${o.split(',')[0]} → ${d} · ${vehicle === 'MOTOR' ? '🏍 Motor' : '🚗 Mobil'} · ${p}`;
}

function appendMsg(role: 'user' | 'ai', text: string, cls = ''): HTMLDivElement {
  const log = $('agentLog');
  const div = document.createElement('div');
  div.className = `msg ${role}${cls ? ' ' + cls : ''}`;
  div.textContent = text;
  log.appendChild(div);
  log.scrollTop = log.scrollHeight;
  return div;
}

function setPhase(p: typeof phase) {
  phase = p;
  document.body.dataset.phase = p;
  $('sPlan').hidden = p !== 'plan';
  $('sRoutes').hidden = p !== 'routes';
  $('sNav').hidden = p !== 'nav';
  $('sArrived').hidden = p !== 'arrived';
  $('hud').hidden = p !== 'nav';
  $('recenter').hidden = p !== 'nav' || follow;
}

function applyTheme(t: string) {
  const eff = t === 'auto' ? (new Date().getHours() >= 18 || new Date().getHours() < 6 ? 'night' : 'day') : t;
  document.documentElement.dataset.t = eff;
  store.savePrefs({ theme: t });
}

function renderFavs() {
  const box = $('favs');
  box.innerHTML = '';
  const items = [...store.favs().map((f) => ({ label: `⭐ ${f.name}`, lat: f.lat, lng: f.lng })), ...store.hist()];
  items.slice(0, 6).forEach((it) => {
    const b = document.createElement('button');
    b.textContent = it.label.split(',')[0];
    b.onclick = () => { dest = { lat: it.lat, lng: it.lng }; destName = it.label; ($('inDest') as HTMLInputElement).value = it.label; };
    box.appendChild(b);
  });
}

function renderRoutes() {
  const box = $('routeCards');
  box.innerHTML = '';
  routes.forEach((r) => {
    const d = document.createElement('div');
    d.className = `card${r.id === selectedId ? ' sel' : ''}`;
    const cls = r.antiNyasarScore >= 75 ? '' : r.antiNyasarScore >= 55 ? ' mid' : ' low';
    const roads = r.mainRoads.length ? `<div class="r">Via: ${r.mainRoads.join(' → ')}</div>` : '';
    d.innerHTML = `<div class="t"><span>${r.durationMin} mnt · ${r.distanceKm} km<span class="badge">${r.badge}</span></span><span class="score${cls}">${r.antiNyasarScore}</span></div><div class="r">${r.reason}</div>${roads}`;
    d.onclick = () => {
      selectedId = r.id;
      renderRoutes();
      map.drawRoutes(routes.map((x) => ({
        id: x.id, pts: decodePolyline(x.polyline), label: `${x.badge} · ${x.durationMin}m`,
      })), selectedId);
    };
    box.appendChild(d);
  });
}

function showLanes(l: LaneType) {
  const act = l === 'LEFT' || l === 'KEEP_LEFT' ? 0 : l === 'RIGHT' || l === 'KEEP_RIGHT' ? 2 : 1;
  const cols = [
    { arrow: '↰', label: 'KIRI' },
    { arrow: '↑', label: 'LURUS' },
    { arrow: '↱', label: 'KANAN' },
  ];
  $('hudLanes').innerHTML = cols.map((c, i) => `<div class="lane${i === act ? ' on' : ''}">${c.arrow}<small>${c.label}</small></div>`).join('');
}

function updateJunctionInset(stepIdx: number) {
  const step = localEng?.steps[stepIdx];
  if (!step || !bundle) { $('juncWrap').hidden = true; return; }
  $('juncWrap').hidden = false;
  $('juncLabel').textContent = step.landmark ? `📍 ${step.landmark}` : (step.roadName || maneuverPhrase(step.maneuver));
  map.showJunction($('juncMap'), { lat: step.lat, lng: step.lng }, decodePolyline(bundle.polyline));
}

function showAlert(a: TurnAlert, maneuver?: string) {
  shownStepIdx = a.stepIndex;
  $('hudArrow').textContent = (maneuver && ARROWS[maneuver]) || (a.lane.includes('LEFT') ? '↰' : a.lane.includes('RIGHT') ? '↱' : '↑');
  $('hudDist').textContent = roundDist(a.distanceMeters);
  $('hudInstr').textContent = a.instruction;
  $('hudLm').hidden = !a.landmark;
  if (a.landmark) $('hudLm').textContent = `📍 ${a.landmark}`;
  $('hudBadge').hidden = !a.isHighRisk;
  $('hudBanner').hidden = true;
  showLanes(a.lane);
  updateJunctionInset(a.stepIndex);
  voice.speak(a.instruction, a.priority);
}

function updatePerf() {
  const el = $('perf');
  el.hidden = $('sim').hidden && !lastTel;
  el.textContent = `WS ${ws.online ? ws.wsMs + 'ms' : 'OFFLINE'} | ${lastTel || 'mock'}`;
}

async function acquireWake() {
  try { if ('wakeLock' in navigator) wakeLock = await navigator.wakeLock.request('screen'); } catch { /* unsupported */ }
}
function releaseWake() { wakeLock?.release().catch(() => {}); wakeLock = null; }

function stopNav(to: 'plan' | 'arrived' = 'plan') {
  sim.stop();
  if (watchId !== null) { navigator.geolocation.clearWatch(watchId); watchId = null; }
  voice.stop();
  releaseWake();
  if (to === 'plan') {
    bundle = null; localEng = null; shownStepIdx = -1;
    map.setTurns([]);
    $('juncWrap').hidden = true;
    $('hudProg').hidden = true;
    try { sessionStorage.removeItem('nav.bundle'); } catch { /* ignore */ }
  }
  setPhase(to);
}

function onGpsFix(fix: GpsFix) {
  if (!bundle || !localEng) return;
  const evs = localEng.update(fix);
  const p = localEng.progress;
  const nxt = localEng.steps[p.stepIndex];
  const zoom = p.distToNext < 400 ? 17 : 16;
  map.setUser(fix, fix.heading, follow, zoom, true);
  $('hudDist').textContent = roundDist(p.distToNext);
  $('hudRoad').textContent = nxt?.roadName || 'Ikuti jalur';
  const prog = $('hudProg');
  if (p.distToNext > 0 && p.distToNext <= 150) {
    prog.hidden = false;
    $('hudProgBar').style.width = `${Math.min(100, Math.round(((150 - p.distToNext) / 150) * 100))}%`;
  } else {
    prog.hidden = true;
  }
  if (nxt) {
    $('hudArrow').textContent = ARROWS[nxt.maneuver] ?? '↑';
    showLanes(nxt.lane);
    if (shownStepIdx !== nxt.index) {
      shownStepIdx = nxt.index;
      $('hudInstr').textContent = nxt.prep300;
      $('hudLm').hidden = !nxt.landmark;
      if (nxt.landmark) $('hudLm').textContent = `📍 ${nxt.landmark}`;
      $('hudBadge').hidden = !nxt.isHighRisk;
      updateJunctionInset(nxt.index);
    }
  }
  const remMin = Math.max(1, Math.round((p.remaining / bundle.distanceMeters) * (bundle.durationSec / 60)));
  const etaDt = new Date(Date.now() + remMin * 60_000);
  const etaStr = `${String(etaDt.getHours()).padStart(2, '0')}:${String(etaDt.getMinutes()).padStart(2, '0')}`;
  const spdKmh = Math.round((fix.speedMps || 0) * 3.6);
  const pct = Math.min(100, Math.max(0, Math.round(((bundle.distanceMeters - p.remaining) / Math.max(1, bundle.distanceMeters)) * 100)));
  $('navEta').innerHTML = `<div class="eta-row"><div><b>${etaStr}</b><small>tiba</small></div><div><b>${remMin} mnt</b><small>sisa</small></div><div><b>${roundDist(p.remaining)}</b><small>jarak</small></div><div class="eta-spd"><b>${spdKmh}</b><small>km/j</small></div></div><div class="eta-bar"><span style="width:${pct}%"></span></div>`;

  // Adaptive polling: throttle WS sends on straight stretches (>500m from turn)
  const interval = p.distToNext > 500 && p.offMeters < 20 ? 3000 : 1000;
  const now = Date.now();
  if (ws.online && now - lastGpsSent >= interval) {
    lastGpsSent = now;
    ws.send({ type: 'gps:update', payload: { sessionId, ...fix } });
  }
  // Offline local fallback: speak from local Geo-Engine when WS is down
  if (!ws.online) {
    for (const ev of evs) {
      if (ev.type === 'turn') showAlert(alertFromEvent(ev), ev.step.maneuver);
      else if (ev.type === 'confirmed') {
        const c = confirmedText(ev.roadName, ev.nextDistMeters);
        $('hudBanner').hidden = false; $('hudBanner').textContent = c.banner;
        voice.speak(c.spoken, 'NORMAL');
      } else if (ev.type === 'off_route') {
        $('hudBanner').hidden = false; $('hudBanner').textContent = '⚠ Keluar jalur (offline)';
        voice.speak(WRONG_TURN_OFFLINE, 'CRITICAL');
      } else if (ev.type === 'arrived') {
        const txt = arrivedText(bundle.destinationName);
        $('arrTitle').textContent = txt;
        voice.speak(txt, 'CRITICAL');
        stopNav('arrived');
      }
    }
  }
}

async function inspectTurn(i: number) {
  const s = bundle?.steps[i];
  if (!s) return;
  follow = false;
  $('recenter').hidden = false;
  updateJunctionInset(i);
  const title = `${i + 1}. ${maneuverPhrase(s.maneuver)}${s.roadName ? ' ke ' + s.roadName : ''}`;
  const sv = `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${s.lat},${s.lng}`;
  map.focusTurn(i, `<b>${title}</b><br><small>${s.landmark ? '📍 ' + s.landmark : 'Mencari patokan sekitar...'}</small><br><a href="${sv}" target="_blank" rel="noopener">📷 Lihat Street View</a>`);
  const poly = bundle ? decodePolyline(bundle.polyline) : [];
  const prev = poly[Math.max(0, s.polyIdx - 1)], cur = poly[s.polyIdx];
  const h = prev && cur && (prev.lat !== cur.lat || prev.lng !== cur.lng) ? bearing(prev, cur) : undefined;
  const info = await getTurnInfo(s.lat, s.lng, h);
  const lms = info.landmarks.length ? info.landmarks : (s.landmark ? [s.landmark] : []);
  const lmHtml = lms.length ? `📍 <b>Patokan:</b><br>• ${lms.join('<br>• ')}` : `📍 Persimpangan ${s.roadName || 'utama'}`;
  const imgHtml = info.photoUrl ? `<br><img src="${info.photoUrl}" style="width:100%;max-height:110px;object-fit:cover;border-radius:8px;margin-top:6px" alt="Foto sekitar" />` : '';
  map.focusTurn(i, `<div style="max-width:230px;white-space:normal"><b>${title}</b><br><small>${lmHtml}</small>${imgHtml}<br><a href="${sv}" target="_blank" rel="noopener">📷 Buka Foto Jalan (Street View)</a></div>`);
}

function applyBundleView(b: NavigationBundle) {
  bundle = b;
  localEng = new NavEngine(b);
  shownStepIdx = -1;
  try { sessionStorage.setItem('nav.bundle', JSON.stringify({ sessionId, b })); } catch { /* ignore */ }
  const pts = decodePolyline(b.polyline);
  map.setActive(pts);
  map.setTurns(b.steps.map((s, i) => ({
    lat: s.lat, lng: s.lng, num: i + 1, isHighRisk: s.isHighRisk,
    label: `${i + 1}. ${maneuverPhrase(s.maneuver)}${s.roadName ? ' ke ' + s.roadName : ''}${s.landmark ? ' (📍 ' + s.landmark + ')' : ''}`,
    onClick: () => void inspectTurn(i),
  })));
  const ul = $('turnList');
  ul.innerHTML = '';
  b.steps.forEach((s, i) => {
    const li = document.createElement('li');
    li.style.cursor = 'pointer';
    li.textContent = `${i + 1}. ${maneuverPhrase(s.maneuver)}${s.roadName ? ' → ' + s.roadName : ''}${s.landmark ? ' · 📍 ' + s.landmark : ''}`;
    li.onclick = () => void inspectTurn(i);
    ul.appendChild(li);
  });
  sim.load(b.polyline);
  return pts;
}

function startBundle(b: NavigationBundle) {
  const pts = applyBundleView(b);
  const curOpt = routes.find((r) => r.id === b.routeId);
  const fastest = [...routes].sort((a, z) => a.durationMin - z.durationMin)[0];
  const btnFast = $('btnFaster') as HTMLButtonElement;
  if (curOpt && fastest && fastest.id !== curOpt.id && curOpt.durationMin - fastest.durationMin >= 2) {
    btnFast.hidden = false;
    btnFast.textContent = `⚡ Pindah ke Jalur Tercepat (-${curOpt.durationMin - fastest.durationMin} mnt)`;
    btnFast.onclick = () => { btnFast.hidden = true; ws.send({ type: 'route:select', payload: { sessionId, routeId: fastest.id } }); };
  } else {
    btnFast.hidden = true;
  }
  map.fit(pts);
  follow = true;
  setPhase('nav');
  acquireWake();
  if (b.steps[0]) showAlert(alertFromEvent({ stepIndex: 0, stage: 'PREP', distanceMeters: b.steps[0].distanceMeters, step: b.steps[0] }), b.steps[0].maneuver);

  if (navigator.geolocation && watchId === null) {
    const fin = (v: number | null) => (v !== null && Number.isFinite(v) ? v : 0);
    watchId = navigator.geolocation.watchPosition(
      (pos) => !sim.running && onGpsFix({
        lat: pos.coords.latitude, lng: pos.coords.longitude,
        speedMps: fin(pos.coords.speed), heading: fin(pos.coords.heading), accuracy: fin(pos.coords.accuracy),
      }),
      () => {},
      { enableHighAccuracy: true, maximumAge: 1000 },
    );
  }
}

ws.onStatus = (online) => {
  const c = $('chipNet');
  c.textContent = online ? '● Online' : '⚠ Offline lokal';
  c.classList.toggle('off', !online);
  if (online && sessionId && bundle && localEng && phase === 'nav') {
    ws.send({ type: 'session:resume', payload: { sessionId, activeRouteId: bundle.routeId, stepIndex: localEng.stepIdx } });
  }
  updatePerf();
};

ws.onMessage = (m: ServerMsg) => {
  switch (m.type) {
    case 'route:options': {
      const btn = $('btnFind') as HTMLButtonElement;
      btn.disabled = false; btn.textContent = 'Cari Rute';
      sessionId = m.payload.sessionId;
      routes = m.payload.routes;
      selectedId = m.payload.recommendedId;
      const t = m.payload.telemetry;
      lastTel = `${t.provider}${t.cached ? '(cache)' : ''} ${t.aiMs}ms ${t.tokens}tok`;
      renderRoutes();
      map.drawRoutes(routes.map((r) => ({
        id: r.id, pts: decodePolyline(r.polyline), label: `${r.badge} · ${r.durationMin}m`,
      })), selectedId);
      const pts = decodePolyline(routes[0].polyline);
      map.fit(pts);
      const best = routes.find((r) => r.id === selectedId) ?? routes[0];
      appendMsg('ai', `Ketemu ${routes.length} rute! Rekomendasi: ${best.badge} (${best.durationMin} mnt, ${best.distanceKm} km, skor ${best.antiNyasarScore}).`);
      setPhase('routes');
      updatePerf();
      break;
    }
    case 'nav:bundle': startBundle(m.payload.bundle); break;
    case 'nav:turn_alert': showAlert(m.payload, localEng?.steps[m.payload.stepIndex]?.maneuver); break;
    case 'nav:wrong_turn': {
      $('hudBanner').hidden = false;
      $('hudBanner').textContent = m.payload.banner;
      voice.speak(m.payload.spoken, 'CRITICAL');
      if (m.payload.status === 'RECOVERED' && m.payload.newBundle) {
        const nb = m.payload.newBundle;
        applyBundleView(nb);
        if (nb.steps[0]) showAlert(alertFromEvent({ stepIndex: 0, stage: 'PREP', distanceMeters: nb.steps[0].distanceMeters, step: nb.steps[0] }), nb.steps[0].maneuver);
        $('hudBanner').hidden = false;
        $('hudBanner').textContent = m.payload.banner;
      }
      break;
    }
    case 'nav:clarify_reply': {
      $('hudBanner').hidden = false;
      $('hudBanner').textContent = m.payload.banner;
      voice.speak(m.payload.spoken, 'CRITICAL');
      break;
    }
    case 'nav:confirmed': {
      $('hudBanner').hidden = false;
      $('hudBanner').textContent = m.payload.banner;
      voice.speak(m.payload.spoken, 'NORMAL');
      break;
    }
    case 'nav:arrived': {
      $('arrTitle').textContent = m.payload.spoken;
      voice.speak(m.payload.spoken, 'CRITICAL');
      stopNav('arrived');
      break;
    }
    case 'error': {
      const btn = $('btnFind') as HTMLButtonElement;
      btn.disabled = false; btn.textContent = 'Cari Rute';
      $('hudBanner').hidden = false;
      $('hudBanner').textContent = m.payload.message;
      if (phase !== 'nav') appendMsg('ai', `⚠ ${m.payload.message}`);
      break;
    }
  }
};

async function init() {
  if ('serviceWorker' in navigator && import.meta.env.PROD) navigator.serviceWorker.register('/sw.js').catch(() => {});
  applyTheme(store.prefs().theme);
  document.body.dataset.phase = 'plan';

  if (location.protocol !== 'https:' && location.hostname !== 'localhost' && location.hostname !== '127.0.0.1') {
    $('hint').hidden = false;
    $('hint').textContent = '⚠ GPS HP butuh HTTPS. Buka lewat tunnel HTTPS atau pakai Simulator 🧪.';
  }

  ws.connect();
  await getConfig();
  const inOrigin = $('inOrigin') as HTMLInputElement;
  const inDest = $('inDest') as HTMLInputElement;
  let activeField: 'origin' | 'dest' = 'dest';
  inOrigin.addEventListener('focus', () => { activeField = 'origin'; });
  inDest.addEventListener('focus', () => { activeField = 'dest'; });

  map = createMap();
  await map.init($('map'), DEFAULT_POS, (p) => {
    if (phase !== 'plan') return;
    const lbl = `${p.lat.toFixed(5)}, ${p.lng.toFixed(5)}`;
    if (activeField === 'origin') {
      origin = p; originPicked = true; inOrigin.value = 'Memuat nama lokasi...';
      map.setUser(origin, 0, false);
      reverseGeocode(p.lat, p.lng).then((name) => { inOrigin.value = name || lbl; });
    } else {
      dest = p; destName = lbl; destPicked = true; inDest.value = 'Memuat nama lokasi...';
      reverseGeocode(p.lat, p.lng).then((name) => { destName = name || lbl; inDest.value = destName; });
    }
  }, () => { follow = false; if (phase === 'nav') $('recenter').hidden = false; });

  renderFavs();

  // Wire autocomplete + Google Maps link paste for BOTH Dari (origin) and Ke (dest)
  let originPicked = true;
  let destPicked = false;

  function wirePlaceInput(input: HTMLInputElement, onPick: (hit: { label: string; lat: number; lng: number }) => void, onEdit: () => void) {
    let timer: ReturnType<typeof setTimeout>;
    let ctl: AbortController | undefined;
    input.oninput = () => {
      onEdit();
      const v = input.value.trim();
      clearTimeout(timer);
      if (/https?:\/\/|^-?\d+\.\d+\s*,\s*-?\d+\.\d+$/.test(v)) {
        resolveUrl(v).then((hit) => { if (hit) { input.value = hit.label; onPick(hit); $('suggest').innerHTML = ''; } });
        return;
      }
      if (v.length < 2) { $('suggest').innerHTML = ''; return; }
      timer = setTimeout(async () => {
        ctl?.abort(); ctl = new AbortController();
        const hits = await searchPlaces(v, ctl.signal);
        const ul = $('suggest'); ul.innerHTML = '';
        hits.forEach((h) => {
          const li = document.createElement('li'); li.textContent = h.label;
          li.onclick = () => { input.value = h.label; onPick(h); ul.innerHTML = ''; };
          ul.appendChild(li);
        });
      }, 300);
    };
  }

  wirePlaceInput(
    inOrigin,
    (h) => { origin = { lat: h.lat, lng: h.lng }; originPicked = true; map.setUser(origin, 0, true, 14); },
    () => { originPicked = false; },
  );
  wirePlaceInput(
    inDest,
    (h) => { dest = { lat: h.lat, lng: h.lng }; destName = h.label; destPicked = true; },
    () => { destPicked = false; dest = null; },
  );

  $('btnLoc').onclick = () => {
    if (!navigator.geolocation) return;
    inOrigin.value = 'Mencari lokasi...';
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        origin = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        originPicked = true;
        const acc = Math.round(pos.coords.accuracy);
        inOrigin.value = acc > 500 ? `Lokasi perkiraan (±${Math.round(acc / 1000)}km)` : `Lokasi saya ✓ (±${acc}m)`;
        if (acc > 500) {
          $('hint').hidden = false;
          $('hint').textContent = `ℹ Browser laptop tidak punya GPS (akurasi ±${Math.round(acc / 1000)} km). Ketik alamat di "Dari", tempel link Maps, atau klik kolom "Dari" lalu klik titikmu di peta.`;
        } else {
          $('hint').hidden = true;
        }
        map.setUser(origin, 0, true, 15);
      },
      () => {
        inOrigin.value = '';
        $('hint').hidden = false;
        $('hint').textContent = '⚠ Gagal membaca lokasi browser. Ketik alamat di "Dari" atau klik peta.';
      },
      { enableHighAccuracy: true, timeout: 8000, maximumAge: 0 },
    );
  };

  $('btnFav').onclick = () => {
    if (!dest) return;
    const name = prompt('Nama favorit (mis. Rumah / Kantor):');
    if (name) { store.addFav({ name, lat: dest.lat, lng: dest.lng, label: destName || name }); renderFavs(); }
  };

  $('vehicle').querySelectorAll('button').forEach((b) => {
    b.classList.toggle('on', b.getAttribute('data-v') === vehicle);
    b.addEventListener('click', () => {
      vehicle = b.getAttribute('data-v') as Vehicle;
      store.savePrefs({ vehicle });
      $('vehicle').querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
      updateTripPill();
    });
  });

  const prefEl = $('pref') as HTMLSelectElement;
  prefEl.value = pref;
  prefEl.onchange = () => { pref = prefEl.value as Pref; store.savePrefs({ pref }); updateTripPill(); };

  function syncControls() {
    $('vehicle').querySelectorAll('button').forEach((x) => x.classList.toggle('on', x.getAttribute('data-v') === vehicle));
    prefEl.value = pref;
    updateTripPill();
  }

  function renderAgentChips(chips: string[]) {
    const box = $('agentChips');
    box.innerHTML = '';
    chips.forEach((c) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = c;
      b.onclick = () => {
        if (c.toLowerCase().includes('lokasi saya')) { $('btnLoc').click(); return; }
        if (c.includes('Mode Manual')) { if ($('manualBox').hidden) $('btnManual').click(); return; }
        const m = c.match(/^🔍 Cari "(.+)"$/);
        void handleAgentSend(m ? m[1] : c);
      };
      box.appendChild(b);
    });
  }

  const cleanIdQuery = (q: string) =>
    q.replace(/[?!.,]/g, ' ')
      .replace(/\b(w|gw|gue|aku|sy|saya|mau|pengen|pingin|bisa|gak|ga|ya|dong|aja|coba|tolong|cariin|anterin|tunjukin|dari|ke|menuju|perumahan|kota|arah|naik|pake|motor|mobil)\b/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim();

  async function findSuggestions(query: string): Promise<PlaceHit[]> {
    const clean = cleanIdQuery(query);
    const tries = [...new Set([clean, query, ...clean.split(' ').filter((w) => w.length >= 4)].filter((s) => s.length >= 2))];
    const all: PlaceHit[] = [];
    const seen = new Set<string>();
    for (const t of tries.slice(0, 3)) {
      for (const h of await searchPlaces(t)) {
        if (!seen.has(h.label)) { seen.add(h.label); all.push(h); }
      }
      if (all.length >= 4) break;
    }
    if (!all.length) {
      for (const f of store.favs()) all.push({ label: f.label, lat: f.lat, lng: f.lng });
      for (const h of store.hist()) if (!all.some((x) => x.label === h.label)) all.push(h);
    }
    return all.slice(0, 5);
  }

  function planTo(label: string, pos: LatLng) {
    dest = pos; destName = label; inDest.value = label; destPicked = true;
    store.addHist({ label, lat: pos.lat, lng: pos.lng });
    setTab('chat');
    syncControls();
    appendMsg('user', `Ke: ${label}`);
    appendMsg('ai', `Siap! Cariin rute ke ${label}...`);
    if (!ws.send({ type: 'session:plan', payload: { origin, destination: dest, destinationName: destName, vehicle, pref } })) {
      appendMsg('ai', '⚠ Koneksi ke server terputus. Tunggu sebentar lalu coba lagi ya.');
    }
  }

  function appendRecommendations(recs: PlaceRecommendation[]) {
    const log = $('agentLog');
    const wrap = document.createElement('div');
    wrap.className = 'rec-list';
    recs.forEach((rec) => {
      const card = document.createElement('div');
      card.className = 'rec-card';
      const body = document.createElement('div');
      body.className = 'rec-body';
      const head = document.createElement('div');
      head.className = 'rec-head';
      const titleWrap = document.createElement('div');
      const title = document.createElement('b');
      title.textContent = rec.label;
      titleWrap.appendChild(title);
      if (rec.category) {
        const cat = document.createElement('div');
        cat.className = 'rec-cat';
        cat.textContent = rec.category;
        titleWrap.appendChild(cat);
      }
      const acts = document.createElement('div');
      acts.className = 'rec-actions';
      const go = document.createElement('button');
      go.type = 'button'; go.className = 'rec-act'; go.title = 'Rute ke sini'; go.textContent = '↱';
      go.onclick = () => planTo(rec.label, { lat: rec.lat, lng: rec.lng });
      const save = document.createElement('button');
      save.type = 'button'; save.className = 'rec-act'; save.title = 'Simpan favorit'; save.textContent = '🔖';
      save.onclick = () => {
        store.addFav({ name: rec.label, lat: rec.lat, lng: rec.lng, label: rec.address || rec.label });
        renderFavs();
        save.textContent = '✓';
      };
      acts.append(go, save);
      head.append(titleWrap, acts);
      body.appendChild(head);
      if (rec.photoUrl) {
        const img = document.createElement('img');
        img.className = 'rec-img'; img.src = rec.photoUrl; img.alt = rec.label; img.loading = 'lazy';
        body.appendChild(img);
      }
      if (rec.note) {
        const note = document.createElement('div');
        note.className = 'rec-note'; note.textContent = rec.note;
        body.appendChild(note);
      }
      if (rec.address) {
        const addr = document.createElement('div');
        addr.className = 'rec-addr'; addr.textContent = rec.address;
        body.appendChild(addr);
      }
      card.appendChild(body);
      wrap.appendChild(card);
    });
    log.appendChild(wrap);
    log.scrollTop = log.scrollHeight;
  }

  function setTab(tab: 'chat' | 'saved' | 'recents' | 'manual') {
    $('tabChat').classList.toggle('on', tab === 'chat');
    $('tabSaved').classList.toggle('on', tab === 'saved');
    $('tabRecents').classList.toggle('on', tab === 'recents');
    $('btnManual').classList.toggle('on', tab === 'manual');
    const isList = tab === 'saved' || tab === 'recents';
    $('savedBox').hidden = !isList;
    $('manualBox').hidden = tab !== 'manual';
    $('agentLog').hidden = tab !== 'chat';
    $('agentChips').hidden = tab !== 'chat';
    $('agentForm').hidden = tab !== 'chat';
    if (isList) {
      const box = $('savedBox');
      box.innerHTML = '';
      const items = tab === 'saved'
        ? store.favs().map((f) => ({ title: f.name, sub: f.label, lat: f.lat, lng: f.lng }))
        : store.hist().map((h) => ({ title: h.label.split(',')[0], sub: h.label, lat: h.lat, lng: h.lng }));
      if (!items.length) {
        box.innerHTML = `<div class="msg ai">${tab === 'saved' ? 'Belum ada tempat tersimpan. Klik 🔖 di kartu tempat untuk menyimpan.' : 'Belum ada riwayat pencarian.'}</div>`;
        return;
      }
      items.forEach((it) => {
        const row = document.createElement('div');
        row.className = 'saved-item';
        const txt = document.createElement('div');
        txt.innerHTML = `<b>${it.title}</b><small>${it.sub}</small>`;
        const go = document.createElement('button');
        go.type = 'button'; go.className = 'rec-act'; go.textContent = '↱'; go.title = 'Rute ke sini';
        go.onclick = () => planTo(it.title, { lat: it.lat, lng: it.lng });
        row.append(txt, go);
        box.appendChild(row);
      });
    }
  }

  function appendPlaceSuggestions(hits: PlaceHit[], target: 'origin' | 'dest', autoPlan: boolean) {
    const box = $('agentChips');
    box.innerHTML = '';
    hits.forEach((h) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'place-pick';
      b.textContent = `📍 ${h.label}`;
      b.style.borderColor = 'var(--pri)';
      b.onclick = () => {
        if (target === 'origin') {
          origin = { lat: h.lat, lng: h.lng }; inOrigin.value = h.label; originPicked = true;
          map.setUser(origin, 0, true, 14);
          appendMsg('user', `Dari: ${h.label}`);
        } else {
          dest = { lat: h.lat, lng: h.lng }; destName = h.label; inDest.value = h.label; destPicked = true;
          store.addHist({ label: destName, lat: dest.lat, lng: dest.lng });
          appendMsg('user', `Ke: ${h.label}`);
        }
        box.innerHTML = '';
        syncControls();
        if (autoPlan && dest) {
          appendMsg('ai', `Siap! Cariin rute ke ${destName}...`);
          if (!ws.send({ type: 'session:plan', payload: { origin, destination: dest, destinationName: destName, vehicle, pref } })) {
            appendMsg('ai', '⚠ Koneksi ke server terputus. Tunggu sebentar lalu coba lagi ya.');
          }
        }
      };
      box.appendChild(b);
    });
  }

  async function handleAgentSend(text: string) {
    const msg = text.trim();
    if (!msg) return;
    appendMsg('user', msg);
    agentHistory.push({ role: 'user', text: msg });
    const typing = appendMsg('ai', 'Sedang mikir...', 'typing');
    const res = await agentChat({
      message: msg,
      context: {
        originLabel: inOrigin.value.trim() || 'Lokasi saya',
        destLabel: destName || undefined,
        vehicle,
        pref,
        phase,
        routes: routes.map((r) => ({
          id: r.id, badge: r.badge, durationMin: r.durationMin, distanceKm: r.distanceKm,
          antiNyasarScore: r.antiNyasarScore, mainRoads: r.mainRoads.slice(0, 3),
        })),
        selectedRouteId: selectedId || undefined,
      },
      history: agentHistory.slice(-4),
    });
    typing.remove();

    if (!res) {
      appendMsg('ai', 'Koneksi ke agen lagi gangguan, coba ketik ulang atau pakai mode ⚙ Manual ya.');
      return;
    }

    if (res.vehicle) { vehicle = res.vehicle; store.savePrefs({ vehicle }); }
    if (res.pref) { pref = res.pref; store.savePrefs({ pref }); }

    if (res.originQuery) {
      const hit = await resolveTyped(res.originQuery);
      if (hit) {
        origin = { lat: hit.lat, lng: hit.lng };
        inOrigin.value = hit.label;
        originPicked = true;
        map.setUser(origin, 0, true, 14);
      } else {
        const sugs = await findSuggestions(res.originQuery);
        if (sugs.length) {
          appendMsg('ai', `Lokasi asal "${res.originQuery}" belum ketemu persis. Pilih salah satu di bawah ya:`);
          appendPlaceSuggestions(sugs, 'origin', false);
        }
      }
    }
    if (res.destQuery) {
      const hit = await resolveTyped(res.destQuery);
      if (hit) {
        dest = { lat: hit.lat, lng: hit.lng };
        destName = hit.label;
        inDest.value = hit.label;
        destPicked = true;
        store.addHist({ label: destName, lat: dest.lat, lng: dest.lng });
      } else {
        const sugs = await findSuggestions(res.destQuery);
        if (sugs.length) {
          appendMsg('ai', `Alamat "${res.destQuery}" belum ketemu persis. Maksud kamu salah satu dari ini? Klik untuk langsung pilih:`);
          appendPlaceSuggestions(sugs, 'dest', true);
          syncControls();
          return;
        }
        appendMsg('ai', `Hmm, "${res.destQuery}" belum ketemu di peta. Coba tambah nama kota, klik Mode Manual, atau tempel link Google Maps ya.`);
        const kw = cleanIdQuery(res.destQuery).split(' ').filter((w) => w.length >= 3).pop();
        const chips = [...(kw && kw.toLowerCase() !== res.destQuery.toLowerCase() ? [`🔍 Cari "${kw}"`] : []), '⚙ Mode Manual', '📍 Pakai lokasi saya'];
        renderAgentChips(chips);
        syncControls();
        return;
      }
    }

    let via: LatLng | undefined;
    let viaName: string | undefined;
    if (res.viaQuery) {
      const hit = await resolveTyped(res.viaQuery);
      if (hit) { via = { lat: hit.lat, lng: hit.lng }; viaName = hit.label.split(',')[0]; }
    }

    syncControls();
    appendMsg('ai', res.reply);
    if (res.recommendations?.length) appendRecommendations(res.recommendations);
    agentHistory.push({ role: 'assistant', text: res.reply });
    if (agentHistory.length > 6) agentHistory.splice(0, agentHistory.length - 6);
    if (res.quickReplies?.length && !$('agentChips').querySelector('.place-pick')) renderAgentChips(res.quickReplies);

    if (res.intent === 'SELECT_ROUTE' && res.selectRouteId && routes.some((r) => r.id === res.selectRouteId)) {
      selectedId = res.selectRouteId;
      renderRoutes();
      map.drawRoutes(routes.map((x) => ({
        id: x.id, pts: decodePolyline(x.polyline), label: `${x.badge} · ${x.durationMin}m`,
      })), selectedId);
    }
    if (res.intent === 'START_NAV' && phase === 'routes') {
      $('btnStart').click();
      return;
    }
    if ((res.shouldPlan || ((res.vehicle || res.pref || via) && res.intent === 'UPDATE_PREF')) && dest) {
      if (!ws.send({ type: 'session:plan', payload: { origin, destination: dest, destinationName: destName, via, viaName, vehicle, pref } })) {
        appendMsg('ai', '⚠ Koneksi ke server terputus. Tunggu sebentar lalu coba lagi ya.');
      }
    }
  }

  function toggleMin(min?: boolean) {
    const next = min ?? !$('sheet').classList.contains('min');
    $('sheet').classList.toggle('min', next);
    document.body.classList.toggle('panel-min', next);
  }
  $('btnMin').onclick = () => toggleMin(true);
  $('tabChat').onclick = () => { const wasMin = $('sheet').classList.contains('min'); if (!wasMin && $('tabChat').classList.contains('on')) toggleMin(true); else { toggleMin(false); setTab('chat'); } };
  $('tabSaved').onclick = () => { toggleMin(false); setTab('saved'); };
  $('tabRecents').onclick = () => { toggleMin(false); setTab('recents'); };
  $('btnManual').onclick = () => { toggleMin(false); setTab($('manualBox').hidden ? 'manual' : 'chat'); };
  $('btnNewChat').onclick = () => {
    $('agentLog').innerHTML = '';
    agentHistory.length = 0;
    setTab('chat');
    appendMsg('ai', 'Halo! Aku Ask Maps co-pilot. Mau ke mana atau cari rekomendasi tempat di mana?');
    renderAgentChips(['🏍 Ke Kemang naik motor', '🚗 Ke Monas naik mobil', '📍 Pakai lokasi saya']);
  };

  const agentInp = $('agentInput') as HTMLInputElement;
  const agentSug = $('agentSuggest');
  let acTimer: ReturnType<typeof setTimeout> | undefined;
  let acCtl: AbortController | undefined;

  function hideAgentSuggest() { agentSug.hidden = true; agentSug.innerHTML = ''; }

  function showAgentSuggest(hits: PlaceHit[]) {
    if (!hits.length) { hideAgentSuggest(); return; }
    agentSug.innerHTML = '';
    hits.forEach((h) => {
      const li = document.createElement('li');
      const [main, ...rest] = h.label.split(',');
      const pin = document.createElement('span');
      pin.textContent = '📍';
      const txt = document.createElement('span');
      const b = document.createElement('b');
      b.textContent = main.trim();
      txt.appendChild(b);
      if (rest.length) {
        const sub = document.createElement('span');
        sub.className = 'ac-sub';
        sub.textContent = rest.join(',').trim();
        txt.appendChild(sub);
      }
      li.append(pin, txt);
      li.onclick = () => {
        dest = { lat: h.lat, lng: h.lng }; destName = h.label; inDest.value = h.label; destPicked = true;
        store.addHist({ label: destName, lat: dest.lat, lng: dest.lng });
        agentInp.value = '';
        hideAgentSuggest();
        syncControls();
        appendMsg('user', `Ke: ${h.label}`);
        appendMsg('ai', `Siap! Cariin rute ke ${destName}...`);
        ws.send({ type: 'session:plan', payload: { origin, destination: dest, destinationName: destName, vehicle, pref } });
      };
      agentSug.appendChild(li);
    });
    agentSug.hidden = false;
  }

  function localPlaceHits(q: string): PlaceHit[] {
    const low = q.toLowerCase();
    const seen = new Set<string>();
    const out: PlaceHit[] = [];
    for (const it of [...store.favs().map((f) => ({ label: f.label || f.name, lat: f.lat, lng: f.lng })), ...store.hist()]) {
      if (seen.has(it.label)) continue;
      if (!low || it.label.toLowerCase().includes(low)) { seen.add(it.label); out.push(it); }
      if (out.length >= 4) break;
    }
    return out;
  }

  function triggerAgentAutocomplete() {
    clearTimeout(acTimer);
    acCtl?.abort();
    if (phase !== 'plan') { hideAgentSuggest(); return; }
    const raw = agentInp.value.trim();
    if (/https?:\/\/|^-?\d+\.\d+/.test(raw)) { hideAgentSuggest(); return; }
    const q = cleanIdQuery(raw);
    const local = localPlaceHits(q);
    if (local.length) showAgentSuggest(local);
    else if (q.length < 2) hideAgentSuggest();
    if (q.length < 2) return;
    if (!local.length) {
      agentSug.innerHTML = `<li style="color:var(--mut);cursor:default">🔍 Mencari "${q}"...</li>`;
      agentSug.hidden = false;
    }
    acTimer = setTimeout(async () => {
      acCtl = new AbortController();
      const hits = await searchPlaces(q, acCtl.signal);
      if (agentInp.value.trim() !== raw) return;
      const merged = [...local];
      for (const h of hits) if (!merged.some((m) => m.label === h.label)) merged.push(h);
      if (merged.length) showAgentSuggest(merged.slice(0, 5));
      else {
        agentSug.innerHTML = `<li style="color:var(--mut);cursor:default">Tidak ada hasil untuk "${q}" — cek ejaan atau tambah nama kota</li>`;
        agentSug.hidden = false;
      }
    }, 200);
  }

  agentInp.onfocus = triggerAgentAutocomplete;
  agentInp.oninput = triggerAgentAutocomplete;
  agentInp.onkeydown = (e) => { if (e.key === 'Escape') hideAgentSuggest(); };

  $('agentForm').onsubmit = (e) => {
    e.preventDefault();
    clearTimeout(acTimer);
    acCtl?.abort();
    hideAgentSuggest();
    const v = agentInp.value;
    agentInp.value = '';
    void handleAgentSend(v);
  };

  const SR = (window as unknown as { SpeechRecognition?: new () => any; webkitSpeechRecognition?: new () => any }).SpeechRecognition
    || (window as unknown as { webkitSpeechRecognition?: new () => any }).webkitSpeechRecognition;
  if (SR) {
    const mic = $('btnMic');
    mic.hidden = false;
    mic.onclick = () => {
      const rec = new SR();
      rec.lang = 'id-ID';
      rec.interimResults = false;
      mic.classList.add('rec');
      rec.onresult = (ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => {
        const txt = ev.results[0]?.[0]?.transcript;
        if (txt) void handleAgentSend(txt);
      };
      rec.onend = () => mic.classList.remove('rec');
      rec.onerror = () => mic.classList.remove('rec');
      rec.start();
    };
  }

  updateTripPill();
  appendMsg('ai', 'Halo! Aku co-pilot navigasimu. Mau ke mana hari ini? Ketik aja tujuannya atau tempel link Google Maps.');
  renderAgentChips(['🏍 Ke Kemang naik motor', '🚗 Ke Monas naik mobil', '📍 Pakai lokasi saya']);

  async function resolveTyped(text: string): Promise<{ label: string; lat: number; lng: number } | null> {
    if (/https?:\/\/|^-?\d+\.\d+\s*,\s*-?\d+\.\d+$/.test(text)) return resolveUrl(text);
    const hits = await searchPlaces(text);
    return hits[0] ?? null;
  }

  $('btnFind').onclick = async () => {
    const btn = $('btnFind') as HTMLButtonElement;
    btn.disabled = true;
    btn.textContent = 'Mencari rute...';
    $('suggest').innerHTML = '';
    try {
      const oText = inOrigin.value.trim();
      if (!originPicked && oText && !oText.startsWith('Lokasi saya')) {
        const hit = await resolveTyped(oText);
        if (!hit) { alert(`Lokasi asal "${oText}" tidak ditemukan.`); return; }
        origin = { lat: hit.lat, lng: hit.lng };
        inOrigin.value = hit.label;
        originPicked = true;
      }
      const dText = inDest.value.trim();
      if (!destPicked && dText) {
        const hit = await resolveTyped(dText);
        if (!hit) { alert(`Tujuan "${dText}" tidak ditemukan. Coba tambah nama kota atau tempel link Google Maps.`); return; }
        dest = { lat: hit.lat, lng: hit.lng };
        destName = hit.label;
        inDest.value = hit.label;
        destPicked = true;
      }
      if (!dest) {
        dest = { lat: -6.2766, lng: 106.8138 };
        destName = 'Kemang, Jakarta Selatan';
        inDest.value = destName;
      }
      store.addHist({ label: destName || 'Tujuan', lat: dest.lat, lng: dest.lng });
      if (!ws.send({ type: 'session:plan', payload: { origin, destination: dest, destinationName: destName, vehicle, pref } })) {
        btn.disabled = false; btn.textContent = 'Cari Rute';
        alert('Koneksi ke server terputus. Tunggu sebentar lalu coba lagi.');
      }
    } catch {
      btn.disabled = false; btn.textContent = 'Cari Rute';
    }
  };

  $('btnStart').onclick = () => {
    voice.unlock();
    ws.send({ type: 'route:select', payload: { sessionId, routeId: selectedId } });
  };
  $('btnBack').onclick = () => setPhase('plan');
  $('btnStop').onclick = () => stopNav('plan');
  $('btnDone').onclick = () => setPhase('plan');
  $('btnMute').onclick = () => { voice.muted = !voice.muted; $('btnMute').textContent = voice.muted ? '🔇' : '🔊'; };
  $('btnClarify').onclick = () => {
    if (ws.online) ws.send({ type: 'nav:clarify', payload: { sessionId, lat: origin.lat, lng: origin.lng } });
    else if (localEng) {
      const c = clarifyText(localEng.steps[localEng.stepIdx], localEng.progress.distToNext);
      $('hudBanner').hidden = false; $('hudBanner').textContent = c.banner; voice.speak(c.spoken, 'CRITICAL');
    }
  };
  $('btnAvoid').onclick = () => {
    if (!ws.online) { $('hudBanner').hidden = false; $('hudBanner').textContent = '⚠ Butuh koneksi untuk cari jalur alternatif'; return; }
    const pos = localEng ? localEng.poly[Math.min(localEng.poly.length - 1, Math.max(0, Math.floor(localEng.progress.along / 15)))] : origin;
    ws.send({ type: 'nav:avoid_ahead', payload: { sessionId, lat: pos.lat, lng: pos.lng } });
  };
  $('recenter').onclick = () => { follow = true; $('recenter').hidden = true; };
  $('chipTheme').onclick = () => applyTheme(document.documentElement.dataset.t === 'night' ? 'day' : 'night');
  $('chipSim').onclick = () => { $('sim').hidden = !$('sim').hidden; updatePerf(); };
  $('simPlay').onclick = () => {
    if (sim.running) { sim.stop(); $('simPlay').textContent = '▶'; }
    else { sim.start(onGpsFix); $('simPlay').textContent = '⏸'; }
  };
  $('sim').querySelectorAll('[data-sp]').forEach((b) => b.addEventListener('click', () => {
    $('sim').querySelectorAll('[data-sp]').forEach((x) => x.classList.toggle('on', x === b));
    sim.setSpeed(Number(b.getAttribute('data-sp')), onGpsFix);
  }));
  $('simWrong').onclick = () => sim.triggerWrongTurn();
  $('simOffline').onclick = () => {
    const off = !ws.isForcedOffline;
    ws.forceOffline(off);
    $('simOffline').classList.toggle('on', off);
  };
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && phase === 'nav') acquireWake(); });
}

init();
