package com.sparkharness.android.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.sparkharness.android.team.AccessRequest
import com.sparkharness.android.team.Friend
import com.sparkharness.android.team.FriendKind
import com.sparkharness.android.team.FriendMessage
import com.sparkharness.android.workbench.Agent
import com.sparkharness.android.workbench.Desktop
import com.sparkharness.android.workbench.FriendLog
import com.sparkharness.android.workbench.Work

@Composable
internal fun FriendsScreen(desk: Desktop) {
    val people = desk.people
    val list = people.list
    val rows = list.rows
    val position = list.position
    val query = people.query
    var focusSearch by remember(people) { mutableStateOf(false) }
    Column(Modifier.fillMaxSize()) {
        if (query != null) {
            SearchHeader(query, "昵称或账号", null, focusSearch, people::search, desk::back)
        } else Header("好友") {
            if (people.canSearch && rows.isNotEmpty()) {
                Tool(Icons.Outlined.Search, "搜索好友", !desk.locked) {
                    focusSearch = true
                    people.search("")
                }
            }
            if (list.paged || !list.loaded && !desk.loading && desk.error == null) {
                Tool(Icons.Outlined.Refresh, "刷新好友", desk.canRefreshManually) { desk.refresh() }
            }
        }
        HorizontalDivider(thickness = .5.dp, color = ink.outlineVariant)
        if (desk.loading) LinearProgressIndicator(Modifier.fillMaxWidth())
        PagedColumn(
            desk, position, list.hasMore, Modifier.fillMaxSize(), PaddingValues(vertical = 8.dp),
            followFirstKey = if (query == null && !list.paged) rows.firstOrNull()?.id else null,
        ) {
            if (list.loaded && rows.isEmpty()) {
                item {
                    if (query.isNullOrBlank()) Empty("暂无好友", "在电脑的「好友」中添加好友。", Icons.Outlined.PeopleAlt)
                    else Empty("没有匹配的好友", icon = Icons.Outlined.Search)
                }
            }
            items(rows, key = { it.id }) { friend ->
                FriendRow(friend, desk.seat.friendDrafts[friend.id]?.text) { desk.openAgent(friend, position) }
            }
        }
    }
}

private fun FriendMessage.author(friendName: String? = null) = when {
    kind == FriendKind.ASK -> if (mine) "我" else friendName ?: "好友"
    mine -> "我的 Agent"
    friendName != null -> "${friendName}的 Agent"
    else -> "对方 Agent"
}

internal data class FriendPreview(val text: String, val isDraft: Boolean = false)

private val previewSpaces = Regex("""\s+""")

private fun String.previewLine(truncated: Boolean = false): String? {
    val start = indexOfFirst { !it.isWhitespace() }
    if (start < 0) return if (truncated) "…" else null
    // Bound local drafts like the desktop's 128-unit snapshot, without splitting a surrogate pair.
    val end = minOf(length, start + 128)
    val line = substring(start, end).dropLastWhile(Char::isHighSurrogate).trimEnd().replace(previewSpaces, " ")
    return if (truncated || end < length) "$line…" else line
}

internal fun friendPreview(last: FriendMessage?, draft: String?): FriendPreview? {
    draft?.previewLine()?.let { return FriendPreview("草稿 · $it", isDraft = true) }
    if (last == null) return null
    val body = if (last.kind == FriendKind.REPLY) markdownPreview(last.text) else last.text
    return body.previewLine(last.truncated)?.let { FriendPreview("${last.author()}：$it") }
}

@Composable
private fun FriendRow(friend: Friend, draft: String?, click: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().clickable(role = Role.Button, onClick = click)
            .padding(horizontal = gutter, vertical = 13.dp),
        horizontalArrangement = Arrangement.spacedBy(space), verticalAlignment = Alignment.CenterVertically,
    ) {
        Surface(
            Modifier.size(46.dp), color = if (friend.canAsk) ink.primaryContainer else ink.surfaceContainer,
            shape = CircleShape,
        ) {
            Box(contentAlignment = Alignment.Center) {
                Text(
                    friend.name.substring(0, friend.name.offsetByCodePoints(0, 1)), style = type.titleLarge,
                    color = if (friend.canAsk) ink.onPrimaryContainer else ink.onSurfaceVariant,
                )
            }
        }
        Column(Modifier.weight(1f)) {
            Row(
                Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(space),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(Modifier.weight(1f)) {
                    Text(friend.name, style = type.titleMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Label("@${friend.handle}", lines = Int.MAX_VALUE)
                }
                Column(horizontalAlignment = Alignment.End, verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    friend.last?.let { Label(timestamp(it.createdAt)) }
                    if (friend.unread > 0) {
                        Badge(
                            containerColor = ink.primary,
                            modifier = Modifier.semantics { contentDescription = "${friend.unread} 条未读消息" },
                        ) { Text(if (friend.unread > 99) "99+" else friend.unread.toString()) }
                    }
                }
            }
            friendPreview(friend.last, draft)?.let {
                Label(it.text, color = if (it.isDraft) ink.primary else ink.onSurfaceVariant)
            }
        }
    }
}

