package id.nav.copilot

import kotlinx.serialization.Serializable

@Serializable
data class LatLngDto(val lat: Double, val lng: Double)

@Serializable
enum class Vehicle { MOTOR, CAR }

@Serializable
enum class Pref { ANTI_NYASAR, FASTEST, MAIN_ROADS }

@Serializable
enum class Priority { NORMAL, HIGH, CRITICAL }

@Serializable
enum class Stage { PREP, NEAR, NOW }

@Serializable
enum class LaneType { LEFT, KEEP_LEFT, CENTER, KEEP_RIGHT, RIGHT, UTURN }

@Serializable
data class GpsFix(
    val lat: Double,
    val lng: Double,
    val speedMps: Double = 0.0,
    val heading: Double = 0.0,
    val accuracy: Double = 0.0,
)

@Serializable
data class EnrichedStep(
    val index: Int,
    val lat: Double,
    val lng: Double,
    val polyIdx: Int,
    val maneuver: String,
    val roadName: String = "",
    val distanceMeters: Int = 0,
    val landmark: String? = null,
    val lane: LaneType = LaneType.CENTER,
    val nextLaneHint: String? = null,
    val isHighRisk: Boolean = false,
    val prep300: String = "",
    val near100: String = "",
    val now30: String = "",
)

@Serializable
data class NavigationBundle(
    val routeId: String,
    val polyline: String,
    val steps: List<EnrichedStep>,
    val destination: LatLngDto,
    val destinationName: String? = null,
    val distanceMeters: Int,
    val durationSec: Int,
)

@Serializable
data class RouteOption(
    val id: String,
    val durationMin: Int,
    val distanceKm: Double,
    val turnCount: Int,
    val complexCount: Int,
    val narrowRatio: Double,
    val antiNyasarScore: Int,
    val badge: String,
    val reason: String,
    val mainRoads: List<String> = emptyList(),
    val polyline: String,
)

@Serializable
data class Telemetry(
    val aiMs: Int = 0,
    val tokens: Int = 0,
    val cached: Boolean = false,
    val provider: String = "mock",
)

@Serializable
data class TurnAlert(
    val stepIndex: Int,
    val stage: Stage,
    val distanceMeters: Int,
    val instruction: String,
    val landmark: String? = null,
    val lane: LaneType = LaneType.CENTER,
    val nextLaneHint: String? = null,
    val isHighRisk: Boolean = false,
    val priority: Priority = Priority.HIGH,
)

@Serializable
data class PlaceHit(val label: String, val lat: Double, val lng: Double)

@Serializable
data class PlacesSearchResponse(val results: List<PlaceHit> = emptyList())

@Serializable
data class PlanPayload(
    val origin: LatLngDto,
    val destination: LatLngDto,
    val destinationName: String? = null,
    val vehicle: Vehicle,
    val avoidTolls: Boolean? = null,
    val pref: Pref,
)

@Serializable
data class RouteOptionsPayload(
    val sessionId: String,
    val recommendedId: String,
    val routes: List<RouteOption>,
    val telemetry: Telemetry,
)

@Serializable
data class NavBundlePayload(
    val sessionId: String,
    val bundle: NavigationBundle,
    val telemetry: Telemetry? = null,
)

@Serializable
data class WrongTurnPayload(
    val status: String, // "DETECTED" | "RECOVERED"
    val spoken: String,
    val banner: String,
    val newBundle: NavigationBundle? = null,
)

@Serializable
data class ClarifyReplyPayload(
    val spoken: String,
    val banner: String,
    val lane: LaneType? = null,
    val landmark: String? = null,
)

@Serializable
data class ConfirmedPayload(
    val roadName: String = "",
    val spoken: String,
    val banner: String,
)

@Serializable
data class ArrivedPayload(
    val spoken: String,
    val destinationName: String? = null,
)

@Serializable
data class VoiceCuePayload(
    val id: String,
    val text: String,
    val priority: Priority,
)

@Serializable
data class ErrorPayload(
    val code: String,
    val message: String,
    val recoverable: Boolean = true,
)
