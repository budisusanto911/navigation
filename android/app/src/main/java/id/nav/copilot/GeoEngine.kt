package id.nav.copilot

import kotlin.math.*

private const val EARTH_R = 6371008.8
private const val D2R = Math.PI / 180.0

data class NearestPoint(val seg: Int, val t: Double, val dist: Double, val along: Double)
data class EngineProgress(val along: Double, val remaining: Double, val distToNext: Double, val stepIndex: Int, val offMeters: Double)
data class Thresholds(var prep: Double, val near: Double, val now: Double)

sealed interface EngineEvent {
    data class Turn(val stepIndex: Int, val stage: Stage, val distanceMeters: Double, val step: EnrichedStep, val priority: Priority, val speedMps: Double = 0.0) : EngineEvent
    data class Confirmed(val stepIndex: Int, val roadName: String, val nextDistMeters: Double) : EngineEvent
    data class OffRoute(val offMeters: Double) : EngineEvent
    data object Arrived : EngineEvent
}

object GeoMath {
    fun haversine(a: LatLngDto, b: LatLngDto): Double {
        val dLat = (b.lat - a.lat) * D2R
        val dLng = (b.lng - a.lng) * D2R
        val s = sin(dLat / 2).pow(2) + cos(a.lat * D2R) * cos(b.lat * D2R) * sin(dLng / 2).pow(2)
        return 2 * EARTH_R * asin(min(1.0, sqrt(s)))
    }

    fun bearing(a: LatLngDto, b: LatLngDto): Double {
        val dLng = (b.lng - a.lng) * D2R
        val y = sin(dLng) * cos(b.lat * D2R)
        val x = cos(a.lat * D2R) * sin(b.lat * D2R) - sin(a.lat * D2R) * cos(b.lat * D2R) * cos(dLng)
        return ((atan2(y, x) / D2R) + 360.0) % 360.0
    }

    fun angleDiff(a: Double, b: Double): Double {
        val d = abs(a - b) % 360.0
        return if (d > 180.0) 360.0 - d else d
    }

    fun offsetMeters(p: LatLngDto, northM: Double, eastM: Double): LatLngDto =
        LatLngDto(p.lat + northM / (EARTH_R * D2R), p.lng + eastM / (EARTH_R * D2R * cos(p.lat * D2R)))

    fun cumulative(poly: List<LatLngDto>): DoubleArray {
        val cum = DoubleArray(poly.size)
        for (i in 1 until poly.size) cum[i] = cum[i - 1] + haversine(poly[i - 1], poly[i])
        return cum
    }

    fun nearestOnPolyline(poly: List<LatLngDto>, cum: DoubleArray, p: LatLngDto, from: Int = 0, to: Int = poly.size - 2): NearestPoint {
        val kx = cos(p.lat * D2R) * EARTH_R * D2R
        val ky = EARTH_R * D2R
        val lo = max(0, from)
        val hi = min(poly.size - 2, to)
        var best = NearestPoint(lo, 0.0, Double.POSITIVE_INFINITY, 0.0)
        for (i in lo..hi) {
            val a = poly[i]
            val b = poly[i + 1]
            val ax = (a.lng - p.lng) * kx
            val ay = (a.lat - p.lat) * ky
            val dx = (b.lng - p.lng) * kx - ax
            val dy = (b.lat - p.lat) * ky - ay
            val len2 = dx * dx + dy * dy
            var t = if (len2 == 0.0) 0.0 else -(ax * dx + ay * dy) / len2
            t = t.coerceIn(0.0, 1.0)
            val d = hypot(ax + t * dx, ay + t * dy)
            if (d < best.dist) best = NearestPoint(i, t, d, cum[i] + t * (cum[i + 1] - cum[i]))
        }
        return best
    }

    fun decodePolyline(encoded: String): List<LatLngDto> {
        val pts = ArrayList<LatLngDto>()
        var i = 0
        var lat = 0
        var lng = 0
        while (i < encoded.length) {
            for (k in 0..1) {
                var shift = 0
                var result = 0
                var b: Int
                do {
                    b = encoded[i++].code - 63
                    result = result or ((b and 0x1f) shl shift)
                    shift += 5
                } while (b >= 0x20 && i < encoded.length)
                val d = if ((result and 1) != 0) (result shr 1).inv() else (result shr 1)
                if (k == 0) lat += d else lng += d
            }
            pts.add(LatLngDto(lat / 1e5, lng / 1e5))
        }
        return pts
    }

    fun encodePolyline(points: List<LatLngDto>): String {
        var lastLat = 0
        var lastLng = 0
        val out = StringBuilder()
        fun enc(v: Int) {
            var n = if (v < 0) (v shl 1).inv() else (v shl 1)
            while (n >= 0x20) {
                out.append(((0x20 or (n and 0x1f)) + 63).toChar())
                n = n shr 5
            }
            out.append((n + 63).toChar())
        }
        for (p in points) {
            val lat = (p.lat * 1e5).roundToInt()
            val lng = (p.lng * 1e5).roundToInt()
            enc(lat - lastLat)
            enc(lng - lastLng)
            lastLat = lat
            lastLng = lng
        }
        return out.toString()
    }
}

