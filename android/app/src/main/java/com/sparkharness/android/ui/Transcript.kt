package com.sparkharness.android.ui

import android.content.ClipData
import android.os.Build
import android.os.PersistableBundle
import android.widget.Toast
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.ArrowDownward
import androidx.compose.material.icons.outlined.ContentCopy
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.boundsInWindow
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.ClipEntry
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.sparkharness.android.workbench.Agent
import com.sparkharness.android.workbench.Desktop
import com.sparkharness.android.workbench.TranscriptPosition
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch

internal data class Line(
    val id: Long, val text: String, val human: Boolean, val byline: String? = null,
    val truncated: Boolean = false, val partial: Boolean = false,
)

/** Reverse layout keeps the newest edge stable while streaming. Durable keys hold the
 * reading position when older pages arrive or the user has scrolled away from the end. */
@Composable
internal fun ColumnScope.TranscriptView(
    desk: Desktop,
    rows: List<Line>,
    hasEarlier: Boolean,
    loaded: Boolean,
    agent: Agent? = null,
    hidden: Boolean = false,
    empty: @Composable () -> Unit,
    tail: (@Composable () -> Unit)? = null,
) {
    val state = rememberLazyListState()
    val scope = rememberCoroutineScope()
    val position = agent?.position ?: remember { TranscriptPosition() }
    // Capture only the first successful page of this visit, never a poll or a later edit.
    var openingTarget by remember(agent, loaded) {
        mutableStateOf(if (loaded) agent?.unread?.ids?.minOrNull() else null)
    }
    val last = rows.lastOrNull()
    val unreadTarget = agent?.unreadTarget ?: openingTarget
    val window = LocalWindowInfo.current
    // Sample the outgoing layout once, before the new rows are measured. An edit,
    // a return to the foreground or an explicit jump must never replay this arrival.
    var arrival by remember(agent, last?.id) {
        val reply = if (agent != null && loaded && !hidden && unreadTarget == null &&
            window.isWindowFocused && !position.reading && agent.friend?.last?.id == last?.id
        ) agent.log.liveAnswerAfter(state.restingTail()) else null
        mutableStateOf(reply)
    }
    // Keep the reading position, but never mark hidden messages as viewed.
    if (hidden) {
        if (arrival != null) SideEffect { arrival = null }
        Spacer(Modifier.weight(1f))
        return
    }
    val target = unreadTarget ?: arrival
    LaunchedEffect(state) {
        snapshotFlow { state.isScrollInProgress to state.canScrollBackward }.collect { (moving, away) ->
            position.scrolled(moving, away)
        }
    }
    LaunchedEffect(last?.id, last?.partial, last?.text?.length) {
        if (position.following && !state.isScrollInProgress && target == null) state.scrollToItem(0)
    }
    val visible = if (agent != null) remember(agent) { mutableStateMapOf<Long, Boolean>() } else null
    if (agent != null && visible != null) {
        if (target != null) {
            LaunchedEffect(target, rows) {
                val index = rows.indexOfFirst { it.id == target }
                if (index >= 0) {
                    val firstMessage = if (tail == null) 0 else 1
                    state.locateStart(target, firstMessage + rows.lastIndex - index) {
                        unreadTarget != null || window.isWindowFocused && position.following
                    }
                    position.following = !state.canScrollBackward
                }
                arrival = null
                openingTarget = null
                agent.located(target)
            }
        } else if (loaded) {
            // Start a fresh dwell only after positioning, never on the old viewport.
            LaunchedEffect(agent, state, window) {
                trackFriendReading(agent::viewed) {
                    if (!window.isWindowFocused || desk.work != null || state.isScrollInProgress || agent.unreadTarget != null) null
                    else state.layoutInfo.visibleItemsInfo.mapNotNull { it.key as? Long }
                        .filter { visible[it] == true && it in agent.unread.ids }.maxOrNull()
                }
            }
        }
    }
    val scale = textScale
    // Tighten the outside gutter a little more to absorb rounding across a line of glyphs.
    val side = 16.dp * scale * scale
    Box(Modifier.weight(1f).fillMaxWidth()) {
        LazyColumn(
            modifier = Modifier.fillMaxSize(), state = state, reverseLayout = true,
            contentPadding = PaddingValues(start = side, top = if (agent == null) 16.dp else 8.dp, end = side, bottom = 8.dp),
            verticalArrangement = Arrangement.spacedBy(if (agent == null) 8.dp else 4.dp, Alignment.Top),
        ) {
            if (tail != null) item(key = "state") { tail() }
            items(
                rows.asReversed(), key = { if (it.partial) "partial" else it.id },
                contentType = { it.human },
            ) { row ->
                val body = if (agent != null && visible != null && row.id in agent.unread.ids) {
                    visibleBody(row.id, visible)
                } else Modifier
                Message(row, body, scale)
            }
            if (hasEarlier) item { More(desk, "加载更早的消息") }
        }
        if (rows.isEmpty() && !hasEarlier) {
            Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                if (loaded) empty() else if (desk.loading) CircularProgressIndicator(Modifier.size(24.dp), strokeWidth = 2.dp)
            }
        }
        val pending = agent?.log?.hasPending == true
        if ((pending || !position.following) && rows.isNotEmpty()) {
            FilledTonalIconButton(
                onClick = {
                    if (agent?.showLatest() == true) {
                        openingTarget = null
                        state.requestScrollToItem(0)
                    } else scope.launch {
                        state.animateScrollToItem(0)
                        position.following = true
                    }
                },
                modifier = Modifier.align(Alignment.BottomEnd).padding(10.dp).size(48.dp),
            ) {
                BadgedBox(badge = { if (pending) Badge() }) {
                    Icon(Icons.Outlined.ArrowDownward, if (pending) "有新消息，跳到最新消息" else "跳到最新消息")
                }
            }
        }
    }
}

