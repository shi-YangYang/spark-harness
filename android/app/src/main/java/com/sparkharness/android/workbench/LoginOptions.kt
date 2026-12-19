package com.sparkharness.android.workbench

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.sparkharness.android.team.LoginMethods
import com.sparkharness.android.team.SparkException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

/** Read-only discovery, independent of credential submission and browser authorization. */
internal class LoginOptions(
    private val scope: CoroutineScope,
    private val read: suspend () -> LoginMethods,
    private val elapsed: () -> Long = { System.nanoTime() / 1_000_000 },
) {
    var dingTalk by mutableStateOf(false)
        private set
    var hint by mutableStateOf<String?>(null)
        private set
    private var polling: Job? = null
    private var due = elapsed()
    private var retry = FIRST_RETRY

    fun start() {
        if (polling?.isActive == true) return
        polling = scope.launch {
            while (isActive) {
                delay(due - elapsed())
                // A quick background/foreground cycle can also cancel an in-flight read.
                due = elapsed() + retry
                try {
                    val options = read()
                    ensureActive()
                    dingTalk = options.dingtalk
                    hint = null
                    retry = FIRST_RETRY
                    due = elapsed() + INTERVAL
                } catch (_: SparkException) {
                    ensureActive()
                    dingTalk = false
                    hint = "暂时无法获取登录方式，请检查网络。"
                    due = elapsed() + retry
                    retry = minOf(retry * 2, INTERVAL)
                }
            }
        }
    }

    fun disableDingTalk() {
        dingTalk = false
    }

    fun stop() {
        polling?.cancel()
    }

    private companion object {
        const val FIRST_RETRY = 30_000L
        const val INTERVAL = 120_000L
    }
}
