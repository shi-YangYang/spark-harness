package com.sparkharness.android.ui

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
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
        val focus = LocalFocusManager.current
        Row(
            Modifier.fillMaxWidth().padding(
                start = gutter, end = 6.dp, top = 4.dp, bottom = if (layout.compact) 4.dp else space,
            ),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            OutlinedTextField(
                value = query, onValueChange = { query = it }, singleLine = true,
                modifier = Modifier.weight(1f), shape = shape.medium,
                placeholder = { Text("搜索工作区名称") },
                leadingIcon = { Icon(Icons.Outlined.Search, null) },
                trailingIcon = if (query.isEmpty()) null else {
                    { Tool(Icons.Outlined.Close, "清空搜索") { query = "" } }
                },
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                keyboardActions = KeyboardActions(onSearch = { focus.clearFocus() }),
            )
            Tool(Icons.Outlined.Refresh, "刷新工作区", enabled) { desk.refresh(catalog = true) }
        }
        if (layout.inputOnly) return@Sheet
        if (desk.loading) LinearProgressIndicator(Modifier.fillMaxWidth())
        desk.error?.let { Banner(it, dismiss = { desk.error = null }) }
        key(query) {
            LazyColumn(Modifier.fillMaxWidth()) {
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