private fun LazyListState.restingTail(): Long? {
    if (isScrollInProgress || canScrollBackward || layoutInfo.viewportEndOffset <= layoutInfo.afterContentPadding) return null
    return layoutInfo.visibleItemsInfo.firstOrNull { it.index == 0 }?.key as? Long
}

private suspend fun LazyListState.locateStart(target: Long, index: Int, active: () -> Boolean) {
    if (isScrollInProgress || !active()) return
    if (layoutInfo.visibleItemsInfo.none { it.key == target }) requestScrollToItem(index)
    val layout = snapshotFlow { if (isScrollInProgress || !active()) null else layoutInfo }.first { info ->
        info == null || info.viewportEndOffset > info.afterContentPadding && info.visibleItemsInfo.any { it.key == target }
    } ?: return
    val row = layout.visibleItemsInfo.first { it.key == target }
    val height = layout.viewportEndOffset - layout.afterContentPadding
    unreadStartOffset(row.offset, row.size, height, !canScrollBackward)?.let { scrollToItem(index, it) }
}

// In reverse layout zero aligns the bottom. Negative offsets fit newer rows below a short
// message; a positive offset moves the clipped start of a tall message into view.
internal fun unreadStartOffset(rowOffset: Int, rowSize: Int, height: Int, atLatest: Boolean): Int? {
    if (atLatest && rowOffset >= 0 && rowOffset + rowSize <= height) return null
    return rowSize - height
}

// Keep null in the flow: losing focus or scrolling must cancel an unfinished read.
internal suspend fun trackFriendReading(viewed: (Long) -> Unit, readable: () -> Long?) {
    snapshotFlow(readable).collectLatest { id ->
        if (id == null) return@collectLatest
        delay(300)
        if (readable() == id) viewed(id)
    }
}

// A clipped row can show only its byline or copy button. Require a line of the body.
@Composable
private fun visibleBody(id: Long, visible: MutableMap<Long, Boolean>): Modifier {
    val line = with(LocalDensity.current) { type.bodyLarge.lineHeight.toPx() }
    DisposableEffect(id) { onDispose { visible.remove(id) } }
    return Modifier.onGloballyPositioned {
        val bounds = it.boundsInWindow()
        visible[id] = bounds.width > 0 && bounds.height + 1 >= minOf(line, it.size.height.toFloat())
    }
}

@Composable
private fun Message(row: Line, body: Modifier, scale: Float) {
    Column(
        Modifier.fillMaxWidth(),
        horizontalAlignment = if (row.human) Alignment.End else Alignment.Start,
    ) {
        val friend = row.byline != null
        if (!row.human || friend) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                if (row.human) Copy(row.text) else Flame(22.dp)
                Text(
                    row.byline ?: "Spark", Modifier.weight(1f, fill = false),
                    textAlign = if (row.human) TextAlign.End else TextAlign.Start,
                    style = type.titleSmall, color = ink.onSurfaceVariant,
                )
                if (friend && !row.human) Copy(row.text)
            }
            if (!friend) Spacer(Modifier.height(6.dp))
        }
        if (row.human) {
            Surface(
                modifier = Modifier.widthIn(max = 580.dp).padding(start = 28.dp * scale),
                color = ink.secondaryContainer, contentColor = ink.onSurface, shape = shape.medium,
            ) {
                SelectionContainer {
                    Text(row.text, Modifier.padding(horizontal = 15.dp * scale, vertical = 10.dp).then(body), style = type.bodyLarge)
                }
            }
        } else {
            SelectionContainer(modifier = body) { Markdown(row.text) }
        }
        if (!friend || row.truncated) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                if (row.truncated) Label("内容较长，仅显示节选", color = ink.primary)
                if (row.partial) Label("正在生成…", color = ink.primary)
                else if (!friend) Copy(row.text)
            }
        }
    }
}

@Composable
internal fun Copy(value: String, label: String = "复制消息", canCopy: () -> Boolean = { true }) {
    val clipboard = LocalClipboard.current
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    Tool(Icons.Outlined.ContentCopy, label, tint = ink.onSurfaceVariant, size = 17.dp) {
        scope.launch {
            if (!canCopy()) return@launch
            val clip = ClipData.newPlainText("Spark Harness", value)
            clip.description.extras = PersistableBundle().apply { putBoolean("android.content.extra.IS_SENSITIVE", true) }
            try {
                clipboard.setClipEntry(ClipEntry(clip))
                if (Build.VERSION.SDK_INT < 33) Toast.makeText(context, "已复制", Toast.LENGTH_SHORT).show()
            } catch (_: SecurityException) {
                Toast.makeText(context, "无法访问剪贴板", Toast.LENGTH_SHORT).show()
            }
        }
    }
}
