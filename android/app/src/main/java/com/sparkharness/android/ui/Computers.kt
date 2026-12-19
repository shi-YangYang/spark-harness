package com.sparkharness.android.ui

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.sparkharness.android.team.Computer
import com.sparkharness.android.workbench.Hub
import com.sparkharness.android.workbench.UNKNOWN_RESULT

@Composable
internal fun Computers(hub: Hub) {
    var signOut by remember { mutableStateOf(false) }
    val connecting = hub.checking && hub.computers.isEmpty() && hub.hint == null
    Column(Modifier.fillMaxSize()) {
        Header("我的电脑", hub.account?.let { "@${it.handle}" }) {
            TextButton({ signOut = true }) { Text("退出登录") }
        }
        Column(
            Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(vertical = 12.dp),
            verticalArrangement = if (hub.computers.isEmpty()) Arrangement.Center else Arrangement.Top,
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            when {
                connecting -> Empty("正在查找在线电脑…", loading = true)
                hub.computers.isEmpty() -> {
                    Empty(
                        if (hub.hint == null) "还没有在线电脑" else "暂时无法连接",
                        hub.hint ?: "在电脑上打开 Spark Harness，登录同一账号。\n在「设置 → 手机连接」中允许连接。",
                        Icons.Outlined.Computer,
                    )
                    hub.selected?.let { Label("${it.name} · ${it.id.take(8)}", Modifier.padding(horizontal = gutter)) }
                    if (hub.seat.uncertain) Banner(UNKNOWN_RESULT)
                    Spacer(Modifier.height(18.dp))
                    Primary("刷新", !hub.checking, hub.checking, Modifier.widthIn(min = 146.dp)) { hub.refreshComputers() }
                }
                else -> {
                    hub.hint?.let { Banner(it) }
                    if (hub.seat.uncertain) Banner(UNKNOWN_RESULT)
                    ComputerChoices(hub) {}
                }
            }
        }
        Label(hub.origin, Modifier.align(Alignment.CenterHorizontally).padding(gutter))
    }
    if (signOut) SignOut(hub) { signOut = false }
}

@Composable
internal fun ComputerChoices(hub: Hub, dismiss: () -> Unit) {
    var switching by remember { mutableStateOf<Computer?>(null) }
    Row(Modifier.fillMaxWidth().padding(start = gutter, end = 6.dp), verticalAlignment = Alignment.CenterVertically) {
        Label("在线电脑 · ${hub.computers.size}", Modifier.weight(1f))
        Tool(Icons.Outlined.Refresh, "刷新电脑", !hub.checking) { hub.refreshComputers() }
    }
    if (hub.checking) LinearProgressIndicator(Modifier.fillMaxWidth())
    hub.computers.forEach { item ->
        val current = hub.selected?.id == item.id
        RowAction(
            item.name, Icons.Outlined.Computer, item.id.take(8),
            enabled = !hub.checking && hub.desk?.locked != true,
            trailing = {
                when {
                    current && hub.desk != null -> Label("已连接", color = ink.tertiary)
                    current && hub.checking -> Label("连接中")
                    else -> Icon(Icons.Outlined.ChevronRight, null, tint = ink.onSurfaceVariant)
                }
            },
        ) {
            if (!current && (hub.seat.hasDrafts || hub.seat.uncertain || hub.desk?.chat?.attachment != null ||
                        hub.desk?.toAttach != null)) {
                switching = item
            } else {
                dismiss()
                hub.select(item)
            }
        }
    }
    Text(
        "可在电脑版「设置 → 手机连接」核对名称和编号。",
        Modifier.padding(gutter), style = type.bodySmall, color = ink.onSurfaceVariant,
    )
    switching?.let { item ->
        Confirmation(
            "切换到${item.name}？", "切换后会清除当前电脑的草稿和附件。已提交的任务会继续运行。", "切换",
            dismiss = { switching = null },
        ) {
            switching = null
            dismiss()
            hub.select(item)
        }
    }
}

@Composable
internal fun SignOut(hub: Hub, dismiss: () -> Unit) {
    Confirmation(
        "退出登录？", "将断开电脑，清除手机上的登录信息和草稿。已提交的任务不会停止。", "退出登录", dismiss,
    ) {
        dismiss()
        hub.logout()
    }
}
