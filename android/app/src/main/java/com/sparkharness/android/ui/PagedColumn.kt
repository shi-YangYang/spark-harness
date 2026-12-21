package com.sparkharness.android.ui

import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Modifier
import com.sparkharness.android.workbench.Desktop
import com.sparkharness.android.workbench.ListPosition

/** Directory-style lists only. Opening a page, restoring the viewport or
 * appending a short page must never start a chain of background reads. */
@Composable
internal fun PagedColumn(
    desk: Desktop,
    position: ListPosition,
    hasMore: Boolean,
    modifier: Modifier,
    contentPadding: PaddingValues,
    content: LazyListScope.() -> Unit,
) {
    val state = remember(position) { LazyListState(position.index, position.offsetPx) }
    DisposableEffect(state) {
        onDispose {
            position.index = state.firstVisibleItemIndex
            position.offsetPx = state.firstVisibleItemScrollOffset
        }
    }
    LaunchedEffect(state) {
        snapshotFlow {
            val layout = state.layoutInfo
            val last = layout.visibleItemsInfo.lastOrNull()?.index
            state.isScrollInProgress && state.lastScrolledForward && state.canScrollBackward &&
                last != null && last >= layout.totalItemsCount - 5
        }.collect { nearEnd ->
            if (nearEnd) desk.more(position, automatic = true)
        }
    }
    LazyColumn(modifier = modifier, state = state, contentPadding = contentPadding) {
        content()
        if (hasMore) item { More(desk) { desk.more(position, automatic = false) } }
    }
}
