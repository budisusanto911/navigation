package id.nav.copilot

import android.app.Application
import android.content.Context
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json

enum class AppPhase { PLAN, ROUTES, NAV, ARRIVED }
enum class ThemeMode { AUTO, DAY, NIGHT }

@Serializable
data class SavedPlace(val name: String, val lat: Double, val lng: Double, val label: String)

data class NavUiState(
    val phase: AppPhase = AppPhase.PLAN,
    val online: Boolean = false,
    val pingMs: Long = 0L,
    val origin: LatLngDto = LatLngDto(-6.2447, 106.7993),
    val originLabel: String = "Lokasi saya",
    val destQuery: String = "",
    val dest: LatLngDto? = null,
    val destName: String = "",
    val suggestions: List<PlaceHit> = emptyList(),
    val favorites: List<SavedPlace> = emptyList(),
    val vehicle: Vehicle = Vehicle.MOTOR,
    val pref: Pref = Pref.ANTI_NYASAR,
    val routes: List<RouteOption> = emptyList(),
    val selectedRouteId: String = "",
    val telemetry: Telemetry? = null,
    val bundle: NavigationBundle? = null,
    val routePoints: List<LatLngDto> = emptyList(),
    val userFix: GpsFix? = null,
    val followCamera: Boolean = true,
    val distToNext: Int = 0,
    val remainingMin: Int = 0,
    val remainingKm: Double = 0.0,
    val currentRoad: String = "Ikuti jalur",
    val currentManeuver: String = "MERGE",
    val currentLane: LaneType = LaneType.CENTER,
    val instruction: String = "",
    val landmark: String? = null,
    val isHighRisk: Boolean = false,
    val banner: String? = null,
    val arrivedText: String = "Sudah sampai!",
    val muted: Boolean = false,
    val themeMode: ThemeMode = ThemeMode.AUTO,
)

class NavViewModel(app: Application) : AndroidViewModel(app) {
    private val prefs = app.getSharedPreferences("nav_prefs", Context.MODE_PRIVATE)
    private val json = Json { ignoreUnknownKeys = true }
    private val voice = VoiceQueue(app)

    private val _state = MutableStateFlow(NavUiState(favorites = loadFavorites()))
    val state: StateFlow<NavUiState> = _state.asStateFlow()

    private var sessionId = ""
    private var localEngine: NavEngine? = null
    private var searchJob: Job? = null
    private var lastGpsSent = 0L
    var onServiceNotify: ((String, String) -> Unit)? = null
    var onAdaptiveInterval: ((Double, Double) -> Unit)? = null

    private val ws = WsClient(BuildConfig.BACKEND_URL, BuildConfig.ACCESS_KEY) { ev ->
        handleWsEvent(ev)
    }

    init {
        ws.connect()
    }

    private fun handleWsEvent(ev: WsEvent) {
        when (ev) {
            is WsEvent.Status -> {
                _state.update { it.copy(online = ev.online, pingMs = if (ev.pingMs > 0) ev.pingMs else it.pingMs) }
                val b = _state.value.bundle
                val eng = localEngine
                if (ev.online && sessionId.isNotBlank() && b != null && eng != null && _state.value.phase == AppPhase.NAV) {
                    ws.sendResume(sessionId, b.routeId, eng.stepIdx)
                }
            }
            is WsEvent.RouteOptionsMsg -> {
                sessionId = ev.data.sessionId
                val rec = ev.data.recommendedId
                _state.update {
                    it.copy(
                        phase = AppPhase.ROUTES,
                        routes = ev.data.routes,
                        selectedRouteId = rec,
                        telemetry = ev.data.telemetry,
                        banner = null,
                    )
                }
            }
            is WsEvent.NavBundleMsg -> startBundle(ev.data.bundle)
            is WsEvent.TurnAlertMsg -> applyAlert(ev.data, localEngine?.steps?.getOrNull(ev.data.stepIndex)?.maneuver)
            is WsEvent.WrongTurnMsg -> {
                _state.update { it.copy(banner = ev.data.banner) }
                voice.speak(ev.data.spoken, Priority.CRITICAL)
                if (ev.data.status == "RECOVERED" && ev.data.newBundle != null) {
                    val nb = ev.data.newBundle
                    localEngine = NavEngine(nb)
                    _state.update { it.copy(bundle = nb, routePoints = GeoMath.decodePolyline(nb.polyline)) }
                }
            }
            is WsEvent.ClarifyReplyMsg -> {
                _state.update { it.copy(banner = ev.data.banner) }
                voice.speak(ev.data.spoken, Priority.CRITICAL)
            }
            is WsEvent.ConfirmedMsg -> {
                _state.update { it.copy(banner = ev.data.banner) }
                voice.speak(ev.data.spoken, Priority.NORMAL)
            }
            is WsEvent.ArrivedMsg -> {
                voice.speak(ev.data.spoken, Priority.CRITICAL)
                _state.update { it.copy(phase = AppPhase.ARRIVED, arrivedText = ev.data.spoken) }
            }
            is WsEvent.VoiceCueMsg -> voice.speak(ev.data.text, ev.data.priority)
            is WsEvent.ErrorMsg -> _state.update { it.copy(banner = ev.data.message) }
        }
    }