@Composable
private fun AccessStep(desk: Desktop, agent: Agent, friend: Friend, layout: EditorLayout? = null) {
    val draft = agent.recoverableDraft
    // Column measures the header first; reserve history from the actual remaining height.
    BoxWithConstraints(Modifier.fillMaxWidth()) {
        val limit = layout?.accessLimit(maxHeight) ?: Dp.Infinity
        val compact = layout?.compactAccess(limit, draft != null) == true
        val side = compact && draft != null
        EditorNotice(
            alongside = side,
            modifier = Modifier.heightIn(max = limit).padding(
                horizontal = if (compact) 8.dp else gutter, vertical = if (compact) 8.dp else space,
            ),
            notice = {
                val width = if (side) Modifier else Modifier.fillMaxWidth()
                Box(width.verticalScroll(rememberScrollState()), contentAlignment = Alignment.Center) {
                    AccessAction(desk, agent, friend, compact)
                }
            },
        ) {
            if (draft != null) key(agent, draft) {
                val gap = if (side) Modifier.padding(start = 8.dp) else Modifier.padding(top = space)
                val inset = if (side) 8.dp else space
                val preview = if (side) with(LocalDensity.current) { type.bodyMedium.lineHeight.toDp() } else 80.dp
                Surface(gap, color = ink.surfaceContainer, shape = shape.medium) {
                    Row(
                        Modifier.fillMaxWidth().padding(start = inset),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Label("草稿", Modifier.padding(end = inset), color = ink.primary)
                        SelectionContainer(
                            Modifier.weight(1f).padding(vertical = 8.dp).heightIn(max = preview)
                                .verticalScroll(rememberScrollState()),
                        ) {
                            Text(draft, style = type.bodyMedium)
                        }
                        Copy(draft, "复制草稿", canCopy = { agent.recoverableDraft == draft })
                    }
                }
            }
        }
    }
}

@Composable
private fun AccessAction(desk: Desktop, agent: Agent, friend: Friend, compact: Boolean) {
    val revision = friend.requestRevision
    if (revision != null) {
        Primary(
            "申请访问", desk.canWrite, modifier = Modifier.widthIn(min = 146.dp),
            contentPadding = if (compact) PaddingValues(horizontal = 8.dp, vertical = 4.dp) else ButtonDefaults.ContentPadding,
        ) {
            agent.requestAccess(revision)
        }
    } else {
        val status = when (friend.accessRequest) {
            AccessRequest.PENDING -> "已申请，等待对方同意"
            AccessRequest.DECLINED -> "对方已拒绝访问申请"
            null -> "请对方在「聊天设置」中允许你访问 Agent。"
        }
        Text(
            status, Modifier.semantics { liveRegion = LiveRegionMode.Polite },
            color = ink.onSurfaceVariant, style = type.bodyMedium, textAlign = TextAlign.Center,
        )
    }
}

// The previous layout must end on our question, not just somewhere in this batch.
internal fun FriendLog.liveAnswerAfter(displayedTail: Long?): Long? {
    if (displayedTail == null || hasPending) return null
    val question = rows.getOrNull(rows.lastIndex - 1) ?: return null
    if (question.id != displayedTail || !question.mine || question.kind != FriendKind.ASK) return null
    val reply = rows.last()
    return reply.id.takeIf {
        !reply.mine && reply.kind == FriendKind.REPLY && !reply.truncated && reply.replyTo == question.id
    }
}

