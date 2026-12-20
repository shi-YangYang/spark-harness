package com.sparkharness.android.ui

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.Logout
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.unit.dp
import com.sparkharness.android.BuildConfig
import com.sparkharness.android.workbench.Desktop
import com.sparkharness.android.workbench.Hub
import com.sparkharness.android.workbench.Page
import com.sparkharness.android.workbench.TaskReminders

@Composable
internal fun Profile(hub: Hub, desk: Desktop, open: (Menu) -> Unit) {
    val account = hub.account ?: return
    val computer = hub.selectedLabel ?: return
    var logout by remember { mutableStateOf(false) }
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
        Header("我的")
        Row(
            Modifier.fillMaxWidth().padding(horizontal = gutter, vertical = space),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            Flame(54.dp)
            Column(Modifier.weight(1f)) {
                val handle = "@${account.handle}"
                val name = account.displayName?.takeUnless { it.removePrefix("@").equals(account.handle, ignoreCase = true) }
                Text(name ?: handle, style = type.headlineSmall)
                if (name != null) Text(handle, style = type.bodyMedium, color = ink.onSurfaceVariant)
            }
        }
        Surface(
            modifier = Modifier.fillMaxWidth().padding(horizontal = gutter, vertical = space),
            color = ink.surfaceContainerLow, shape = shape.large,
        ) {
            Column {
                RowAction(
                    "切换电脑", Icons.Outlined.Computer, "$computer · 已连接", trailing = { Chevron() },
                ) { open(Menu.COMPUTERS) }
                HorizontalDivider(Modifier.padding(horizontal = gutter), color = ink.outlineVariant, thickness = .5.dp)
                RowAction(
                    "切换工作区", Icons.Outlined.FolderOpen, desk.workspace?.label ?: "未选择", trailing = { Chevron() },
                ) { open(Menu.WORKSPACES) }
            }
        }
        Surface(
            modifier = Modifier.fillMaxWidth().padding(horizontal = gutter),
            color = ink.surfaceContainerLow, shape = shape.large,
        ) {
            Column {
                ReminderRow(hub, desk)
                HorizontalDivider(Modifier.padding(horizontal = gutter), color = ink.outlineVariant, thickness = .5.dp)
                RowAction("用量", Icons.Outlined.BarChart, trailing = { Chevron() }) { desk.openPage(Page.USAGE) }
            }
        }
        Spacer(Modifier.height(14.dp))
        RowAction("退出登录", Icons.AutoMirrored.Outlined.Logout, tint = ink.error) { logout = true }
        Spacer(Modifier.height(24.dp))
        Label("Spark Harness · ${BuildConfig.VERSION_NAME}", Modifier.align(Alignment.CenterHorizontally).padding(gutter))
    }
    if (logout) SignOut(hub) { logout = false }
}

@Composable
private fun ReminderRow(hub: Hub, desk: Desktop) {
    val context = LocalContext.current
    val reminders = hub.reminders
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { allowed ->
        if (hub.desk === desk) hub.enableReminders(allowed)
    }
    val detail = when {
        !desk.eventDriven -> TaskReminders.UNSUPPORTED
        reminders.hint != null -> reminders.hint
        else -> "开启后通知常驻"
    }
    RowAction(
        "任务提醒", Icons.Outlined.Notifications, detail, enabled = desk.eventDriven,
        trailing = {
            Switch(
                checked = reminders.enabled, onCheckedChange = null, enabled = desk.eventDriven,
                modifier = Modifier.semantics { stateDescription = if (reminders.enabled) "已开启" else "已关闭" },
            )
        },
    ) {
        when {
            reminders.enabled -> reminders.disable()
            Build.VERSION.SDK_INT >= 33 && context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) !=
                PackageManager.PERMISSION_GRANTED -> permission.launch(Manifest.permission.POST_NOTIFICATIONS)
            else -> hub.enableReminders(true)
        }
    }
    if (reminders.needsPermission && desk.eventDriven) {
        TextButton(
            modifier = Modifier.padding(horizontal = gutter),
            onClick = {
                try {
                    context.startActivity(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                        .putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName))
                } catch (_: RuntimeException) {
                    desk.error = "请在系统设置中打开 Spark 的通知。"
                }
            },
        ) { Text("打开通知设置") }
    }
}