    private fun startBundle(b: NavigationBundle) {
        val eng = NavEngine(b)
        localEngine = eng
        val pts = GeoMath.decodePolyline(b.polyline)
        val first = b.steps.firstOrNull()
        _state.update {
            it.copy(
                phase = AppPhase.NAV,
                bundle = b,
                routePoints = pts,
                followCamera = true,
                banner = null,
                distToNext = first?.distanceMeters ?: b.distanceMeters,
                currentRoad = first?.roadName?.ifBlank { "Ikuti jalur" } ?: "Ikuti jalur",
                currentManeuver = first?.maneuver ?: "MERGE",
                currentLane = first?.lane ?: LaneType.CENTER,
                landmark = first?.landmark,
                isHighRisk = first?.isHighRisk ?: false,
                instruction = first?.prep300 ?: "Ikuti rute",
            )
        }
        if (first != null) {
            val a = Templates.alertFromEvent(EngineEvent.Turn(0, Stage.PREP, first.distanceMeters.toDouble(), first, Priority.HIGH))
            applyAlert(a, first.maneuver)
        }
    }

    private fun applyAlert(a: TurnAlert, maneuver: String?) {
        _state.update {
            it.copy(
                distToNext = a.distanceMeters,
                instruction = a.instruction,
                landmark = a.landmark,
                currentLane = a.lane,
                isHighRisk = a.isHighRisk,
                currentManeuver = maneuver ?: it.currentManeuver,
                banner = null,
            )
        }
        voice.speak(a.instruction, a.priority)
        onServiceNotify?.invoke("${Templates.roundDist(a.distanceMeters.toDouble())} · ${_state.value.currentRoad}", a.instruction)
    }

    fun onGpsFix(fix: GpsFix) {
        val b = _state.value.bundle ?: return
        val eng = localEngine ?: return
        val events = eng.update(fix)
        val p = eng.progress
        val nxt = eng.steps.getOrNull(p.stepIndex)
        val remMin = if (b.distanceMeters > 0) ((p.remaining / b.distanceMeters) * (b.durationSec / 60.0)).toInt().coerceAtLeast(1) else 1

        _state.update {
            it.copy(
                userFix = fix,
                distToNext = p.distToNext.toInt(),
                remainingMin = remMin,
                remainingKm = (p.remaining / 100.0).toInt() / 10.0,
                currentRoad = nxt?.roadName?.ifBlank { "Ikuti jalur" } ?: "Ikuti jalur",
                currentManeuver = nxt?.maneuver ?: it.currentManeuver,
                currentLane = nxt?.lane ?: it.currentLane,
            )
        }

        onAdaptiveInterval?.invoke(p.distToNext, p.offMeters)

        val interval = if (p.distToNext > 500.0 && p.offMeters < 20.0) 3000L else 1000L
        val now = System.currentTimeMillis()
        if (ws.online && now - lastGpsSent >= interval) {
            lastGpsSent = now
            ws.sendGps(sessionId, fix)
        }

        // Offline local fallback: speak from local GeoEngine when WS is disconnected
        if (!ws.online) {
            for (ev in events) {
                when (ev) {
                    is EngineEvent.Turn -> applyAlert(Templates.alertFromEvent(ev), ev.step.maneuver)
                    is EngineEvent.Confirmed -> {
                        val (spoken, banner) = Templates.confirmedText(ev.roadName, ev.nextDistMeters)
                        _state.update { it.copy(banner = banner) }
                        voice.speak(spoken, Priority.NORMAL)
                    }
                    is EngineEvent.OffRoute -> {
                        _state.update { it.copy(banner = "Keluar jalur (offline)") }
                        voice.speak(Templates.WRONG_TURN_OFFLINE, Priority.CRITICAL)
                    }
                    is EngineEvent.Arrived -> {
                        val txt = "Kamu sudah sampai${b.destinationName?.let { " di $it" } ?: " di tujuan"}."
                        voice.speak(txt, Priority.CRITICAL)
                        _state.update { it.copy(phase = AppPhase.ARRIVED, arrivedText = txt) }
                    }
                }
            }
        }
    }

