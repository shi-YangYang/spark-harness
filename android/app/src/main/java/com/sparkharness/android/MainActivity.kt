package com.sparkharness.android

import android.app.Application
import android.os.Build
import android.os.Bundle
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.sparkharness.android.team.TeamClient
import com.sparkharness.android.ui.SparkApp
import com.sparkharness.android.workbench.Hub

class MainActivity : ComponentActivity() {
    private val model: SparkModel by viewModels()

    override fun onCreate(savedInstanceState: Bundle?) {
        if (!BuildConfig.DEBUG) window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        super.onCreate(savedInstanceState)
        if (Build.VERSION.SDK_INT >= 33) setRecentsScreenshotEnabled(false)
        enableEdgeToEdge()
        setContent { SparkApp(model.hub) }
    }

    override fun onStart() {
        super.onStart()
        model.hub.resume()
    }

    override fun onStop() {
        if (!isChangingConfigurations) model.hub.pause()
        super.onStop()
    }
}

class SparkModel(application: Application) : AndroidViewModel(application) {
    internal val hub = Hub(TeamClient(application), viewModelScope)
}
