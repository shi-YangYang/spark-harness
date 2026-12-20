package com.sparkharness.android.ui

import androidx.compose.foundation.layout.Box
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.Layout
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

/** Move a notice alongside the editor without moving either composition. In particular,
 * opening a prompt hides the keyboard and must not dispose the just-opened sheet. */
@Composable
internal fun EditorNotice(
    alongside: Boolean,
    modifier: Modifier = Modifier,
    notice: @Composable () -> Unit,
    content: @Composable () -> Unit,
) {
    Layout(modifier = modifier, content = {
        Box { notice() }
        Box { content() }
    }) { (noticeSlot, contentSlot), bounds ->
        val info = noticeSlot.measure(bounds.copy(
            minWidth = 0, minHeight = 0, maxWidth = if (alongside) bounds.maxWidth * 2 / 5 else bounds.maxWidth,
        ))
        val left = if (alongside) info.width else 0
        val top = if (alongside) 0 else info.height
        val main = contentSlot.measure(bounds.offset(horizontal = -left, vertical = -top))
        val height = maxOf(info.height, top + main.height)
        layout(bounds.maxWidth, height) {
            info.placeRelative(0, if (alongside) (height - info.height) / 2 else 0)
            main.placeRelative(left, if (alongside) (height - main.height) / 2 else top)
        }
    }
}
