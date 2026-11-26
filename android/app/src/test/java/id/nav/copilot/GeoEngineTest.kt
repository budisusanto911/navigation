package id.nav.copilot

import org.junit.Assert.*
import org.junit.Test

class GeoEngineTest {
    private val origin = LatLngDto(-6.2441, 106.7998)

    private fun makeBundle(highRisk: Boolean = false): NavigationBundle {
        val a = origin
        val b = GeoMath.offsetMeters(origin, 1000.0, 0.0)
        val c = GeoMath.offsetMeters(b, 0.0, 1000.0)
        val poly = listOf(a, GeoMath.offsetMeters(origin, 500.0, 0.0), b, GeoMath.offsetMeters(b, 0.0, 500.0), c)
        val step = EnrichedStep(
            index = 0, lat = b.lat, lng = b.lng, polyIdx = 2,
            maneuver = "TURN_RIGHT", roadName = "Jl. Tes", distanceMeters = 500,
            landmark = "SPBU Pertamina", lane = LaneType.RIGHT, isHighRisk = highRisk,
            prep300 = "belok kanan ke Jl. Tes.",
            near100 = "Sebentar lagi belok kanan dekat SPBU Pertamina.",
            now30 = "Belok kanan sekarang.",
        )
        return NavigationBundle(
            routeId = "r1",
            polyline = GeoMath.encodePolyline(poly),
            steps = listOf(step),
            destination = c,
            distanceMeters = 2000,
            durationSec = 300,
        )
    }

    private fun walk(poly: List<LatLngDto>, spacing: Double = 8.0): List<Pair<LatLngDto, Double>> {
        val cum = GeoMath.cumulative(poly)
        val total = cum.last()
        val out = ArrayList<Pair<LatLngDto, Double>>()
        var m = 0.0
        while (m <= total) {
            var i = 0
            while (i < poly.size - 2 && cum[i + 1] < m) i++
            val segLen = (cum[i + 1] - cum[i]).let { if (it == 0.0) 1.0 else it }
            val t = ((m - cum[i]) / segLen).coerceIn(0.0, 1.0)
            val a = poly[i]
            val b = poly[i + 1]
            out.add(LatLngDto(a.lat + (b.lat - a.lat) * t, a.lng + (b.lng - a.lng) * t) to GeoMath.bearing(a, b))
            m += spacing
        }
        return out
    }

    @Test
    fun polylineRoundTripsWithinOnePointFiveMeters() {
        val pts = listOf(origin, GeoMath.offsetMeters(origin, 300.0, 120.0), GeoMath.offsetMeters(origin, 900.0, -50.0))
        val back = GeoMath.decodePolyline(GeoMath.encodePolyline(pts))
        assertEquals(3, back.size)
        back.forEachIndexed { i, p -> assertTrue(GeoMath.haversine(p, pts[i]) < 1.5) }
    }

    @Test
    fun firesPrepNearNowOnceEachThenArrived() {
        val eng = NavEngine(makeBundle())
        val seq = mutableListOf<String>()
        for ((p, h) in walk(eng.poly, 8.0)) {
            for (ev in eng.update(GpsFix(p.lat, p.lng, 8.0, h, 5.0))) {
                when (ev) {
                    is EngineEvent.Turn -> seq.add(ev.stage.name)
                    is EngineEvent.Confirmed -> seq.add("CONFIRMED")
                    is EngineEvent.Arrived -> seq.add("ARRIVED")
                    is EngineEvent.OffRoute -> fail("unexpected off_route")
                }
            }
        }
        assertEquals(listOf("PREP", "NEAR", "NOW", "CONFIRMED", "ARRIVED"), seq)
    }

    @Test
    fun singleJitterDoesNotTriggerOffRoute() {
        val eng = NavEngine(makeBundle())
        val pts = walk(eng.poly, 10.0)
        val events = mutableListOf<EngineEvent>()
        for (i in 0 until 20) events += eng.update(GpsFix(pts[i].first.lat, pts[i].first.lng, 8.0, 0.0, 5.0))
        val jump = GeoMath.offsetMeters(pts[20].first, 0.0, 50.0)
        events += eng.update(GpsFix(jump.lat, jump.lng, 8.0, 0.0, 5.0))
        for (i in 21 until 30) events += eng.update(GpsFix(pts[i].first.lat, pts[i].first.lng, 8.0, 0.0, 5.0))
        assertFalse(events.any { it is EngineEvent.OffRoute })
    }

    @Test
    fun sustainedDeviationTriggersOffRouteOnce() {
        val eng = NavEngine(makeBundle())
        val pts = walk(eng.poly, 10.0)
        val events = mutableListOf<EngineEvent>()
        for (i in 0 until 10) events += eng.update(GpsFix(pts[i].first.lat, pts[i].first.lng, 8.0, 0.0, 5.0))
        for (k in 0 until 6) {
            val off = GeoMath.offsetMeters(pts[10 + k].first, 0.0, 60.0)
            events += eng.update(GpsFix(off.lat, off.lng, 8.0, 0.0, 5.0))
        }
        assertEquals(1, events.count { it is EngineEvent.OffRoute })
    }

    @Test
    fun restorePreventsReFiringPassedSteps() {
        val eng = NavEngine(makeBundle())
        eng.restore(1)
        val turns = walk(eng.poly, 8.0).flatMap { (p, h) -> eng.update(GpsFix(p.lat, p.lng, 8.0, h, 5.0)) }.filterIsInstance<EngineEvent.Turn>()
        assertTrue(turns.isEmpty())
    }

    @Test
    fun updateStaysUnderTenMsOnLargePolyline() {
        val big = (0 until 5000).map { i -> GeoMath.offsetMeters(origin, i * 10.0, kotlin.math.sin(i / 20.0) * 30.0) }
        val b = makeBundle().copy(polyline = GeoMath.encodePolyline(big), steps = emptyList(), destination = big.last())
        val eng = NavEngine(b)
        val t0 = System.nanoTime()
        for (i in 0 until 200) eng.update(GpsFix(big[i * 5].lat, big[i * 5].lng, 10.0, 0.0, 5.0))
        val avgMs = (System.nanoTime() - t0) / 1_000_000.0 / 200.0
        assertTrue("avgMs=$avgMs", avgMs < 10.0)
    }
}