object Templates {
    private val PHRASES = mapOf(
        "TURN_LEFT" to "belok kiri",
        "TURN_RIGHT" to "belok kanan",
        "TURN_SLIGHT_LEFT" to "belok kiri sedikit",
        "TURN_SLIGHT_RIGHT" to "belok kanan sedikit",
        "TURN_SHARP_LEFT" to "belok kiri tajam",
        "TURN_SHARP_RIGHT" to "belok kanan tajam",
        "UTURN_LEFT" to "putar balik",
        "UTURN_RIGHT" to "putar balik",
        "FORK_LEFT" to "ambil percabangan kiri",
        "FORK_RIGHT" to "ambil percabangan kanan",
        "RAMP_IN_LEFT" to "masuk jalur tol kiri",
        "RAMP_IN_RIGHT" to "masuk jalur tol kanan",
        "RAMP_LEFT" to "keluar tol / jalur kiri",
        "RAMP_RIGHT" to "keluar tol / jalur kanan",
        "KEEP_LEFT" to "tetap di jalur kiri",
        "KEEP_RIGHT" to "tetap di jalur kanan",
        "MERGE" to "gabung ke jalur utama",
        "ROUNDABOUT_LEFT" to "masuk bundaran",
        "ROUNDABOUT_RIGHT" to "masuk bundaran",
    )

    fun maneuverPhrase(m: String): String = PHRASES[m] ?: "lanjut"
    private fun cap(s: String): String = s.replaceFirstChar { if (it.isLowerCase()) it.titlecase() else it.toString() }

    fun laneSide(l: LaneType): String? = when (l) {
        LaneType.LEFT, LaneType.KEEP_LEFT -> "kiri"
        LaneType.RIGHT, LaneType.KEEP_RIGHT -> "kanan"
        else -> null
    }

    fun roundDist(d: Double): String {
        if (d >= 950.0) {
            val km = (round(d / 100.0) / 10.0).toString().replace('.', ',')
            return "$km kilometer"
        }
        val r = if (d < 60.0) max(10, (round(d / 10.0) * 10).toInt()) else (round(d / 50.0) * 50).toInt()
        return "$r meter"
    }

    fun spokenFor(stage: Stage, dist: Double, s: EnrichedStep, speedMps: Double = 0.0): String {
        val sharp = s.maneuver.contains("SHARP") || s.maneuver.contains("UTURN")
        val slow = if (sharp && speedMps >= 11.0) "Pelan-pelan, " else ""
        return when (stage) {
            Stage.PREP -> "$slow${cap(roundDist(dist))} lagi, ${s.prep300}${s.nextLaneHint?.let { " $it" } ?: ""}"
            Stage.NEAR -> "$slow${s.near100}"
            Stage.NOW -> s.now30
        }
    }

    fun confirmedText(roadName: String, nextDistMeters: Double): Pair<String, String> {
        val road = if (roadName.isNotBlank()) "masuk $roadName" else "di jalur yang benar"
        val tail = if (nextDistMeters >= 150.0) " Lurus terus ${roundDist(nextDistMeters)}." else " Sebentar lagi belok lagi."
        return "Sip, sudah $road.$tail" to "✓ Sudah $road"
    }

    fun alertFromEvent(ev: EngineEvent.Turn): TurnAlert = TurnAlert(
        stepIndex = ev.stepIndex,
        stage = ev.stage,
        distanceMeters = ev.distanceMeters.roundToInt(),
        instruction = spokenFor(ev.stage, ev.distanceMeters, ev.step, ev.speedMps),
        landmark = ev.step.landmark,
        lane = ev.step.lane,
        nextLaneHint = ev.step.nextLaneHint,
        isHighRisk = ev.step.isHighRisk,
        priority = ev.priority,
    )

    fun clarifyText(s: EnrichedStep?, dist: Double): Pair<String, String> {
        if (s == null) return "Lurus saja, ikuti garis rute di peta." to "Ikuti rute"
        val side = laneSide(s.lane)
        val lm = s.landmark?.let { " Patokannya $it." } ?: ""
        val road = if (s.roadName.isNotBlank()) " ke ${s.roadName}" else ""
        val spoken = "Tenang. ${cap(roundDist(dist))} lagi ${maneuverPhrase(s.maneuver)}$road.${side?.let { " Ambil lajur $it." } ?: ""}$lm"
        return spoken to "${cap(maneuverPhrase(s.maneuver))} · ${roundDist(dist)}"
    }

    const val WRONG_TURN_OFFLINE = "Kamu keluar jalur. Sinyal terputus, jalan pelan dulu, rute baru menyusul saat sinyal kembali."
}