internal fun FriendLog.friendLines(friendName: String): List<Line> {
    // The log merges pages in ID order. Only an incoming reply to an earlier ask of ours can clear it.
    val unanswered = mutableSetOf<Long>()
    for (message in rows) {
        if (message.mine && message.kind == FriendKind.ASK) unanswered.add(message.id)
        if (!message.mine && message.kind == FriendKind.REPLY) message.replyTo?.let { unanswered.remove(it) }
    }
    return rows.map { message ->
        val ask = message.kind == FriendKind.ASK
        val author = message.author(friendName)
        val status = if (message.id in unanswered) " · 未收到回复" else ""
        Line(
            message.id, message.text, ask, "$author · ${timestamp(message.createdAt)}$status",
            truncated = message.truncated,
        )
    }
}

@Composable
internal fun AgentScreen(desk: Desktop, agent: Agent, layout: EditorLayout) {
    val friend = agent.friend
    val restricted = agent.restricted
    val hasHistory = agent.log.rows.isNotEmpty() || agent.log.hasEarlier
    val agentName = friend?.let { "${it.name}的 Agent" } ?: "好友 Agent"
    Column(Modifier.fillMaxSize()) {
        val editingOnly = layout.editingOnly && agent.authorized
        val inlineRecipient = layout.inlineRecipient && agent.authorized
        val handle = friend?.let { "@${it.handle}" }
        val actions: @Composable RowScope.() -> Unit = {
            if (agent.hasEarlierUnread) {
                TextButton(onClick = agent::earlierUnread, enabled = agent.canLocateUnread) {
                    Text(if (desk.work == Work.MORE) "加载中…" else "更早未读")
                }
            } else if (!agent.unavailable && !agent.log.loaded && !desk.loading && desk.error == null) {
                Tool(Icons.Outlined.Refresh, "刷新聊天", !desk.locked) { desk.refresh() }
            }
        }
        if (!inlineRecipient) {
            val height = when {
                agent.authorized -> layout.friendHeaderLimit
                restricted != null && hasHistory -> layout.accessHeaderLimit
                else -> null
            }
            val limit = if (height == null) Modifier else Modifier.heightIn(max = height).verticalScroll(rememberScrollState())
            Box(limit) {
                Header(agentName, handle, desk::back, subtitleLines = Int.MAX_VALUE, actions = actions)
            }
            HorizontalDivider(color = ink.outlineVariant, thickness = .5.dp)
        }
        if (agent.unavailable) {
            Box(Modifier.fillMaxSize().verticalScroll(rememberScrollState()), contentAlignment = Alignment.Center) {
                Empty(
                    "这段好友关系已失效", icon = Icons.Outlined.PersonOff,
                    button = "返回好友列表", action = if (agent.canReturnToFriends) agent::returnToFriends else null,
                )
            }
            return@Column
        }
        val rows = remember(agent.log.rows, friend?.name) {
            agent.log.friendLines(friend?.name ?: "好友")
        }
        TranscriptView(
            desk, rows, agent.log.hasEarlier, agent.log.loaded, agent = agent, hidden = editingOnly,
            empty = {
                if (restricted != null) AccessStep(desk, agent, restricted)
                else if (!layout.compact && agent.authorized) Empty("暂无消息", icon = Icons.Outlined.ChatBubbleOutline)
            },
        )
        when {
            restricted != null && hasHistory -> AccessStep(desk, agent, restricted, layout)
            agent.authorized -> {
                Composer(
                    agent::draft, agent::edit, desk.canWrite, agent.canSend, layout,
                    placeholder = "向 Agent 提问",
                    details = {
                        Column(
                            Modifier.fillMaxWidth().padding(horizontal = space).verticalScroll(rememberScrollState()),
                            horizontalAlignment = Alignment.CenterHorizontally,
                        ) {
                            if (inlineRecipient) {
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    if (!editingOnly) Tool(Icons.AutoMirrored.Outlined.ArrowBack, "返回", action = desk::back)
                                    Label(
                                        handle?.let { "$it · Agent" } ?: agentName,
                                        Modifier.weight(1f, fill = false).horizontalScroll(rememberScrollState()),
                                        color = ink.onSurface,
                                    )
                                }
                            }
                            if (agent.staleDraft) Text(
                                "授权已变，修改后发送",
                                Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                                color = ink.error, style = type.bodySmall, textAlign = TextAlign.Center,
                            )
                            Text(
                                "消息由团队服务保存", color = ink.onSurfaceVariant, style = type.bodySmall,
                                textAlign = TextAlign.Center,
                            )
                            if (inlineRecipient && !editingOnly) Row(content = actions)
                        }
                    },
                    send = agent::send,
                )
            }
        }
    }
}
