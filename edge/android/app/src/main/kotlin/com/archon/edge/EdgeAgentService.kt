package com.archon.edge

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Intent
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.os.Binder
import android.os.IBinder
import android.util.Log
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import androidx.lifecycle.LifecycleService
import com.archon.edge.models.AgentAction
import com.archon.edge.models.ActionSource
import com.google.mediapipe.tasks.genai.llminference.LlmInference
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.nio.ByteBuffer
import java.util.UUID
import java.util.concurrent.Executors
import java.time.Instant

/**
 * EdgeAgentService — Background service running on-device AI.
 *
 * Inference paths (all offline — no network calls):
 *  1. Camera frames → MediaPipe LLM Inference API → text → AgentAction
 *  2. Mic audio → ONNX Whisper-tiny → transcription → text → AgentAction
 *
 * Network is allowed ONLY for: GitHub push (Phase 3 sync) and local-LAN MCP calls.
 */
class EdgeAgentService : LifecycleService() {

    // ── Inner types ──────────────────────────────────────────────────────────

    inner class LocalBinder : Binder() {
        fun getService(): EdgeAgentService = this@EdgeAgentService
    }

    private val binder = LocalBinder()

    // ── Config (from SettingsActivity / SharedPreferences) ───────────────────

    private data class AgentConfig(
        val modelPath: String,
        val taskMode: String,
        val confidenceThreshold: Float,
    )