/** Exact port of shared/src/engine.ts. */
class NavEngine(
    bundle: NavigationBundle,
    private val offRouteMinMeters: Double = 35.0,
    private val offRouteSamples: Int = 3,
    private val arriveMeters: Double = 25.0,
) {
    val poly: List<LatLngDto> = GeoMath.decodePolyline(bundle.polyline)
    val cum: DoubleArray
    val steps: List<EnrichedStep> = bundle.steps
    val total: Double
    val dest: LatLngDto = bundle.destination

    private val stepAt: DoubleArray
    private val fired = HashSet<Int>()
    private val confirmed = HashSet<Int>()
    private var seg = 0
    private var offCount = 0
    private var offReported = false
    private var arrived = false

    var stepIdx: Int = 0
        private set
    var progress: EngineProgress
        private set

    init {
        require(poly.size >= 2) { "polyline needs >= 2 points" }
        cum = GeoMath.cumulative(poly)
        total = cum.last()
        stepAt = DoubleArray(steps.size) { i -> cum[min(steps[i].polyIdx, cum.size - 1)] }
        progress = EngineProgress(0.0, total, total, 0, 0.0)
    }

    fun thresholds(speedMps: Double, highRisk: Boolean): Thresholds {
        val fast = speedMps >= 12.5
        val t = if (fast) Thresholds(400.0, 150.0, 45.0) else Thresholds(220.0, 90.0, 30.0)
        if (highRisk) t.prep = max(t.prep, 400.0)
        return t
    }

    fun restore(stepIndex: Int) {
        stepIdx = stepIndex.coerceIn(0, steps.size)
        for (i in 0 until stepIdx) for (s in 0..2) fired.add(i * 3 + s)
    }

    private fun mark(idx: Int, stage: Int) {
        for (s in 0..stage) fired.add(idx * 3 + s)
    }

    fun update(fix: GpsFix): List<EngineEvent> {
        val events = ArrayList<EngineEvent>(2)
        val p = LatLngDto(fix.lat, fix.lng)
        val thr = max(offRouteMinMeters, fix.accuracy * 1.2)

        var near = GeoMath.nearestOnPolyline(poly, cum, p, seg - 5, seg + 300)
        if (near.dist > thr) {
            val full = GeoMath.nearestOnPolyline(poly, cum, p)
            if (full.dist < near.dist) near = full
        }
        seg = near.seg
        val along = near.along

        val segB = GeoMath.bearing(poly[near.seg], poly[near.seg + 1])
        val diverge = fix.speedMps >= 2.0 && GeoMath.angleDiff(fix.heading, segB) > 60.0
        val offNow = near.dist > thr || (diverge && near.dist > 22.0)
        if (offNow) {
            val moving = fix.speedMps >= 1.0 || near.dist > 60.0
            if (moving) {
                offCount++
                if (!offReported && (offCount >= offRouteSamples || (diverge && offCount >= 2))) {
                    offReported = true
                    events.add(EngineEvent.OffRoute(near.dist))
                }
            }
        } else {
            offCount = 0
            offReported = false
        }

        while (stepIdx < steps.size && along > stepAt[stepIdx] + 20.0) {
            val passed = stepIdx
            stepIdx++
            if (!offNow && !confirmed.contains(passed) && along >= stepAt[passed] + 35.0) {
                confirmed.add(passed)
                val nxtAt = if (stepIdx < steps.size) stepAt[stepIdx] else total
                events.add(EngineEvent.Confirmed(passed, steps[passed].roadName, max(0.0, nxtAt - along)))
            }
        }
        if (!offNow && stepIdx > 0 && !confirmed.contains(stepIdx - 1) && along >= stepAt[stepIdx - 1] + 35.0) {
            val passed = stepIdx - 1
            confirmed.add(passed)
            val nxtAt = if (stepIdx < steps.size) stepAt[stepIdx] else total
            events.add(EngineEvent.Confirmed(passed, steps[passed].roadName, max(0.0, nxtAt - along)))
        }

        var distToNext = total - along
        if (!offNow && stepIdx < steps.size) {
            val step = steps[stepIdx]
            val d = max(0.0, stepAt[stepIdx] - along)
            distToNext = d
            val t = thresholds(fix.speedMps, step.isHighRisk)
            val reached = when {
                d <= t.now -> 2
                d <= t.near -> 1
                d <= t.prep -> 0
                else -> -1
            }
            if (reached >= 0 && !fired.contains(stepIdx * 3 + reached)) {
                mark(stepIdx, reached)
                val stage = Stage.entries[reached]
                events.add(EngineEvent.Turn(stepIdx, stage, d, step, if (stage == Stage.NOW) Priority.CRITICAL else Priority.HIGH, fix.speedMps))
            }
        }

        val remaining = max(0.0, total - along)
        if (!arrived && !offNow && (GeoMath.haversine(p, dest) <= arriveMeters || remaining <= arriveMeters)) {
            arrived = true
            events.add(EngineEvent.Arrived)
        }

        progress = EngineProgress(along, remaining, distToNext, stepIdx, near.dist)
        return events
    }
}
