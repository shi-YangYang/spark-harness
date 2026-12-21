package com.sparkharness.android

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.graphics.drawable.Icon
import android.os.Build
import android.os.IBinder
import com.sparkharness.android.workbench.Alert
import com.sparkharness.android.workbench.NOTICE_LIFETIME
import com.sparkharness.android.workbench.NotificationPort
import com.sparkharness.android.workbench.TaskReminders

internal const val OPEN_TASK = "spark.open-task."
private const val START = "spark.start."
private const val STOP = "spark.stop."
private const val CONNECTION = "task-connection"
private const val TASKS = "task-status"
private const val FOREGROUND_ID = 1

private fun Context.open(action: String? = null): PendingIntent {
    val intent = Intent(this, MainActivity::class.java)
        .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        .setAction(action)
    return PendingIntent.getActivity(this, 0, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
}

private fun Context.notification(channel: String, title: String) =
    Notification.Builder(this, channel)
        .setContentTitle(title)
        .setSmallIcon(R.drawable.spark)
        .setVisibility(Notification.VISIBILITY_SECRET)
        .setCategory(Notification.CATEGORY_STATUS)
        .apply {
            if (Build.VERSION.SDK_INT >= 29) setAllowSystemGeneratedContextualActions(false)
        }

internal class TaskNotifications(private val app: Context) : NotificationPort {
    private val manager = requireNotNull(app.getSystemService(NotificationManager::class.java))

    init {
        // Process death invalidates all navigation tickets. Never restore a
        // service or open a pre-death notification against a restored login.
        runCatching {
            manager.activeNotifications.filter { it.tag == TASKS }.forEach { manager.cancel(TASKS, it.id) }
        }
    }

    override fun permitted(): Boolean {
        if (Build.VERSION.SDK_INT >= 33 &&
            app.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return false
        return try {
            if (!manager.areNotificationsEnabled()) return false
            if (manager.getNotificationChannel(CONNECTION) == null || manager.getNotificationChannel(TASKS) == null) {
                manager.createNotificationChannels(listOf(
                    NotificationChannel(CONNECTION, "任务提醒连接", NotificationManager.IMPORTANCE_LOW).apply {
                        setShowBadge(false)
                    },
                    NotificationChannel(TASKS, "任务进展", NotificationManager.IMPORTANCE_DEFAULT),
                ))
            }
            listOf(CONNECTION, TASKS).all {
                (manager.getNotificationChannel(it)?.importance ?: NotificationManager.IMPORTANCE_NONE) >
                    NotificationManager.IMPORTANCE_NONE
            }
        } catch (_: RuntimeException) { false }
    }

    override fun start(run: String): Boolean = try {
        app.startForegroundService(Intent(app, TaskService::class.java).setAction(START + run)) != null
    } catch (_: RuntimeException) { false }

    override fun stop() {
        runCatching { app.stopService(Intent(app, TaskService::class.java)) }
    }

    override fun show(id: Int, token: String, alert: Alert): Boolean {
        if (Build.VERSION.SDK_INT >= 33 &&
            app.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return false
        return try {
            val notice = app.notification(TASKS, alert.title)
                .setContentText("点按查看会话")
                .setContentIntent(app.open(OPEN_TASK + token))
                .setTimeoutAfter(NOTICE_LIFETIME)
                .setAutoCancel(true)
                .build()
            manager.notify(TASKS, id, notice)
            true
        } catch (_: RuntimeException) { false }
    }

    override fun dismiss(id: Int) {
        runCatching { manager.cancel(TASKS, id) }
    }
}

/** Visible lifetime for one user-authorized cross-device conversation link.
 * The existing Hub owns the connection; never log in or reconnect here. */
class TaskService : Service() {
    private val reminders get() = (application as SparkApplication).hub.reminders
    private var generation: String? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val key = reminders.run
        if (key == null) {
            stopSelf(startId)
        } else if (intent?.action == STOP + key) {
            reminders.disable()
        } else if (intent?.action == START + key) {
            generation = key
            try {
                val stop = PendingIntent.getService(
                    this, 0, Intent(this, TaskService::class.java).setAction(STOP + key), PendingIntent.FLAG_IMMUTABLE,
                )
                val notification = notification(CONNECTION, "任务提醒已开启")
                    .setContentText("正在接收电脑上的任务进展")
                    .setContentIntent(open())
                    .setDeleteIntent(stop)
                    .addAction(Notification.Action.Builder(Icon.createWithResource(this, R.drawable.spark), "关闭提醒", stop).build())
                    .setShowWhen(false)
                    .setOngoing(true)
                    .setOnlyAlertOnce(true)
                    .apply {
                        if (Build.VERSION.SDK_INT >= 31) {
                            setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
                        }
                    }
                    .build()
                if (Build.VERSION.SDK_INT >= 34) {
                    startForeground(FOREGROUND_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_REMOTE_MESSAGING)
                } else startForeground(FOREGROUND_ID, notification)
            } catch (_: RuntimeException) {
                reminders.disable(TaskReminders.UNAVAILABLE)
                stopSelf(startId)
            }
        }
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        stopForeground(STOP_FOREGROUND_REMOVE)
        if (generation != null && reminders.run == generation) reminders.disable(TaskReminders.UNAVAILABLE)
        super.onDestroy()
    }
}
