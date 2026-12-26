package com.sparkharness.android.ui

import androidx.compose.foundation.layout.Box
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.offset
import com.sparkharness.android.workbench.Page

/** Height is the space left after system bars, IME and workbench notices, not screen height. */
internal class EditorLayout(
    height: Dp, fontScale: Float, page: Page, keyboard: Boolean, attachment: Boolean, pending: Boolean,
) {
    private val scale = fontScale.coerceAtLeast(1f)
    private val draft = page == Page.DRAFT
    val compact = height < if (draft) 320.dp * scale else 300.dp

    // Header plus one full text line and 48dp actions. Only the IME can temporarily
    // displace navigation; without it there is no keyboard to dismiss to get it back.
    private val header = maxOf(60.dp, 47.dp * scale + 8.dp) + 1.dp
    private val editor = maxOf(48.dp, 25.dp * scale + 18.dp) + 14.dp
    val editingOnly = keyboard && height < header + editor
    // A long handle can wrap. Reserve the field even if the measured header is taller.
    val friendHeaderLimit = maxOf(0.dp, height - editor - 1.dp)
    val friend = page == Page.AGENT
    val inlineRecipient = friend && height < header + editor
    fun noticeFits(available: Dp, notice: Dp) = available >= notice + editor

    // The transcript follows the bottom edge. Keep two body lines and its bottom
    // inset so a short reply that wraps still shows its beginning at large sizes.
    private val reply = 50.dp * scale + 8.dp
    private val access = maxOf(52.dp, 24.dp * scale + 8.dp)
    val accessHeaderLimit = maxOf(48.dp, height - 1.dp - reply - access - 16.dp)
    fun accessLimit(available: Dp) = maxOf(access + 16.dp, available - reply)
    fun compactAccess(limit: Dp, hasDraft: Boolean): Boolean {
        val recovery = if (hasDraft) space + maxOf(48.dp, 22.dp * scale + 16.dp) else 0.dp
        return limit < access + space * 2 + recovery
    }

    private val tools = when (page) {
        Page.DRAFT -> 48.dp
        Page.AGENT -> 19.dp * scale
        else -> 0.dp
    }
    private val file = if (attachment) maxOf(60.dp, 38.dp * scale + 12.dp) else 0.dp
    private val request = if (pending) maxOf(60.dp, 48.dp * scale + 16.dp) else 0.dp
    val singleRow = (keyboard || !draft) && height < header + editor + tools + file + request
    // BasicTextField treats maxLines = 1 as single-line for hardware Enter.
    val lines = when {
        draft && !singleRow -> if (compact) 2..3 else 3..10
        singleRow || compact -> 1..2
        else -> 1..5
    }
}

/** Follow the moving handle, not necessarily the end of a selection. A newly mounted
 * draft starts at its saved selection, but an unfocused reader can then scroll freely. */
internal class FriendCaret {
    private var previous: TextRange? = null
    private var followStart = false

    fun offset(selection: TextRange, focused: Boolean): Int? {
        val old = previous
        if (!focused && old != null) return null
        if (old != selection) {
            followStart = old != null && old.start != selection.start && old.end == selection.end
            previous = selection
        }
        return if (followStart) selection.start else selection.end
    }

    fun scroll(current: Int, height: Int, top: Int, bottom: Int): Int = when {
        bottom - top > height -> top + (bottom - top - height) / 2
        else -> current.coerceIn(bottom - height, top)
    }
}

/** Move a notice alongside the editor without moving either composition. In particular,
 * opening a prompt hides the keyboard and must not dispose the just-opened sheet. */
@Composable
internal fun EditorNotice(
    alongside: Boolean,
    modifier: Modifier = Modifier,
    editor: EditorLayout? = null,
    notice: @Composable () -> Unit,
    content: @Composable () -> Unit,
) {
    Layout(modifier = modifier, content = {
        Box { notice() }
        Box { content() }
    }) { (noticeSlot, contentSlot), bounds ->
        // The access warning and storage notice may wrap independently. Measure the
        // full-width text against the space actually left by the header before splitting.
        val side = alongside || (editor?.friend == true && !editor.noticeFits(
            bounds.maxHeight.toDp(), noticeSlot.minIntrinsicHeight(bounds.maxWidth).toDp(),
        ))
        val info = noticeSlot.measure(bounds.copy(
            minWidth = 0, minHeight = 0, maxWidth = if (side) bounds.maxWidth * 2 / 5 else bounds.maxWidth,
        ))
        val left = if (side) info.width else 0
        val top = if (side) 0 else info.height
        val main = contentSlot.measure(bounds.offset(horizontal = -left, vertical = -top))
        val height = maxOf(info.height, top + main.height)
        layout(bounds.maxWidth, height) {
            info.placeRelative(0, if (side) (height - info.height) / 2 else 0)
            main.placeRelative(left, if (side) (height - main.height) / 2 else top)
        }
    }
}
