package com.sparkharness.android.ui

import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.dp
import com.sparkharness.android.workbench.*

@Composable
internal fun SparkApp(hub: Hub) {
    val resolver = LocalContext.current.applicationContext.contentResolver
    // Keep one stable activity-result registration even while returning through the account gate.
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri == null) hub.document(null)
        else hub.document { kind -> readDocument(resolver, uri, kind) }
    }
    SparkTheme {
        Surface(Modifier.fillMaxSize()) {
            Box(Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.safeDrawing), contentAlignment = Alignment.TopCenter) {
                val desk = hub.desk
                when (hub.auth) {
                    Auth.START, Auth.EXIT, Auth.RETRY -> Opening(hub)
                    Auth.SIGNED_OUT, Auth.PASSWORD, Auth.DINGTALK -> SignIn(hub)
                    Auth.SIGNED_IN -> if (desk == null) {
                        Box(Modifier.widthIn(max = 580.dp).fillMaxSize()) { Computers(hub) }
                    } else key(desk) {
                        WorkbenchScreen(hub, desk) { kind ->
                            if (desk.editor?.beginImport(kind) == true) {
                                try {
                                    picker.launch(
                                        if (kind == ImportKind.TEXT) arrayOf("text/*", "application/json", "application/xml")
                                        else arrayOf("image/jpeg", "image/png", "image/webp"),
                                    )
                                } catch (_: RuntimeException) {
                                    hub.document(null)
                                    desk.error = "无法打开系统文件选择器。"
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

private class Tab(val page: Page, val label: String, val icon: ImageVector)
private val tabs = listOf(
    Tab(Page.SESSIONS, "会话", Icons.Outlined.ChatBubbleOutline),
    Tab(Page.FILES, "工作区", Icons.Outlined.Folder),
    Tab(Page.FRIENDS, "好友", Icons.Outlined.PeopleAlt),
    Tab(Page.PROFILE, "我的", Icons.Outlined.PersonOutline),
)
internal enum class Menu { WORKSPACES, COMPUTERS, ACTIONS }

@Composable
private fun WorkbenchScreen(hub: Hub, desk: Desktop, pick: (ImportKind) -> Unit) {
    val page = desk.page
    val keyboard = WindowInsets.ime.getBottom(LocalDensity.current) > 0
    val showNav = !keyboard && tabs.any { it.page == page } && desk.seat.recipient == null
    var sheet by remember { mutableStateOf<Menu?>(null) }
    val open: (Menu) -> Unit = {
        sheet = it
        if (it == Menu.COMPUTERS) hub.refreshComputers()
    }
    val dismiss: () -> Unit = { sheet = null }
    BackHandler(enabled = desk.canGoBack || desk.locked) { desk.back() }
    BoxWithConstraints(Modifier.fillMaxSize(), contentAlignment = Alignment.TopCenter) {
        val rail = showNav && maxWidth >= 600.dp
        val editorOpen = desk.editor != null || desk.agent?.authorized == true
        val sideNotice = editorOpen && maxHeight < 132.dp && maxWidth >= 480.dp
        Row(Modifier.widthIn(max = if (rail) 864.dp else 760.dp).fillMaxSize()) {
            if (rail) {
                NavigationRail(windowInsets = WindowInsets(0, 0, 0, 0)) {
                    Column(Modifier.verticalScroll(rememberScrollState())) {
                        tabs.forEach { tab ->
                            NavigationRailItem(
                                selected = page == tab.page, icon = { Icon(tab.icon, null) }, label = { Text(tab.label) },
                                enabled = !desk.locked, onClick = { desk.openPage(tab.page) },
                            )
                        }
                    }
                }
            }
            Column(Modifier.weight(1f).fillMaxHeight()) {
                EditorNotice(sideNotice, Modifier.weight(1f).fillMaxWidth(), notice = {
                    if (sideNotice) {
                        Box(Modifier.verticalScroll(rememberScrollState())) { WorkbenchNotice(desk) }
                    } else WorkbenchNotice(desk)
                }) {
                    Column(Modifier.fillMaxSize()) {
                        if (desk.work == Work.WRITE) LinearProgressIndicator(Modifier.fillMaxWidth())
                        BoxWithConstraints(Modifier.weight(1f).fillMaxWidth()) {
                            val layout = EditorLayout(
                                maxHeight, LocalDensity.current.fontScale, page, keyboard,
                                desk.editor?.attachment != null, desk.chat?.prompt != null,
                            )
                            when (page) {
                                Page.SESSIONS -> SessionList(hub, desk, open)
                                Page.DRAFT -> desk.firstMessage?.let { first -> key(first) { DraftScreen(desk, first, layout, pick) } }
                                Page.CHAT -> desk.chat?.let { chat -> key(chat) { Conversation(desk, chat, layout, pick) } }
                                Page.FILES -> FilesScreen(hub, desk, open)
                                Page.PREVIEW -> PreviewScreen(desk)
                                Page.FRIENDS -> FriendsScreen(desk)
                                Page.AGENT -> desk.agent?.let { agent -> key(agent) { AgentScreen(desk, agent, layout) } }
                                Page.PROFILE -> Profile(hub, desk, open)
                                Page.USAGE -> UsageScreen(hub, desk)
                            }
                        }
                    }
                }
                if (showNav && !rail) {
                    HorizontalDivider(thickness = .5.dp, color = ink.outlineVariant)
                    NavigationBar(
                        containerColor = ink.surface, windowInsets = WindowInsets(0, 0, 0, 0), tonalElevation = 0.dp,
                    ) {
                        tabs.forEach { tab ->
                            NavigationBarItem(
                                selected = page == tab.page, enabled = !desk.locked,
                                icon = { Icon(tab.icon, null, Modifier.size(23.dp)) },
                                label = { Text(tab.label, style = type.labelSmall) },
                                colors = NavigationBarItemDefaults.colors(
                                    selectedIconColor = ink.primary, selectedTextColor = ink.primary,
                                    indicatorColor = ink.primaryContainer, unselectedTextColor = ink.onSurfaceVariant,
                                ),
                                onClick = { desk.openPage(tab.page) },
                            )
                        }
                    }
                }
            }
        }
    }
    when (sheet) {
        Menu.COMPUTERS -> Sheet("切换电脑", dismiss) { ComputerChoices(hub, dismiss) }
        Menu.WORKSPACES -> WorkspacePicker(desk, dismiss)
        Menu.ACTIONS -> Sheet("更多操作", dismiss) {
            RowAction("切换电脑", Icons.Outlined.Computer, hub.selectedLabel) { open(Menu.COMPUTERS) }
            RowAction("刷新", Icons.Outlined.Refresh, enabled = desk.canRefreshManually) {
                dismiss()
                desk.refresh(catalog = true)
            }
        }
        null -> Unit
    }
}

@Composable
private fun WorkbenchNotice(desk: Desktop) {
    if (desk.seat.uncertain) {
        Banner(
            if (desk.page == Page.DRAFT) "会话可能已创建，请返回会话列表核对。" else UNKNOWN_RESULT,
            button = "已核对",
            action = { desk.seat.uncertain = false; desk.refresh(catalog = true) },
        )
    } else if (desk.error != null && desk.agent?.unavailable != true) {
        val retry = desk.retryPage
        Banner(
            desk.error.orEmpty(), button = if (retry != null) "重试" else "刷新",
            action = {
                if (retry != null) desk.more(retry, automatic = false) else desk.refresh(catalog = true)
            },
            dismiss = { desk.error = null },
        )
    } else {
        desk.seat.notice?.let { Banner(it, false, dismiss = { desk.seat.notice = null }) }
    }
}