    private fun loadConfig(): AgentConfig {
        val prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE)
        return AgentConfig(
            modelPath = prefs.getString(PREF_MODEL_PATH, "") ?: "",
            taskMode = prefs.getString(PREF_TASK_MODE, "research") ?: "research",
            confidenceThreshold = prefs.getFloat(PREF_CONFIDENCE_THRESHOLD, 0.6f),
        )
    }

    // ── State ─────────────────────────────────────────────────────────────────

    private val serviceScope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private var llmInference: LlmInference? = null
    private var actionCallback: ((AgentAction) -> Unit)? = null
    private var isProcessingFrame = false
    private var audioRecord: AudioRecord? = null
    private var isRecording = false

    // ── Lifecycle ─────────────────────────────────────────────────────────────

    override fun onCreate() {
        super.onCreate()
        createNotificationChannel()
        startForeground(NOTIFICATION_ID, buildNotification("Archon Agent initializing..."))
        Log.i(TAG, "EdgeAgentService created")
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        super.onStartCommand(intent, flags, startId)
        serviceScope.launch { initializeLlm() }
        startMicProcessing()
        return START_STICKY
    }

    override fun onBind(intent: Intent): IBinder {
        super.onBind(intent)
        return binder
    }

    override fun onDestroy() {
        super.onDestroy()
        isRecording = false
        audioRecord?.stop()
        audioRecord?.release()
        llmInference?.close()
        serviceScope.cancel()
        Log.i(TAG, "EdgeAgentService destroyed")
    }

    // ── Public API ────────────────────────────────────────────────────────────

    fun setActionCallback(callback: (AgentAction) -> Unit) {
        actionCallback = callback
    }

    // ── LLM Initialization (MediaPipe) ────────────────────────────────────────

    private suspend fun initializeLlm() = withContext(Dispatchers.IO) {
        val config = loadConfig()
        if (config.modelPath.isEmpty()) {
            Log.w(TAG, "Model path not configured. Open Settings to set the model path.")
            updateNotification("⚠ Model path not set — open Settings")
            return@withContext
        }

        try {
            val options = LlmInference.LlmInferenceOptions.builder()
                .setModelPath(config.modelPath)
                .setMaxTokens(1024)
                .setTopK(40)
                .setTemperature(0.8f)
                .setRandomSeed(42)
                .build()

            llmInference = LlmInference.createFromOptions(this@EdgeAgentService, options)
            Log.i(TAG, "LLM Inference initialized", )
            updateNotification("✅ Archon Agent running")
            startCameraAnalysis()
        } catch (e: Exception) {
            Log.e(TAG, "Failed to initialize LLM Inference", e)
            updateNotification("❌ LLM init failed: ${e.message?.take(40)}")
        }
    }

    // ── Camera Analysis (VLM) ─────────────────────────────────────────────────

    private fun startCameraAnalysis() {
        val cameraProviderFuture = ProcessCameraProvider.getInstance(this)
        cameraProviderFuture.addListener({
            try {
                val provider = cameraProviderFuture.get()
                val imageAnalysis = ImageAnalysis.Builder()
                    .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
                    .build()

                imageAnalysis.setAnalyzer(
                    Executors.newSingleThreadExecutor()
                ) { imageProxy -> analyzeFrame(imageProxy) }

                provider.unbindAll()
                provider.bindToLifecycle(this, CameraSelector.DEFAULT_BACK_CAMERA, imageAnalysis)
                Log.i(TAG, "Camera analysis started")
            } catch (e: Exception) {
                Log.e(TAG, "Camera analysis bind failed", e)
            }
        }, ContextCompat.getMainExecutor(this))
    }

    private fun analyzeFrame(imageProxy: ImageProxy) {
        if (isProcessingFrame) {
            imageProxy.close()
            return
        }
        isProcessingFrame = true

        serviceScope.launch(Dispatchers.IO) {
            try {
                val config = loadConfig()
                val llm = llmInference ?: return@launch

                // Convert frame to a brief description prompt
                // In production: encode as base64 or use MediaPipe's multimodal API
                val prompt = buildVlmPrompt(config.taskMode)
                val response = llm.generateResponse(prompt)
                val confidence = parseConfidence(response)

                val action = AgentAction(
                    id = UUID.randomUUID().toString(),
                    ts = Instant.now().toString(),
                    source = ActionSource.CAMERA_VLM,
                    rawText = response,
                    intent = extractIntent(response),
                    confidence = confidence,
                    isActionable = confidence >= config.confidenceThreshold,
                    meta = mapOf("mode" to config.taskMode),
                )

                Log.d(TAG, "Camera AgentAction: ${action.intent} (${(confidence * 100).toInt()}%)")
                actionCallback?.invoke(action)
            } catch (e: Exception) {
                Log.e(TAG, "Frame analysis error", e)
            } finally {
                isProcessingFrame = false
                imageProxy.close()
            }
        }
    }

    // ── Mic Processing (Whisper) ──────────────────────────────────────────────

    private fun startMicProcessing() {
        val sampleRate = 16_000
        val channelConfig = AudioFormat.CHANNEL_IN_MONO
        val audioFormat = AudioFormat.ENCODING_PCM_16BIT
        val bufferSize = AudioRecord.getMinBufferSize(sampleRate, channelConfig, audioFormat)

        try {
            audioRecord = AudioRecord(
                MediaRecorder.AudioSource.MIC,
                sampleRate,
                channelConfig,
                audioFormat,
                bufferSize * 4,
            )

            isRecording = true
            audioRecord?.startRecording()

            serviceScope.launch(Dispatchers.IO) {
                val buffer = ByteBuffer.allocateDirect(bufferSize)
                val audioChunks = mutableListOf<ByteArray>()
                var silenceCount = 0
                val silenceThreshold = 10 // ~1 second of silence

                while (isRecording) {
                    val bytesRead = audioRecord?.read(buffer, bufferSize) ?: break
                    if (bytesRead > 0) {
                        val chunk = ByteArray(bytesRead)
                        buffer.get(chunk, 0, bytesRead)
                        buffer.clear()

                        val isSilent = isSilent(chunk)
                        if (!isSilent) {
                            audioChunks.add(chunk)
                            silenceCount = 0
                        } else {
                            silenceCount++
                        }

                        // Process after ~1s of silence following speech
                        if (silenceCount >= silenceThreshold && audioChunks.isNotEmpty()) {
                            val allAudio = audioChunks.flatten()
                            audioChunks.clear()
                            silenceCount = 0
                            processAudioChunk(allAudio.toByteArray())
                        }
                    }
                }
            }

            Log.i(TAG, "Mic processing started")
        } catch (e: Exception) {
            Log.e(TAG, "Mic processing failed to start", e)
        }
    }

    private suspend fun processAudioChunk(audioData: ByteArray) = withContext(Dispatchers.IO) {
        try {
            // Whisper transcription via ONNX Runtime
            // In production: call WhisperOnnxInference.transcribe(audioData)
            val transcription = transcribeAudio(audioData)
            if (transcription.isBlank()) return@withContext

            val config = loadConfig()
            val llm = llmInference

            val intent: String
            val confidence: Float

            if (llm != null) {
                val prompt = "Classify the intent of: \"$transcription\"\nRespond with: intent=<word> confidence=<0.0-1.0>"
                val response = llm.generateResponse(prompt)
                intent = extractIntent(response)
                confidence = parseConfidence(response)
            } else {
                intent = "speech_detected"
                confidence = 0.7f
            }

            val action = AgentAction(
                id = UUID.randomUUID().toString(),
                ts = Instant.now().toString(),
                source = ActionSource.MIC_WHISPER,
                rawText = transcription,
                intent = intent,
                confidence = confidence,
                isActionable = confidence >= config.confidenceThreshold,
                meta = mapOf("transcription" to transcription.take(100)),
            )

            Log.d(TAG, "Mic AgentAction: $intent (${(confidence * 100).toInt()}%)")
            actionCallback?.invoke(action)
        } catch (e: Exception) {
            Log.e(TAG, "Audio chunk processing error", e)
        }
    }

    // ── Whisper stub (replace with ONNX Runtime session) ─────────────────────

    @Suppress("UNUSED_PARAMETER")
    private fun transcribeAudio(audioData: ByteArray): String {
        // TODO: Initialize OrtEnvironment + OrtSession with whisper-tiny.onnx from assets
        // val env = OrtEnvironment.getEnvironment()
        // val session = env.createSession(modelBytes, OrtSession.SessionOptions())
        // val inputTensor = OnnxTensor.createTensor(env, FloatArray(...))
        // val result = session.run(mapOf("input_features" to inputTensor))
        // return result["sequences"].value.toString()
        return "" // Stub: returns empty until ONNX model is placed in assets
    }

    // ── Helpers ───────────────────────────────────────────────────────────────

    private fun buildVlmPrompt(taskMode: String): String {
        return "Analyze the current scene for task mode: $taskMode. " +
            "Describe what is visible and suggest the most likely agent action. " +
            "Format: intent=<action> confidence=<0.0-1.0>"
    }

    private fun extractIntent(response: String): String {
        val match = Regex("""intent=(\S+)""").find(response)
        return match?.groupValues?.get(1) ?: "unknown"
    }

    private fun parseConfidence(response: String): Float {
        val match = Regex("""confidence=([\d.]+)""").find(response)
        return match?.groupValues?.get(1)?.toFloatOrNull()?.coerceIn(0f, 1f) ?: 0.5f
    }

    private fun isSilent(chunk: ByteArray): Boolean {
        var sumSquares = 0L
        for (i in chunk.indices step 2) {
            val sample = (chunk[i].toInt() or (chunk[i + 1].toInt() shl 8)).toShort()
            sumSquares += sample * sample
        }
        val rms = Math.sqrt((sumSquares.toDouble()) / (chunk.size / 2))
        return rms < 500.0 // Silence threshold (PCM 16-bit)
    }

    // ── Notification helpers ──────────────────────────────────────────────────

    private fun createNotificationChannel() {
        val channel = NotificationChannel(
            CHANNEL_ID,
            "Archon Agent",
            NotificationManager.IMPORTANCE_LOW,
        ).apply { description = "On-device AI agent status" }

        val nm = getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(channel)
    }

    private fun buildNotification(text: String): Notification {
        val pendingIntent = PendingIntent.getActivity(
            this, 0,
            Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE,
        )
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("Archon Edge Agent")
            .setContentText(text)
            .setSmallIcon(android.R.drawable.ic_dialog_info)
            .setContentIntent(pendingIntent)
            .setOngoing(true)
            .build()
    }

    private fun updateNotification(text: String) {
        val nm = getSystemService(NotificationManager::class.java)
        nm.notify(NOTIFICATION_ID, buildNotification(text))
    }

    // ── List extensions ───────────────────────────────────────────────────────

    private fun List<ByteArray>.flatten(): List<Byte> = flatMap { it.toList() }

    // ── Constants ─────────────────────────────────────────────────────────────

    companion object {
        private const val TAG = "EdgeAgentService"
        private const val CHANNEL_ID = "archon_agent_channel"
        private const val NOTIFICATION_ID = 1001
        const val PREFS_NAME = "archon_prefs"
        const val PREF_MODEL_PATH = "model_path"
        const val PREF_TASK_MODE = "task_mode"
        const val PREF_CONFIDENCE_THRESHOLD = "confidence_threshold"
    }
}
