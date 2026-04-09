package com.archon.edge

import android.os.Bundle
import android.widget.ArrayAdapter
import androidx.appcompat.app.AppCompatActivity
import androidx.core.widget.addTextChangedListener
import com.archon.edge.databinding.ActivitySettingsBinding

/**
 * SettingsActivity — Configuration screen for the Edge Agent.
 *
 * Controls:
 *  - Model path (file picker or text entry)
 *  - Task mode (8-class spinner matching automation/task-classifier.ts)
 *  - Confidence threshold (SeekBar 0–100%, stored as Float 0.0–1.0)
 */
class SettingsActivity : AppCompatActivity() {

    private lateinit var binding: ActivitySettingsBinding

    private val taskModes = listOf(
        "code_write", "code_review", "bug_fix", "test_run",
        "doc_update", "comms", "research", "noise"
    )

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        binding = ActivitySettingsBinding.inflate(layoutInflater)
        setContentView(binding.root)

        supportActionBar?.setDisplayHomeAsUpEnabled(true)
        title = getString(R.string.title_settings)

        loadPreferences()
        setupUi()
    }

    override fun onSupportNavigateUp(): Boolean {
        onBackPressedDispatcher.onBackPressed()
        return true
    }

    // ── Load from SharedPreferences ───────────────────────────────────────────

    private fun loadPreferences() {
        val prefs = getSharedPreferences(EdgeAgentService.PREFS_NAME, MODE_PRIVATE)

        binding.etModelPath.setText(
            prefs.getString(EdgeAgentService.PREF_MODEL_PATH, "")
        )

        val savedMode = prefs.getString(EdgeAgentService.PREF_TASK_MODE, "research") ?: "research"
        val modeIndex = taskModes.indexOf(savedMode).coerceAtLeast(0)
        binding.spinnerTaskMode.setSelection(modeIndex)

        val savedThreshold = prefs.getFloat(EdgeAgentService.PREF_CONFIDENCE_THRESHOLD, 0.6f)
        binding.seekBarConfidence.progress = (savedThreshold * 100).toInt()
        binding.tvConfidenceValue.text = "${(savedThreshold * 100).toInt()}%"
    }

    // ── UI Setup ──────────────────────────────────────────────────────────────

    private fun setupUi() {
        // Task mode spinner
        val adapter = ArrayAdapter(this, android.R.layout.simple_spinner_item, taskModes)
        adapter.setDropDownViewResource(android.R.layout.simple_spinner_dropdown_item)
        binding.spinnerTaskMode.adapter = adapter

        // Model path text
        binding.etModelPath.addTextChangedListener { text ->
            saveString(EdgeAgentService.PREF_MODEL_PATH, text?.toString() ?: "")
        }

        // Task mode spinner
        binding.spinnerTaskMode.setOnItemSelectedListener(
            object : android.widget.AdapterView.OnItemSelectedListener {
                override fun onItemSelected(
                    parent: android.widget.AdapterView<*>,
                    view: android.view.View?,
                    position: Int,
                    id: Long,
                ) {
                    saveString(EdgeAgentService.PREF_TASK_MODE, taskModes[position])
                }

                override fun onNothingSelected(parent: android.widget.AdapterView<*>) = Unit
            }
        )

        // Confidence threshold seekbar
        binding.seekBarConfidence.setOnSeekBarChangeListener(
            object : android.widget.SeekBar.OnSeekBarChangeListener {
                override fun onProgressChanged(
                    seekBar: android.widget.SeekBar?,
                    progress: Int,
                    fromUser: Boolean,
                ) {
                    binding.tvConfidenceValue.text = "$progress%"
                    if (fromUser) {
                        saveFloat(EdgeAgentService.PREF_CONFIDENCE_THRESHOLD, progress / 100f)
                    }
                }

                override fun onStartTrackingTouch(seekBar: android.widget.SeekBar?) = Unit
                override fun onStopTrackingTouch(seekBar: android.widget.SeekBar?) = Unit
            }
        )
    }

    // ── Persistence helpers ───────────────────────────────────────────────────

    private fun saveString(key: String, value: String) {
        getSharedPreferences(EdgeAgentService.PREFS_NAME, MODE_PRIVATE)
            .edit().putString(key, value).apply()
    }

    private fun saveFloat(key: String, value: Float) {
        getSharedPreferences(EdgeAgentService.PREFS_NAME, MODE_PRIVATE)
            .edit().putFloat(key, value).apply()
    }
}
