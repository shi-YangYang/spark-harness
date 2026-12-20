package com.sparkharness.android

import android.app.Application
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import com.sparkharness.android.team.TeamClient
import com.sparkharness.android.ui.SparkApp
import com.sparkharness.android.workbench.Hub
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob

class MainActivity : ComponentActivity() {
    private val hub get() = (application as SparkApplication).hub

    override fun onCreate(savedInstanceState: Bundle?) {
        if (!BuildConfig.DEBUG) window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        super.onCreate(savedInstanceState)
        if (Build.VERSION.SDK_INT >= 33) setRecentsScreenshotEnabled(false)
        enableEdgeToEdge()
        if (savedInstanceState == null) notice(intent)
        setContent { SparkApp(hub) }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        notice(intent)
    }

    private fun notice(intent: Intent) {
        val action = intent.action ?: return
        if (action.startsWith(OPEN_TASK)) hub.openNotice(action.removePrefix(OPEN_TASK))
    }

    override fun onStart() {
        super.onStart()
        hub.resume()
    }

    override fun onStop() {
        if (!isChangingConfigurations) hub.pause()
        super.onStop()
    }

    override fun onDestroy() {
        if (!isChangingConfigurations) hub.clearLoginName()
        super.onDestroy()
    }
}

/** One identity and one selected link shared with the opt-in service, even
 * when Android destroys the Activity. No service is started on launch. */
class SparkApplication : Application() {
    internal val hub by lazy {
        Hub(TeamClient(this), CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate), TaskNotifications(this))
    }
}
