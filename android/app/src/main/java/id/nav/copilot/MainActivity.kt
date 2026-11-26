package id.nav.copilot

import android.Manifest
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.os.IBinder
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.viewModels
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.core.content.ContextCompat
import com.google.android.gms.location.LocationServices
import id.nav.copilot.ui.NavApp

class MainActivity : ComponentActivity() {
    private val vm: NavViewModel by viewModels()
    private var service: NavigationService? = null
    private var bound = false

    private val permLauncher = registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { granted ->
        if (granted[Manifest.permission.ACCESS_FINE_LOCATION] == true) fetchCurrentLocation()
    }

    private val conn = object : ServiceConnection {
        override fun onServiceConnected(name: ComponentName?, binder: IBinder?) {
            val svc = (binder as NavigationService.LocalBinder).service()
            service = svc
            bound = true
            svc.onLocation = { fix -> vm.onGpsFix(fix) }
            vm.onServiceNotify = { title, body -> svc.updateNotification(title, body) }
            vm.onAdaptiveInterval = { dist, off -> svc.updateAdaptiveInterval(dist, off) }
        }

        override fun onServiceDisconnected(name: ComponentName?) {
            service = null
            bound = false
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent {
            val state by vm.state.collectAsState()

            LaunchedEffect(state.phase) {
                if (state.phase == AppPhase.NAV) {
                    window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                    ensurePermissionsAndStartService()
                } else {
                    window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                    if (state.phase == AppPhase.PLAN || state.phase == AppPhase.ARRIVED) {
                        stopNavService()
                    }
                }
            }

            NavApp(
                state = state,
                onRequestLocation = { ensureLocationAndFetch() },
                onDestChange = vm::updateDestQuery,
                onPickSuggestion = vm::pickSuggestion,
                onPickSaved = vm::pickSaved,
                onSaveFav = vm::saveFavorite,
                onVehicle = vm::setVehicle,
                onPref = vm::setPref,
                onFindRoutes = vm::findRoutes,
                onSelectRoute = vm::selectRoute,
                onStartNav = vm::startNavigation,
                onBackPlan = vm::backToPlan,
                onClarify = vm::clarify,
                onAvoidAhead = vm::avoidAhead,
                onToggleMute = vm::toggleMute,
                onStopNav = {
                    stopNavService()
                    vm.stopNavigation()
                },
                onRecenter = { vm.setFollow(true) },
                onCycleTheme = vm::cycleTheme,
            )
        }
    }

    private fun ensureLocationAndFetch() {
        val fine = ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
        if (fine) fetchCurrentLocation()
        else permLauncher.launch(arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION))
    }

    private fun fetchCurrentLocation() {
        val fine = ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
        if (!fine) return
        LocationServices.getFusedLocationProviderClient(this).lastLocation.addOnSuccessListener { loc ->
            if (loc != null) vm.setOrigin(LatLngDto(loc.latitude, loc.longitude))
        }
    }

    private fun ensurePermissionsAndStartService() {
        val perms = mutableListOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) perms.add(Manifest.permission.POST_NOTIFICATIONS)
        val missing = perms.filter { ContextCompat.checkSelfPermission(this, it) != PackageManager.PERMISSION_GRANTED }
        if (missing.isNotEmpty()) {
            permLauncher.launch(missing.toTypedArray())
        }
        val intent = Intent(this, NavigationService::class.java)
        ContextCompat.startForegroundService(this, intent)
        if (!bound) bindService(intent, conn, Context.BIND_AUTO_CREATE)
    }

    private fun stopNavService() {
        if (bound) {
            unbindService(conn)
            bound = false
        }
        startService(Intent(this, NavigationService::class.java).setAction(NavigationService.ACTION_STOP))
    }

    override fun onDestroy() {
        if (bound) unbindService(conn)
        super.onDestroy()
    }
}
