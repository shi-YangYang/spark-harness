package com.sparkharness.android.ui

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
import androidx.compose.ui.unit.dp
import com.sparkharness.android.BuildConfig
import com.sparkharness.android.workbench.Desktop
import com.sparkharness.android.workbench.Hub
import com.sparkharness.android.workbench.Page

@Composable
internal fun Profile(hub: Hub, desk: Desktop, open: (Menu) -> Unit) {
    val account = hub.account ?: return
    val computer = hub.selected ?: return
    var logout by remember { mutableStateOf(false) }
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
        Header("我的")
        Row(
            Modifier.fillMaxWidth().padding(horizontal = gutter, vertical = 14.dp),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            Flame(54.dp)
            Column(Modifier.weight(1f)) {
                Text(account.displayName ?: "@${account.handle}", style = type.headlineSmall)
                if (account.displayName != null) Text("@${account.handle}", style = type.bodyMedium, color = ink.onSurfaceVariant)
                Text(hub.origin, style = type.bodySmall, color = ink.onSurfaceVariant)
            }
        }
        Surface(
            modifier = Modifier.fillMaxWidth().padding(horizontal = gutter, vertical = 14.dp),
            color = ink.surfaceContainerLow, shape = shape.large,
        ) {
            Column {
                RowAction(
                    "切换电脑", Icons.Outlined.Computer, "${computer.name} · ${computer.id.take(8)}",
                    trailing = { Dot(); Label("已连接", color = ink.tertiary); Chevron() },
                ) { open(Menu.COMPUTERS) }
                HorizontalDivider(Modifier.padding(horizontal = gutter), color = ink.outlineVariant, thickness = .5.dp)
                RowAction(
                    "切换工作区", Icons.Outlined.FolderOpen, desk.workspace?.label ?: "未选择", trailing = { Chevron() },
                ) { open(Menu.WORKSPACES) }
            }
        }
        RowAction("用量", Icons.Outlined.BarChart, "这台电脑的 Token 用量", trailing = { Chevron() }) {
            desk.openPage(Page.USAGE)
        }
        RowAction("退出登录", Icons.AutoMirrored.Outlined.Logout, tint = ink.error) { logout = true }
        Spacer(Modifier.height(24.dp))
        Label("Spark Harness · ${BuildConfig.VERSION_NAME}", Modifier.align(Alignment.CenterHorizontally).padding(gutter))
    }
    if (logout) SignOut(hub) { logout = false }
}
