package id.nav.copilot.ui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import id.nav.copilot.*
import org.osmdroid.config.Configuration
import org.osmdroid.tileprovider.tilesource.TileSourceFactory
import org.osmdroid.util.GeoPoint
import org.osmdroid.views.MapView
import org.osmdroid.views.overlay.Marker as OsmMarker
import org.osmdroid.views.overlay.Polyline as OsmPolyline

private val DayScheme = lightColorScheme(
    primary = Color(0xFF0040C1),
    onPrimary = Color.White,
    background = Color.White,
    surface = Color.White,
    onSurface = Color(0xFF111111),
)
private val NightScheme = darkColorScheme(
    primary = Color(0xFF8AB4F8),
    onPrimary = Color(0xFF0B1220),
    background = Color(0xFF121417),
    surface = Color(0xFF1C1F24),
    onSurface = Color(0xFFF1F3F4),
)

@Composable
fun NavApp(
    state: NavUiState,
    onRequestLocation: () -> Unit,
    onDestChange: (String) -> Unit,
    onPickSuggestion: (PlaceHit) -> Unit,
    onPickSaved: (SavedPlace) -> Unit,
    onSaveFav: (String) -> Unit,
    onVehicle: (Vehicle) -> Unit,
    onPref: (Pref) -> Unit,
    onFindRoutes: () -> Unit,
    onSelectRoute: (String) -> Unit,
    onStartNav: () -> Unit,
    onBackPlan: () -> Unit,
    onClarify: () -> Unit,
    onAvoidAhead: () -> Unit,
    onToggleMute: () -> Unit,
    onStopNav: () -> Unit,
    onRecenter: () -> Unit,
    onCycleTheme: () -> Unit,
) {
    val dark = when (state.themeMode) {
        ThemeMode.AUTO -> isSystemInDarkTheme()
        ThemeMode.DAY -> false
        ThemeMode.NIGHT -> true
    }
    MaterialTheme(colorScheme = if (dark) NightScheme else DayScheme) {
        Surface(modifier = Modifier.fillMaxSize()) {
            Box(Modifier.fillMaxSize()) {
                MapLayer(state, onPan = { })

                // Top status & theme chips
                Row(
                    modifier = Modifier.align(Alignment.TopEnd).statusBarsPadding().padding(12.dp),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    AssistChip(
                        onClick = {},
                        label = { Text(if (state.online) "● Online" else "⚠ Offline lokal", fontWeight = FontWeight.Bold) },
                        colors = AssistChipDefaults.assistChipColors(
                            containerColor = if (state.online) MaterialTheme.colorScheme.surface else Color(0xFFD93025),
                            labelColor = if (state.online) MaterialTheme.colorScheme.onSurface else Color.White,
                        ),
                    )
                    FilledTonalIconButton(onClick = onCycleTheme) { Text("🌓") }
                }

                if (state.phase == AppPhase.NAV) {
                    GlanceableHud(state, modifier = Modifier.align(Alignment.TopCenter))
                    if (!state.followCamera) {
                        FloatingActionButton(
                            onClick = onRecenter,
                            modifier = Modifier.align(Alignment.BottomStart).padding(start = 16.dp, bottom = 210.dp),
                        ) { Text("⌖", fontSize = 22.sp) }
                    }
                }

                // Bottom Sheet
                Surface(
                    modifier = Modifier.align(Alignment.BottomCenter).fillMaxWidth().navigationBarsPadding(),
                    shape = RoundedCornerShape(topStart = 20.dp, topEnd = 20.dp),
                    shadowElevation = 10.dp,
                ) {
                    when (state.phase) {
                        AppPhase.PLAN -> PlanSheet(state, onRequestLocation, onDestChange, onPickSuggestion, onPickSaved, onSaveFav, onVehicle, onPref, onFindRoutes)
                        AppPhase.ROUTES -> RoutesSheet(state, onSelectRoute, onStartNav, onBackPlan)
                        AppPhase.NAV -> NavBottomSheet(state, onClarify, onAvoidAhead, onToggleMute, onStopNav)
                        AppPhase.ARRIVED -> ArrivedSheet(state.arrivedText, onBackPlan)
                    }
                }
            }
        }
    }
}

