package com.archon.edge

import android.Manifest
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.os.IBinder
import android.util.Log
import android.view.View
import android.widget.Toast
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.camera.core.CameraSelector
import androidx.camera.core.Preview
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.core.content.ContextCompat
import com.archon.edge.databinding.ActivityMainBinding
import com.archon.edge.models.AgentAction
import com.google.common.util.concurrent.ListenableFuture
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

/**
 * MainActivity — Camera preview with overlay HUD showing agent status.
 *
 * Responsibilities:
 *  1. Request all required permissions on first launch.
 *  2. Start live CameraX preview.
 *  3. Bind to EdgeAgentService and display agent status in overlay HUD.
 *  4. Navigate to SettingsActivity.
 */
class MainActivity : AppCompatActivity() {

    private companion object {
        const val TAG = "MainActivity"
        val REQUIRED_PERMISSIONS = buildList {
            add(Manifest.permission.CAMERA)
            add(Manifest.permission.RECORD_AUDIO)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                add(Manifest.permission.READ_MEDIA_IMAGES)
                add(Manifest.permission.READ_MEDIA_VIDEO)
                add(Manifest.permission.POST_NOTIFICATIONS)
            } else {
                add(Manifest.permission.READ_EXTERNAL_STORAGE)
            }
        }.toTypedArray()
    }

    // ── View Binding ─────────────────────────────────────────────────────────

    private lateinit var binding: ActivityMainBinding

    // ── Camera ───────────────────────────────────────────────────────────────

    private lateinit var cameraProviderFuture: ListenableFuture<ProcessCameraProvider>
    private lateinit var cameraExecutor: ExecutorService

    // ── Service binding ───────────────────────────────────────────────────────

    private var agentService: EdgeAgentService? = null
    private var serviceBound = false

    private val serviceConnection = object : ServiceConnection {
        override fun onServiceConnected(name: ComponentName, binder: IBinder) {
            val localBinder = binder as EdgeAgentService.LocalBinder
            agentService = localBinder.getService()
            serviceBound = true
            Log.i(TAG, "EdgeAgentService connected")

            agentService?.setActionCallback { action ->
                runOnUiThread { updateHud(action) }
            }
        }

        override fun onServiceDisconnected(name: ComponentName) {
            agentService = null
            serviceBound = false
            Log.w(TAG, "EdgeAgentService disconnected")
        }
    }

    // ── Permission launcher ──────────────────────────────────────────────────

    private val permissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions()
    ) { grants ->
        val allGranted = grants.values.all { it }
        if (allGranted) {
            Log.i(TAG, "All permissions granted")
            startCameraPreview()
            startAgentService()
        } else {
            val denied = grants.filterValues { !it }.keys
            Log.w(TAG, "Permissions denied: $denied")
            Toast.makeText(this, "Camera and mic permissions are required", Toast.LENGTH_LONG).show()
            binding.tvHudStatus.text = "⚠ Permissions required"
        }
    }

    // ── Lifecycle ─────────────────────────────────────────────────────────────

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        binding = ActivityMainBinding.inflate(layoutInflater)
        setContentView(binding.root)

        cameraExecutor = Executors.newSingleThreadExecutor()

        binding.btnSettings.setOnClickListener {
            startActivity(Intent(this, SettingsActivity::class.java))
        }

        if (allPermissionsGranted()) {
            startCameraPreview()
            startAgentService()
        } else {
            permissionLauncher.launch(REQUIRED_PERMISSIONS)
        }
    }

    override fun onStart() {
        super.onStart()
        if (allPermissionsGranted() && !serviceBound) {
            bindAgentService()
        }
    }

    override fun onStop() {
        super.onStop()
        if (serviceBound) {
            unbindService(serviceConnection)
            serviceBound = false
        }
    }

    override fun onDestroy() {
        super.onDestroy()
        cameraExecutor.shutdown()
    }

    // ── Camera preview ────────────────────────────────────────────────────────

    private fun startCameraPreview() {
        cameraProviderFuture = ProcessCameraProvider.getInstance(this)
        cameraProviderFuture.addListener({
            try {
                val provider = cameraProviderFuture.get()
                val preview = Preview.Builder().build().also {
                    it.setSurfaceProvider(binding.previewView.surfaceProvider)
                }
                val selector = CameraSelector.DEFAULT_BACK_CAMERA
                provider.unbindAll()
                provider.bindToLifecycle(this, selector, preview)
                Log.i(TAG, "Camera preview started")
            } catch (e: Exception) {
                Log.e(TAG, "Camera preview failed", e)
            }
        }, ContextCompat.getMainExecutor(this))
    }

    // ── EdgeAgentService ─────────────────────────────────────────────────────

    private fun startAgentService() {
        val intent = Intent(this, EdgeAgentService::class.java)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            startForegroundService(intent)
        } else {
            startService(intent)
        }
        bindAgentService()
    }

    private fun bindAgentService() {
        val intent = Intent(this, EdgeAgentService::class.java)
        bindService(intent, serviceConnection, Context.BIND_AUTO_CREATE)
    }

    // ── HUD ──────────────────────────────────────────────────────────────────

    private fun updateHud(action: AgentAction) {
        val confidencePct = (action.confidence * 100).toInt()
        val statusText = buildString {
            append("🤖 ${action.source.name}\n")
            append("Intent: ${action.intent}\n")
            append("Confidence: $confidencePct%\n")
            append("${if (action.isActionable) "✅ Actionable" else "⏭ Below threshold"}")
        }
        binding.tvHudStatus.text = statusText
        binding.hudOverlay.visibility = View.VISIBLE
    }

    // ── Helpers ───────────────────────────────────────────────────────────────

    private fun allPermissionsGranted(): Boolean = REQUIRED_PERMISSIONS.all {
        ContextCompat.checkSelfPermission(this, it) == PackageManager.PERMISSION_GRANTED
    }
}
