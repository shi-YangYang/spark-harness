package com.sparkharness.android.ui

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Layers
import androidx.compose.material.icons.outlined.Tune
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.unit.dp
import com.sparkharness.android.workbench.Desktop
import com.sparkharness.android.workbench.FirstMessage
import com.sparkharness.android.workbench.ImportKind

private enum class DraftMenu { MODEL, PRESET, ATTACH }

@Composable
internal fun DraftScreen(desk: Desktop, first: FirstMessage, layout: EditorLayout, pick: (ImportKind) -> Unit) {
    val ticket = desk.seat.picking
    LaunchedEffect(ticket?.result) { if (ticket != null) first.insert(ticket) }
    val focus = remember { FocusRequester() }
    val manager = LocalFocusManager.current
    val keyboard = LocalSoftwareKeyboardController.current
    val visible = WindowInsets.ime.getBottom(LocalDensity.current) > 0
    var menu by remember { mutableStateOf<DraftMenu?>(null) }
    var resumeTyping by remember { mutableStateOf(first.focusOnOpen) }
    val open: (DraftMenu) -> Unit = {
        resumeTyping = visible
        manager.clearFocus()
        menu = it
    }
    val dismiss: () -> Unit = { menu = null }
    LaunchedEffect(menu) {
        if (menu == null && resumeTyping && first.editable) {
            focus.requestFocus()
            keyboard?.show()
            resumeTyping = false
        }
    }

    BoxWithConstraints(Modifier.fillMaxSize()) {
        val scale = LocalDensity.current.fontScale.coerceAtLeast(1f)
        val narrow = maxWidth < 390.dp * scale
        val enabled = first.editable && !desk.loading
        // Bound the editor while typing. With the keyboard closed even a short
        // split window must allow scrolling back to the title, model and preset.
        val scroll = rememberScrollState()
        val viewport = if (visible) Modifier.fillMaxHeight()
        else Modifier.verticalScroll(scroll, reverseScrolling = true).heightIn(min = maxHeight)
        Column(Modifier.fillMaxWidth().then(viewport), verticalArrangement = Arrangement.SpaceBetween) {
            Column {
                if (!layout.editingOnly) {
                    Header("新会话", desk.workspace?.label, desk::back) {
                        if (first.draft.length > 12_000) Label("${first.draft.length} / 16384", Modifier.padding(end = space))
                    }
                    HorizontalDivider(thickness = .5.dp, color = ink.outlineVariant)
                }
            }
            Column {
                if (desk.loading || first.importing) LinearProgressIndicator(Modifier.fillMaxWidth())
                Composer(
                    first::draft, first::edit, first.editable, first.canSend, layout,
                    attach = if (first.attachment == null) ({ open(DraftMenu.ATTACH) }) else null,
                    canAttach = enabled, focus = focus,
                    details = { first.attachment?.let { AttachmentRow(first, it, layout.singleRow) } },
                    options = {
                        ComposerChoice(
                            Icons.Outlined.Tune, "切换模型", first.model?.name ?: if (desk.loading) "读取中…" else "选择模型",
                            enabled, Modifier.weight(1f), narrow,
                        ) { open(DraftMenu.MODEL) }
                        ComposerChoice(
                            Icons.Outlined.Layers, "选择预设",
                            if (first.defaultPreset) "默认预设" else first.preset?.name ?: "重选预设",
                            enabled, Modifier.weight(1f), narrow,
                        ) { open(DraftMenu.PRESET) }
                    },
                    send = first::send,
                )
            }
        }
    }
    when (menu) {
        DraftMenu.MODEL -> ModelPicker(desk, first.model?.id, dismiss, first::selectModel)
        DraftMenu.PRESET -> PresetPicker(desk, first, dismiss)
        DraftMenu.ATTACH -> AttachmentPicker(desk, first, dismiss, pick)
        null -> Unit
    }
}
