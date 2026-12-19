package com.sparkharness.android.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import com.sparkharness.android.workbench.Desktop
import com.sparkharness.android.workbench.Hub
import com.sparkharness.android.workbench.Page
import com.sparkharness.android.workbench.WorkspaceChoice

@Composable
internal fun WorkspaceHeader(hub: Hub, desk: Desktop, open: (Menu) -> Unit, search: () -> Unit) {
    val files = desk.page == Page.FILES
    val workspace = desk.workspace
    Row(
        Modifier.fillMaxWidth().heightIn(min = 66.dp).padding(start = 12.dp, end = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Row(
            Modifier.weight(1f).clip(shape.medium).clickable(
                enabled = !desk.locked, role = Role.Button, onClickLabel = "切换工作区",
            ) { open(Menu.WORKSPACES) }.padding(horizontal = 4.dp, vertical = 6.dp),
            horizontalArrangement = Arrangement.spacedBy(9.dp), verticalAlignment = Alignment.CenterVertically,
        ) {
            if (files) Icon(Icons.Outlined.FolderOpen, null, Modifier.size(30.dp), tint = ink.primary)
            else Flame(35.dp)
            Column(Modifier.weight(1f)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Heading(workspace?.name ?: "选择工作区", Modifier.weight(1f, fill = false))
                    Icon(Icons.Outlined.ExpandMore, "切换工作区", Modifier.size(21.dp), tint = ink.onSurfaceVariant)
                }
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Dot()
                    val connection = hub.selectedLabel?.let { "$it · 已连接" } ?: "已连接"
                    Label(workspace?.qualify(connection) ?: connection)
                }
            }
        }
        if (workspace != null) {
            Tool(Icons.Outlined.Search, if (files) "搜索文件" else "搜索会话", !desk.locked, action = search)
        }
        Tool(Icons.Outlined.MoreVert, "更多操作", !desk.locked) { open(Menu.ACTIONS) }
    }
}

@Composable
internal fun SearchHeader(
    value: String, name: String, workspace: WorkspaceChoice?, focusOnOpen: Boolean,
    edit: (String) -> Unit, dismiss: () -> Unit,
) {
    val focus = remember { FocusRequester() }
    val manager = LocalFocusManager.current
    if (focusOnOpen) LaunchedEffect(Unit) { focus.requestFocus() }
    Row(
        Modifier.fillMaxWidth().heightIn(min = 60.dp).padding(horizontal = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Tool(Icons.AutoMirrored.Outlined.ArrowBack, "退出搜索", action = dismiss)
        BasicTextField(
            value = value, onValueChange = edit, singleLine = true,
            modifier = Modifier.weight(1f).focusRequester(focus).semantics { contentDescription = name },
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
            keyboardActions = KeyboardActions(onSearch = { manager.clearFocus() }),
            textStyle = type.bodyLarge.copy(color = ink.onSurface), cursorBrush = SolidColor(ink.primary),
            decorationBox = { field ->
                Column(Modifier.fillMaxWidth().heightIn(min = 48.dp), verticalArrangement = Arrangement.Center) {
                    if (workspace?.sameName == true) Label(workspace.label)
                    Box(contentAlignment = Alignment.CenterStart) {
                        if (value.isEmpty()) Text(name, style = type.bodyLarge, color = ink.onSurfaceVariant)
                        field()
                    }
                }
            },
        )
        if (value.isNotEmpty()) Tool(Icons.Outlined.Close, "清空搜索") {
            edit("")
            focus.requestFocus()
        }
    }
}

@Composable
internal fun MissingWorkspace(desk: Desktop, open: (Menu) -> Unit) {
    val available = desk.overview.workspaces.isNotEmpty()
    Empty(
        if (available) "选择工作区" else "还没有工作区",
        if (available) "原工作区已关闭。" else "在电脑上打开一个项目文件夹，再刷新这里。",
        Icons.Outlined.FolderOpen, button = if (available) "选择工作区" else "刷新工作区",
    ) {
        if (available) open(Menu.WORKSPACES) else desk.refresh(catalog = true)
    }
}