    fun updateDestQuery(q: String) {
        _state.update { it.copy(destQuery = q) }
        searchJob?.cancel()
        if (q.startsWith("http://") || q.startsWith("https://") || Regex("^-?\\d+\\.\\d+\\s*,\\s*-?\\d+\\.\\d+$").matches(q.trim())) {
            searchJob = viewModelScope.launch {
                val hit = ws.resolveUrl(q.trim())
                if (hit != null) {
                    _state.update {
                        it.copy(dest = LatLngDto(hit.lat, hit.lng), destName = hit.label, destQuery = hit.label, suggestions = emptyList())
                    }
                }
            }
            return
        }
        if (q.trim().length < 2) {
            _state.update { it.copy(suggestions = emptyList()) }
            return
        }
        searchJob = viewModelScope.launch {
            delay(350)
            val hits = ws.searchPlaces(q.trim())
            _state.update { it.copy(suggestions = hits) }
        }
    }

    fun pickSuggestion(hit: PlaceHit) {
        _state.update { it.copy(dest = LatLngDto(hit.lat, hit.lng), destName = hit.label, destQuery = hit.label, suggestions = emptyList()) }
    }

    fun pickSaved(s: SavedPlace) {
        _state.update { it.copy(dest = LatLngDto(s.lat, s.lng), destName = s.label, destQuery = s.label, suggestions = emptyList()) }
    }

    fun saveFavorite(name: String) {
        val d = _state.value.dest ?: return
        val label = _state.value.destName.ifBlank { name }
        val updated = (listOf(SavedPlace(name, d.lat, d.lng, label)) + _state.value.favorites.filter { it.name != name }).take(6)
        prefs.edit().putString("favs", json.encodeToString(updated)).apply()
        _state.update { it.copy(favorites = updated) }
    }

    fun setOrigin(p: LatLngDto, label: String = "Lokasi saya ✓") = _state.update { it.copy(origin = p, originLabel = label) }
    fun setVehicle(v: Vehicle) = _state.update { it.copy(vehicle = v) }
    fun setPref(p: Pref) = _state.update { it.copy(pref = p) }
    fun selectRoute(id: String) = _state.update { it.copy(selectedRouteId = id) }
    fun setFollow(follow: Boolean) = _state.update { it.copy(followCamera = follow) }
    fun backToPlan() = _state.update { it.copy(phase = AppPhase.PLAN, banner = null) }

    fun toggleMute() {
        val next = !_state.value.muted
        voice.muted = next
        _state.update { it.copy(muted = next) }
    }

    fun cycleTheme() {
        val next = when (_state.value.themeMode) {
            ThemeMode.AUTO -> ThemeMode.DAY
            ThemeMode.DAY -> ThemeMode.NIGHT
            ThemeMode.NIGHT -> ThemeMode.AUTO
        }
        _state.update { it.copy(themeMode = next) }
    }

    fun findRoutes() {
        val s = _state.value
        val d = s.dest ?: LatLngDto(-6.2766, 106.8138)
        val name = s.destName.ifBlank { "Kemang, Jakarta Selatan" }
        _state.update { it.copy(dest = d, destName = name, destQuery = name, banner = null) }
        ws.sendPlan(PlanPayload(origin = s.origin, destination = d, destinationName = name, vehicle = s.vehicle, pref = s.pref))
    }

    fun startNavigation() {
        val id = _state.value.selectedRouteId
        if (sessionId.isNotBlank() && id.isNotBlank()) ws.sendSelect(sessionId, id)
    }

    fun clarify() {
        val s = _state.value
        val pos = s.userFix?.let { LatLngDto(it.lat, it.lng) } ?: s.origin
        if (ws.online && sessionId.isNotBlank()) {
            ws.sendClarify(sessionId, pos.lat, pos.lng)
        } else {
            val eng = localEngine ?: return
            val (spoken, banner) = Templates.clarifyText(eng.steps.getOrNull(eng.stepIdx), eng.progress.distToNext)
            _state.update { it.copy(banner = banner) }
            voice.speak(spoken, Priority.CRITICAL)
        }
    }

    fun avoidAhead() {
        val s = _state.value
        val pos = s.userFix?.let { LatLngDto(it.lat, it.lng) } ?: s.origin
        if (ws.online && sessionId.isNotBlank()) {
            ws.sendAvoidAhead(sessionId, pos.lat, pos.lng)
        } else {
            _state.update { it.copy(banner = "Butuh sinyal untuk cari jalur alternatif") }
        }
    }

    fun stopNavigation() {
        voice.stop()
        localEngine = null
        _state.update { it.copy(phase = AppPhase.PLAN, bundle = null, routePoints = emptyList(), banner = null) }
    }

    private fun loadFavorites(): List<SavedPlace> = runCatching {
        json.decodeFromString<List<SavedPlace>>(prefs.getString("favs", "[]") ?: "[]")
    }.getOrDefault(emptyList())

    override fun onCleared() {
        ws.close()
        voice.shutdown()
        super.onCleared()
    }
}