@Composable
private fun MapLayer(state: NavUiState, onPan: () -> Unit) {
    val context = LocalContext.current
    val mapView = remember {
        Configuration.getInstance().userAgentValue = context.packageName
        MapView(context).apply {
            setTileSource(TileSourceFactory.MAPNIK)
            setMultiTouchControls(true)
            controller.setZoom(15.0)
            controller.setCenter(GeoPoint(state.origin.lat, state.origin.lng))
        }
    }
    DisposableEffect(Unit) {
        mapView.onResume()
        onDispose { mapView.onPause(); mapView.onDetach() }
    }
    AndroidView(
        factory = { mapView },
        modifier = Modifier.fillMaxSize(),
        update = { mv ->
            mv.overlays.clear()
            if (state.routePoints.size >= 2) {
                val line = OsmPolyline().apply {
                    setPoints(state.routePoints.map { GeoPoint(it.lat, it.lng) })
                    outlinePaint.color = android.graphics.Color.parseColor("#0B5FFF")
                    outlinePaint.strokeWidth = 14f
                }
                mv.overlays.add(line)
            } else if (state.routes.isNotEmpty()) {
                state.routes.forEach { r ->
                    val pts = GeoMath.decodePolyline(r.polyline)
                    if (pts.size >= 2) {
                        val sel = r.id == state.selectedRouteId
                        val line = OsmPolyline().apply {
                            setPoints(pts.map { GeoPoint(it.lat, it.lng) })
                            outlinePaint.color = android.graphics.Color.parseColor(if (sel) "#0B5FFF" else "#80868B")
                            outlinePaint.strokeWidth = if (sel) 12f else 8f
                        }
                        mv.overlays.add(line)
                    }
                }
            }
            val pos = state.userFix?.let { GeoPoint(it.lat, it.lng) } ?: GeoPoint(state.origin.lat, state.origin.lng)
            val marker = OsmMarker(mv).apply {
                position = pos
                setAnchor(OsmMarker.ANCHOR_CENTER, OsmMarker.ANCHOR_CENTER)
                title = "Posisi saya"
            }
            mv.overlays.add(marker)
            if (state.followCamera) {
                mv.controller.setZoom(if (state.phase == AppPhase.NAV && state.distToNext < 400) 17.0 else 15.0)
                mv.controller.animateTo(pos)
                if (state.userFix != null) mv.mapOrientation = -state.userFix.heading.toFloat()
            }
            mv.invalidate()
        },
    )
    LaunchedEffect(Unit) { onPan() }
}

@Composable
private fun GlanceableHud(state: NavUiState, modifier: Modifier = Modifier) {
    val arrow = when {
        state.currentManeuver.contains("LEFT") -> "↰"
        state.currentManeuver.contains("RIGHT") -> "↱"
        state.currentManeuver.contains("ROUNDABOUT") -> "↻"
        state.currentManeuver.contains("UTURN") -> "↶"
        else -> "↑"
    }
    Surface(
        modifier = modifier.fillMaxWidth().statusBarsPadding(),
        color = Color(0xFF0033A0),
        contentColor = Color.White,
        shape = RoundedCornerShape(bottomStart = 20.dp, bottomEnd = 20.dp),
        shadowElevation = 8.dp,
    ) {
        Column(Modifier.padding(16.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
                Text(arrow, fontSize = 54.sp, fontWeight = FontWeight.Bold)
                Column {
                    Text(Templates.roundDist(state.distToNext.toDouble()), fontSize = 34.sp, fontWeight = FontWeight.ExtraBold)
                    Text(state.currentRoad, fontSize = 18.sp, color = Color.White.copy(alpha = 0.9f))
                }
            }
            Spacer(Modifier.height(6.dp))
            Text(state.instruction, fontSize = 18.sp, fontWeight = FontWeight.SemiBold)
            state.landmark?.let {
                Spacer(Modifier.height(6.dp))
                Surface(color = Color.White.copy(alpha = 0.2f), shape = RoundedCornerShape(10.dp)) {
                    Text("📍 $it", modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp), fontWeight = FontWeight.Bold)
                }
            }
            Spacer(Modifier.height(8.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp), modifier = Modifier.fillMaxWidth()) {
                val active = when (state.currentLane) {
                    LaneType.LEFT, LaneType.KEEP_LEFT -> 0
                    LaneType.RIGHT, LaneType.KEEP_RIGHT -> 2
                    else -> 1
                }
                listOf("KIRI", "TENGAH", "KANAN").forEachIndexed { idx, label ->
                    val on = idx == active
                    Box(
                        modifier = Modifier.weight(1f).clip(RoundedCornerShape(8.dp))
                            .background(if (on) Color.White else Color.White.copy(alpha = 0.16f))
                            .padding(vertical = 6.dp),
                        contentAlignment = Alignment.Center,
                    ) {
                        Text(label, fontSize = 12.sp, fontWeight = FontWeight.Bold, color = if (on) Color(0xFF0033A0) else Color.White.copy(alpha = 0.7f))
                    }
                }
            }
            if (state.distToNext in 1..150) {
                Spacer(Modifier.height(8.dp))
                LinearProgressIndicator(
                    progress = { ((150 - state.distToNext) / 150f).coerceIn(0f, 1f) },
                    modifier = Modifier.fillMaxWidth().height(8.dp).clip(RoundedCornerShape(6.dp)),
                    color = Color(0xFFFBBC04),
                    trackColor = Color.White.copy(alpha = 0.2f),
                )
            }
            if (state.isHighRisk) {
                Spacer(Modifier.height(8.dp))
                Surface(color = Color(0xFFFBBC04), contentColor = Color.Black, shape = RoundedCornerShape(10.dp)) {
                    Text("⚠ Percabangan / flyover — hati-hati", modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp), fontWeight = FontWeight.Bold)
                }
            }
            state.banner?.let {
                Spacer(Modifier.height(8.dp))
                Surface(color = Color.White, contentColor = Color.Black, shape = RoundedCornerShape(10.dp)) {
                    Text(it, modifier = Modifier.padding(horizontal = 10.dp, vertical = 8.dp), fontWeight = FontWeight.Bold)
                }
            }
        }
    }
}

