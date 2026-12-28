package com.sparkharness.android.ui

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextAlign
import com.sparkharness.android.workbench.Desktop
import com.sparkharness.android.workbench.matching

@Composable
internal fun WorkspacePicker(desk: Desktop, dismiss: () -> Unit) {
    var query by remember { mutableStateOf("") }
    val workspaces = desk.workspaces
    val current = desk.seat.workspace
    val results = remember(workspaces, current, query) {
        workspaces.matching(query).sortedByDescending { it.id == current }
    }
    val enabled = !desk.loading && !desk.locked
    Sheet("切换工作区", dismiss, scrollContent = false, hasInput = true) { layout ->
        PickerSearch("工作区", query, { query = it }, layout.compact, enabled) { desk.refresh(catalog = true) }
        if (layout.inputOnly) return@Sheet
        if (desk.loading) LinearProgressIndicator(Modifier.fillMaxWidth())
        desk.error?.let { Banner(it, dismiss = { desk.error = null }) }
        key(query) {
            LazyColumn(if (workspaces.size > 10) Modifier.fillMaxSize() else Modifier.fillMaxWidth()) {
                when {
                    results.isEmpty() && layout.compact -> item {
                        Text(
                            if (workspaces.isEmpty()) "电脑上还没有工作区，请先在电脑上打开项目文件夹。" else "没有匹配的工作区",
                            Modifier.fillMaxWidth().padding(gutter), style = type.bodyLarge,
                            textAlign = TextAlign.Center, color = ink.onSurfaceVariant,
                        )
                    }
                    workspaces.isEmpty() -> item {
                        Empty("电脑上还没有工作区", "在电脑上打开项目文件夹，再刷新这里。", Icons.Outlined.FolderOpen)
                    }
                    results.isEmpty() -> item {
                        Empty("没有匹配的工作区", "换个名称试试。", Icons.Outlined.Search)
                    }
                    else -> items(results, key = { it.id }) { workspace ->
                        val selected = workspace.id == current
                        RowAction(
                            workspace.label, Icons.Outlined.Folder, enabled = enabled,
                            tint = if (selected) ink.primary else ink.onSurface,
                            trailing = {
                                if (selected) Icon(Icons.Outlined.Check, "当前工作区", tint = ink.primary)
                            },
                        ) {
                            dismiss()
                            desk.changeWorkspace(workspace.id)
                        }
                    }
                }
            }
        }
    }
}
