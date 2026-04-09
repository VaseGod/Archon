package com.archon.edge

import android.app.Application
import android.util.Log

/**
 * Application subclass — minimal setup for Archon Edge.
 */
class ArchonApp : Application() {
    override fun onCreate() {
        super.onCreate()
        Log.i("ArchonApp", "Archon Edge Agent starting")
    }
}