@Composable
private fun PlanSheet(
    state: NavUiState,
    onRequestLocation: () -> Unit,
    onDestChange: (String) -> Unit,
    onPickSuggestion: (PlaceHit) -> Unit,
    onPickSaved: (SavedPlace) -> Unit,
    onSaveFav: (String) -> Unit,
    onVehicle: (Vehicle) -> Unit,
    onPref: (Pref) -> Unit,
    onFindRoutes: () -> Unit,
) {
    Column(Modifier.padding(16.dp)) {
        Text("AI Navigasi · Anti-Nyasar", fontWeight = FontWeight.Bold, fontSize = 20.sp)
        Spacer(Modifier.height(8.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
            OutlinedTextField(value = state.originLabel, onValueChange = {}, readOnly = true, label = { Text("Dari") }, modifier = Modifier.weight(1f), singleLine = true)
            Button(onClick = onRequestLocation, modifier = Modifier.height(54.dp)) { Text("📍") }
        }
        Spacer(Modifier.height(8.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
            OutlinedTextField(
                value = state.destQuery,
                onValueChange = onDestChange,
                label = { Text("Tujuan / tempel link Maps") },
                modifier = Modifier.weight(1f),
                singleLine = true,
            )
            Button(onClick = { onSaveFav(state.destName.ifBlank { "Favorit" }.take(14)) }, modifier = Modifier.height(54.dp)) { Text("⭐") }
        }
        if (state.suggestions.isNotEmpty()) {
            LazyColumn(modifier = Modifier.heightIn(max = 150.dp)) {
                items(state.suggestions) { hit ->
                    Text(hit.label, modifier = Modifier.fillMaxWidth().clickable { onPickSuggestion(hit) }.padding(vertical = 10.dp))
                    HorizontalDivider()
                }
            }
        }
        if (state.favorites.isNotEmpty()) {
            Spacer(Modifier.height(6.dp))
            LazyRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                items(state.favorites) { fav ->
                    AssistChip(onClick = { onPickSaved(fav) }, label = { Text("⭐ ${fav.name}") })
                }
            }
        }
        Spacer(Modifier.height(10.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
            FilterChip(selected = state.vehicle == Vehicle.MOTOR, onClick = { onVehicle(Vehicle.MOTOR) }, label = { Text("🏍 Motor") }, modifier = Modifier.weight(1f))
            FilterChip(selected = state.vehicle == Vehicle.CAR, onClick = { onVehicle(Vehicle.CAR) }, label = { Text("🚗 Mobil") }, modifier = Modifier.weight(1f))
        }
        Row(horizontalArrangement = Arrangement.spacedBy(6.dp), modifier = Modifier.fillMaxWidth()) {
            FilterChip(selected = state.pref == Pref.ANTI_NYASAR, onClick = { onPref(Pref.ANTI_NYASAR) }, label = { Text("Anti-Nyasar") })
            FilterChip(selected = state.pref == Pref.FASTEST, onClick = { onPref(Pref.FASTEST) }, label = { Text("Tercepat") })
            FilterChip(selected = state.pref == Pref.MAIN_ROADS, onClick = { onPref(Pref.MAIN_ROADS) }, label = { Text("Jalan Besar") })
        }
        Spacer(Modifier.height(10.dp))
        Button(onClick = onFindRoutes, modifier = Modifier.fillMaxWidth().height(52.dp)) {
            Text("Cari Rute", fontWeight = FontWeight.Bold, fontSize = 16.sp)
        }
    }
}

@Composable
private fun RoutesSheet(state: NavUiState, onSelect: (String) -> Unit, onStart: () -> Unit, onBack: () -> Unit) {
    Column(Modifier.padding(16.dp)) {
        state.routes.forEach { r ->
            val sel = r.id == state.selectedRouteId
            val scoreColor = when {
                r.antiNyasarScore >= 75 -> Color(0xFF188038)
                r.antiNyasarScore >= 55 -> Color(0xFFF9AB00)
                else -> Color(0xFFD93025)
            }
            Column(
                modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp)
                    .border(if (sel) 2.dp else 1.dp, if (sel) MaterialTheme.colorScheme.primary else Color.LightGray, RoundedCornerShape(14.dp))
                    .clickable { onSelect(r.id) }
                    .padding(12.dp),
            ) {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                    Text("${r.durationMin} mnt · ${r.distanceKm} km · ${r.badge}", fontWeight = FontWeight.Bold)
                    Box(modifier = Modifier.clip(RoundedCornerShape(10.dp)).background(scoreColor).padding(horizontal = 8.dp, vertical = 2.dp)) {
                        Text("${r.antiNyasarScore}", color = Color.White, fontWeight = FontWeight.Bold)
                    }
                }
                Spacer(Modifier.height(4.dp))
                Text(r.reason, fontSize = 14.sp, color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.75f))
            }
        }
        Spacer(Modifier.height(10.dp))
        Button(onClick = onStart, modifier = Modifier.fillMaxWidth().height(52.dp)) { Text("Mulai Navigasi", fontWeight = FontWeight.Bold) }
        TextButton(onClick = onBack, modifier = Modifier.fillMaxWidth()) { Text("Ubah tujuan") }
    }
}

