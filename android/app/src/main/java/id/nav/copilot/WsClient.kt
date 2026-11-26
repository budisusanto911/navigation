package id.nav.copilot

import kotlinx.coroutines.*
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.*
import okhttp3.*
import java.net.URLEncoder
import java.util.concurrent.TimeUnit
import kotlin.math.min

sealed interface WsEvent {
    data class Status(val online: Boolean, val pingMs: Long = 0L) : WsEvent
    data class RouteOptionsMsg(val data: RouteOptionsPayload) : WsEvent
    data class NavBundleMsg(val data: NavBundlePayload) : WsEvent
    data class TurnAlertMsg(val data: TurnAlert) : WsEvent
    data class WrongTurnMsg(val data: WrongTurnPayload) : WsEvent
    data class ClarifyReplyMsg(val data: ClarifyReplyPayload) : WsEvent
    data class ConfirmedMsg(val data: ConfirmedPayload) : WsEvent
    data class ArrivedMsg(val data: ArrivedPayload) : WsEvent
    data class VoiceCueMsg(val data: VoiceCuePayload) : WsEvent
    data class ErrorMsg(val data: ErrorPayload) : WsEvent
}

class WsClient(
    private val baseUrl: String,
    private val accessKey: String,
    private val onEvent: (WsEvent) -> Unit,
) {
    private val json = Json { ignoreUnknownKeys = true; encodeDefaults = true }
    private val client = OkHttpClient.Builder()
        .connectTimeout(8, TimeUnit.SECONDS)
        .readTimeout(0, TimeUnit.MILLISECONDS)
        .pingInterval(20, TimeUnit.SECONDS)
        .build()

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var ws: WebSocket? = null
    private var retry = 0
    private var closed = false
    private var reconnectJob: Job? = null
    private var pingJob: Job? = null
    private var lastPingAt = 0L

    @Volatile var online: Boolean = false
        private set

    fun connect() {
        closed = false
        openSocket()
    }

    private fun wsEndpoint(): String {
        val wsBase = baseUrl.trimEnd('/').replaceFirst("https://", "wss://").replaceFirst("http://", "ws://")
        return if (accessKey.isNotBlank()) "$wsBase/ws?key=${URLEncoder.encode(accessKey, "UTF-8")}" else "$wsBase/ws"
    }

    private fun openSocket() {
        if (closed || ws != null) return
        val req = Request.Builder().url(wsEndpoint()).build()
        ws = client.newWebSocket(req, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                retry = 0
                setOnline(true)
                pingJob?.cancel()
                pingJob = scope.launch {
                    while (isActive && online) {
                        delay(10_000)
                        lastPingAt = System.currentTimeMillis()
                        sendRaw("""{"type":"ping"}""")
                    }
                }
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                val root = runCatching { json.parseToJsonElement(text).jsonObject }.getOrNull() ?: return
                val type = root["type"]?.jsonPrimitive?.content ?: return
                val payload = root["payload"] ?: JsonObject(emptyMap())
                when (type) {
                    "pong" -> onEvent(WsEvent.Status(true, System.currentTimeMillis() - lastPingAt))
                    "route:options" -> onEvent(WsEvent.RouteOptionsMsg(json.decodeFromJsonElement(payload)))
                    "nav:bundle" -> onEvent(WsEvent.NavBundleMsg(json.decodeFromJsonElement(payload)))
                    "nav:turn_alert" -> onEvent(WsEvent.TurnAlertMsg(json.decodeFromJsonElement(payload)))
                    "nav:wrong_turn" -> onEvent(WsEvent.WrongTurnMsg(json.decodeFromJsonElement(payload)))
                    "nav:clarify_reply" -> onEvent(WsEvent.ClarifyReplyMsg(json.decodeFromJsonElement(payload)))
                    "nav:confirmed" -> onEvent(WsEvent.ConfirmedMsg(json.decodeFromJsonElement(payload)))
                    "nav:arrived" -> onEvent(WsEvent.ArrivedMsg(json.decodeFromJsonElement(payload)))
                    "nav:voice_cue" -> onEvent(WsEvent.VoiceCueMsg(json.decodeFromJsonElement(payload)))
                    "error" -> onEvent(WsEvent.ErrorMsg(json.decodeFromJsonElement(payload)))
                }
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) = dropped(webSocket)
            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) = dropped(webSocket)
        })
    }

    private fun dropped(webSocket: WebSocket) {
        if (ws !== webSocket) return
        ws = null
        pingJob?.cancel()
        setOnline(false)
        if (!closed) {
            val waitMs = min(15_000L, 1000L shl min(4, retry++))
            reconnectJob?.cancel()
            reconnectJob = scope.launch { delay(waitMs); openSocket() }
        }
    }

    private fun setOnline(v: Boolean) {
        if (online == v) return
        online = v
        onEvent(WsEvent.Status(v))
    }

    private fun sendRaw(text: String): Boolean = ws?.send(text) == true

    fun sendPlan(p: PlanPayload) = sendFrame("session:plan", json.encodeToJsonElement(p))
    fun sendSelect(sessionId: String, routeId: String) =
        sendFrame("route:select", buildJsonObject { put("sessionId", sessionId); put("routeId", routeId) })
    fun sendGps(sessionId: String, f: GpsFix) =
        sendFrame("gps:update", buildJsonObject {
            put("sessionId", sessionId); put("lat", f.lat); put("lng", f.lng)
            put("speedMps", f.speedMps); put("heading", f.heading); put("accuracy", f.accuracy)
        })
    fun sendClarify(sessionId: String, lat: Double, lng: Double) =
        sendFrame("nav:clarify", buildJsonObject { put("sessionId", sessionId); put("lat", lat); put("lng", lng) })
    fun sendAvoidAhead(sessionId: String, lat: Double, lng: Double) =
        sendFrame("nav:avoid_ahead", buildJsonObject { put("sessionId", sessionId); put("lat", lat); put("lng", lng) })
    fun sendResume(sessionId: String, activeRouteId: String, stepIndex: Int) =
        sendFrame("session:resume", buildJsonObject { put("sessionId", sessionId); put("activeRouteId", activeRouteId); put("stepIndex", stepIndex) })

    private fun sendFrame(type: String, payload: JsonElement): Boolean {
        val frame = buildJsonObject { put("type", type); put("payload", payload) }
        return sendRaw(json.encodeToString(frame))
    }

    suspend fun searchPlaces(q: String): List<PlaceHit> = withContext(Dispatchers.IO) {
        val url = "${baseUrl.trimEnd('/')}/api/places/search?q=${URLEncoder.encode(q, "UTF-8")}"
        val req = Request.Builder().url(url).apply {
            if (accessKey.isNotBlank()) header("x-access-key", accessKey)
        }.build()
        runCatching {
            client.newCall(req).execute().use { res ->
                if (!res.isSuccessful) emptyList()
                else json.decodeFromString<PlacesSearchResponse>(res.body?.string() ?: "{}").results
            }
        }.getOrDefault(emptyList())
    }

    suspend fun resolveUrl(rawUrl: String): PlaceHit? = withContext(Dispatchers.IO) {
        val url = "${baseUrl.trimEnd('/')}/api/places/resolve-url"
        val body = json.encodeToString(buildJsonObject { put("url", rawUrl) })
        val req = Request.Builder().url(url).post(RequestBody.create(null, body)).apply {
            header("content-type", "application/json")
            if (accessKey.isNotBlank()) header("x-access-key", accessKey)
        }.build()
        runCatching {
            client.newCall(req).execute().use { res ->
                if (!res.isSuccessful) null
                else json.decodeFromString<PlaceHit>(res.body?.string() ?: "")
            }
        }.getOrNull()
    }

    fun close() {
        closed = true
        reconnectJob?.cancel()
        pingJob?.cancel()
        ws?.close(1000, "bye")
        ws = null
        scope.cancel()
    }
}