@Composable
private fun NavBottomSheet(state: NavUiState, onClarify: () -> Unit, onAvoidAhead: () -> Unit, onMute: () -> Unit, onStop: () -> Unit) {
    Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Text("${state.remainingMin} mnt · ${state.remainingKm} km tersisa", fontWeight = FontWeight.Bold, fontSize = 18.sp)
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
            OutlinedButton(onClick = onClarify, modifier = Modifier.weight(1f).height(58.dp)) {
                Text("🤔 Bingung?", fontWeight = FontWeight.Bold, fontSize = 15.sp)
            }
            OutlinedButton(onClick = onAvoidAhead, modifier = Modifier.weight(1f).height(58.dp)) {
                Text("🚧 Macet / Lain", fontWeight = FontWeight.Bold, fontSize = 15.sp)
            }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp), modifier = Modifier.fillMaxWidth()) {
            OutlinedButton(onClick = onMute, modifier = Modifier.height(50.dp)) { Text(if (state.muted) "🔇" else "🔊", fontSize = 20.sp) }
            Button(
                onClick = onStop,
                colors = ButtonDefaults.buttonColors(containerColor = Color(0xFFD93025), contentColor = Color.White),
                modifier = Modifier.weight(1f).height(50.dp),
            ) { Text("Berhenti", fontWeight = FontWeight.Bold) }
        }
    }
}

@Composable
private fun ArrivedSheet(text: String, onDone: () -> Unit) {
    Column(Modifier.padding(20.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Text("$text 🎉", fontSize = 22.sp, fontWeight = FontWeight.Bold)
        Button(onClick = onDone, modifier = Modifier.fillMaxWidth().height(52.dp)) { Text("Selesai") }
    }
}
