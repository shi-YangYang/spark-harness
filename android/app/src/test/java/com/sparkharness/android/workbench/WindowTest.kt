package com.sparkharness.android.workbench

import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.sparkharness.android.team.*
import com.sparkharness.android.ui.Block
import com.sparkharness.android.ui.EditorLayout
import com.sparkharness.android.ui.FriendCaret
import com.sparkharness.android.ui.SheetLayout
import com.sparkharness.android.ui.markdownBlocks
import com.sparkharness.android.ui.renderMarkdown
import com.sparkharness.android.ui.shouldFollowFirst
import com.sparkharness.android.ui.windowTextScale
import com.sparkharness.android.ui.windowTypography
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test

class WindowTest {
    @Test fun narrowWindowsScaleTypeAndLineHeightFromTheOriginalStyles() {
        fun fonts(width: Int) = windowTypography(windowTextScale(width.dp))
        val original = fonts(400)
        assertEquals(16.sp, original.bodyLarge.fontSize)
        assertEquals(14.4.sp, fonts(360).bodyLarge.fontSize)
        assertEquals(14.92f, fonts(373).bodyLarge.fontSize.value, 0.001f)

        val small = fonts(320)
        assertEquals(12.8.sp, small.bodyLarge.fontSize)
        assertEquals(20.sp, small.bodyLarge.lineHeight)
        assertEquals(16.sp, small.titleLarge.fontSize)
        assertEquals(original.titleLarge.fontWeight, small.titleLarge.fontWeight)
        assertEquals(9.6.sp, small.labelSmall.fontSize)
        assertEquals(32.sp, small.headlineLarge.lineHeight)
        assertEquals(original, fonts(600))
    }

    @Test fun markdownHeadingScalesFromTheOriginalSpAndRestoresOnWideWindows() {
        val source = "## 小结\n正文"
        for ((width, expected) in listOf(400 to 18f, 360 to 16.2f, 320 to 14.4f, 480 to 18f)) {
            val text = renderMarkdown(source, windowTextScale(width.dp))
            val heading = text.spanStyles.single()
            assertEquals("小结", text.text.substring(heading.start, heading.end))
            assertEquals(FontWeight.Bold, heading.item.fontWeight)
            assertTrue(heading.item.fontSize.isSp)
            assertEquals(expected, heading.item.fontSize.value, 0.001f)
        }
    }

    @Test fun shortSheetYieldsToTheImeAndRestoresControlsWithoutDependingOnFocus() {
        for (footer in listOf(false, true)) {
            val typing = SheetLayout(86.dp, 1.3f, keyboard = true, footer = footer)
            assertTrue(typing.inputOnly)
            assertEquals(86.dp, typing.fieldLimit)
            val closed = SheetLayout(272.dp, 1.3f, keyboard = false, footer = footer)
            assertTrue(closed.compact)
            assertFalse(closed.inputOnly)
            assertTrue(closed.fieldLimit >= 150.dp)
            assertFalse(SheetLayout(86.dp, 1.3f, keyboard = false, footer = footer).inputOnly)
        }
        assertFalse(SheetLayout(152.dp, 1.3f, keyboard = true, footer = false).inputOnly)
        assertTrue(SheetLayout(152.dp, 1.3f, keyboard = true, footer = true).inputOnly)
        val portrait = SheetLayout(480.dp, 1.3f, keyboard = true, footer = true)
        assertFalse(portrait.compact)
        assertFalse(portrait.inputOnly)
    }

    @Test fun singleRowKeepsMultilineInputForAllEditorsAndRestoresNavigationOnDismissal() {
        for (page in listOf(Page.DRAFT, Page.CHAT, Page.AGENT)) {
            val typing = EditorLayout(86.dp, 1.3f, page, keyboard = true, attachment = false, pending = false)
            assertTrue(typing.editingOnly)
            assertTrue(typing.singleRow)
            assertEquals(1, typing.lines.first)
            assertTrue("Hardware Enter needs a multiline field on $page", typing.lines.last > 1)

            val closed = EditorLayout(272.dp, 1.3f, page, keyboard = false, attachment = page != Page.AGENT, pending = page == Page.CHAT)
            assertFalse(closed.editingOnly)
            val portrait = EditorLayout(540.dp, 1.3f, page, keyboard = false, attachment = false, pending = false)
            assertFalse(portrait.singleRow)
            assertEquals(if (page == Page.DRAFT) 3..10 else 1..5, portrait.lines)
        }
    }

    @Test fun friendNoticeUsesMeasuredLinesAndProtectsTheEditorWhenTheHeaderWraps() {
        val layout = EditorLayout(199.dp, 1.5f, Page.AGENT, keyboard = true, attachment = false, pending = false)
        assertTrue(layout.friend)
        assertFalse(layout.inlineRecipient)
        // At 320dp width a storage line fits, but a wrapped warning above it can squeeze out the text.
        assertTrue(layout.noticeFits(129.dp, 29.dp))
        assertTrue(layout.noticeFits(129.dp, 58.dp))
        assertFalse(layout.noticeFits(129.dp, 87.dp))
        assertFalse(layout.noticeFits(100.dp, 58.dp))
        assertTrue(layout.friendHeaderLimit + 1.dp + 69.dp <= 199.dp)
    }

    @Test fun restrictedFriendKeepsTheWrappedReplyAboveDraftRecoveryAfterMeasuringTheHeader() {
        fun screen(height: Int) =
            EditorLayout(height.dp, 1.5f, Page.AGENT, keyboard = false, attachment = false, pending = false)
        // At 150% the short split has 223dp after system bars and 154dp after the header.
        val split = screen(223)
        val limit = split.accessLimit(154.dp)
        assertTrue(split.compactAccess(limit, hasDraft = true))
        assertTrue(limit >= 52.dp + 16.dp)
        assertTrue(154.dp - limit >= 8.dp + 25.dp * 1.5f * 2)
        assertTrue(split.accessHeaderLimit + 1.dp + 68.dp + 83.dp <= 223.dp)

        val wide = screen(272)
        val room = wide.accessLimit(203.dp)
        assertTrue(wide.compactAccess(room, hasDraft = true))
        assertFalse(wide.compactAccess(room, hasDraft = false))
        val portrait = screen(549)
        val restored = portrait.accessLimit(480.dp)
        assertFalse(portrait.compactAccess(restored, hasDraft = true))
        assertTrue(restored >= 52.dp + 36.dp + 96.dp)
    }

    @Test fun shortFriendWindowKeepsRecipientAlongsideWithOrWithoutTheIme() {
        for (ime in listOf(false, true)) {
            val short = EditorLayout(112.dp, 1.5f, Page.AGENT, ime, attachment = false, pending = false)
            assertTrue(short.inlineRecipient)
            assertTrue(short.singleRow)
            assertEquals(ime, short.editingOnly)
            assertEquals(1..2, short.lines)
            val restored = EditorLayout(480.dp, 1.5f, Page.AGENT, ime, attachment = false, pending = false)
            assertFalse(restored.inlineRecipient)
            assertFalse(restored.singleRow)
            assertEquals(1..5, restored.lines)
            for (page in listOf(Page.CHAT, Page.DRAFT)) {
                val other = EditorLayout(112.dp, 1.5f, page, ime, attachment = true, pending = page == Page.CHAT)
                assertFalse(other.friend)
                assertFalse(other.inlineRecipient)
            }
        }
    }

    @Test fun friendCursorFollowsTheSameLineWhenOnlyTheViewportShrinksAndReflowMovesItBack() {
        val caret = FriendCaret()
        // The last 80px line was visible before the IME removed 52px, with no selection change.
        assertEquals(178, caret.scroll(178, 142, 240, 320))
        assertEquals(230, caret.scroll(178, 90, 240, 320))
        // Narrow wrapping followed by wider text and a taller viewport.
        assertEquals(800, caret.scroll(230, 80, 800, 880))
        assertEquals(320, caret.scroll(800, 160, 320, 400))
        assertEquals(240, caret.scroll(0, 160, 320, 400))
        assertEquals(270, caret.scroll(270, 160, 320, 400))
        assertEquals(330, caret.scroll(0, 60, 320, 400))
    }

    @Test fun friendCursorPreservesTheActiveSelectionEdgeAndLeavesUnfocusedReadingAlone() {
        val caret = FriendCaret()
        assertEquals(77, caret.offset(TextRange(77), focused = false))
        assertNull(caret.offset(TextRange(77), focused = false))
        assertEquals(77, caret.offset(TextRange(77), focused = true))
        assertEquals(52, caret.offset(TextRange(52, 77), focused = true))
        assertEquals(52, caret.offset(TextRange(52, 77), focused = true))
        assertEquals(38, caret.offset(TextRange(52, 38), focused = true))
        assertNull(caret.offset(TextRange(52, 38), focused = false))
    }

    @Test fun attachmentsAndApprovalsMoveAlongsideWithoutHidingTheTitleWhenThereIsRoom() {
        fun draft(ime: Boolean, file: Boolean) =
            EditorLayout(200.dp, 1.3f, Page.DRAFT, ime, attachment = file, pending = false)
        assertEquals(2..3, draft(ime = true, file = false).lines)
        val attached = draft(ime = true, file = true)
        assertTrue(attached.singleRow)
        assertFalse(attached.editingOnly)
        assertFalse(draft(ime = false, file = true).singleRow)

        val approval = EditorLayout(200.dp, 1.3f, Page.CHAT, keyboard = true, attachment = false, pending = true)
        assertTrue(approval.singleRow)
        assertFalse(approval.editingOnly)
    }

    @Test fun transcriptKeepsDurableIndicesAndNeverUsesLivePreviewAsACursor() {
        val log = Transcript()
        val session = Session("s", "标题", 1L, running = true)
        val preview = Message(800, Role.ASSISTANT, "暂态", partial = true)
        fun page(vararg rows: Message, more: Boolean = false) = History(session, rows.toList(), more)
        val ask = Message(29, Role.USER, "问题")
        val first = Message(8, Role.USER, "先前")
        val reply = Message(53, Role.ASSISTANT, "回答")
        log.accept(page(ask, preview, more = true), false)
        assertEquals(29L, log.newest)
        assertTrue(log.hasEarlier)
        log.accept(page(first, ask), true)
        assertEquals(listOf(first, ask, preview), log.rows)
        assertFalse(log.hasEarlier)
        log.accept(page(reply, more = true), false)
        assertEquals(listOf(first, ask, reply), log.rows)
        assertTrue(log.catchingUp)
        log.accept(page(preview.copy(index = 53)), false)
        log.accept(page(), false)
        assertEquals(53L, log.newest)
        assertFalse(log.catchingUp)
        assertFalse(log.rows.any { it.partial })
        assertEquals(8L, log.oldest)
    }

    @Test fun friendHistoryDeduplicatesByIdAndDoesNotSpliceDisjointWindows() {
        val log = FriendLog()
        fun page(vararg ids: Long, more: Boolean = true) = FriendHistory(
            "f", ids.map { FriendMessage(it, FriendKind.REPLY, false, 1, "答") }, more,
        )
        log.accept(page(30, 39), false)
        log.accept(page(5, 20, more = false), true)
        log.accept(page(39, 51), false)
        assertEquals(listOf(5L, 20L, 30L, 39L, 51L), log.rows.map { it.id })
        assertFalse(log.hasEarlier)
        log.accept(page(301, 350), false)
        assertEquals(listOf(301L, 350L), log.rows.map { it.id })
        assertTrue(log.hasEarlier)
    }

    @Test fun readingDefersOnlyDisconnectedTailsAndKeepsEarlierPagesInTheVisibleWindow() {
        val log = FriendLog()
        fun page(vararg ids: Long, more: Boolean = true) = FriendHistory(
            "f", ids.map { FriendMessage(it, FriendKind.REPLY, false, 1, "答") }, more,
        )
        log.accept(page(30, 39), earlier = false, reading = true)
        log.accept(page(39, 51), earlier = false, reading = true)
        assertEquals(listOf(30L, 39L, 51L), log.rows.map { it.id })
        log.accept(page(301, 350), earlier = false, reading = true)
        log.accept(page(5, 20, more = false), earlier = true)
        assertEquals(listOf(5L, 20L, 30L, 39L, 51L), log.rows.map { it.id })
        assertFalse(log.hasEarlier)
        assertEquals(350L, log.loadedTail)
        log.showLatest()
        assertTrue(log.hasEarlier)
        assertEquals(listOf(301L, 350L), log.rows.map { it.id })

        log.accept(page(402), earlier = false, reading = true)
        log.accept(page(more = false), earlier = false, reading = true)
        assertFalse(log.hasPending)
        assertTrue(log.rows.isEmpty())
        assertNull(log.loadedTail)
        log.accept(page(502), earlier = false)
        log.accept(page(603), earlier = false, reading = true)
        log.clear()
        assertFalse(log.hasPending)
        assertNull(log.loadedTail)
    }

    @Test fun workspaceNamesRemainDistinctAcrossReorderingWithoutShowingOrSearchingIds() {
        val items = listOf(Item("abcdefghb", "资料"), Item("abcdefgha", "资料"), Item("other", "资料（2）"))
        val choices = workspaceChoices(items)
        assertEquals(listOf("资料（3）", "资料（1）", "资料（2）"), choices.map { it.label })
        assertTrue(choices.matching("abcdefgh").isEmpty())
        assertEquals(3, choices.matching(" 资料 ").size)
        assertEquals("other", choices.matching("资料（2）").single().id)
        assertEquals("abcdefghb", choices.matching("3").single().id)
        val selected = choices.first()
        assertEquals(items.first().id, selected.id)
        assertEquals(selected, workspaceChoices(items.reversed()).last())
    }

    @Test fun changedFirstContactFollowsOnlyAtTheRestingTopOfAnExistingList() {
        val list = Pages<Item> { it.id }
        val first = Item("peer24", "林夏")
        val latest = Item("peer01", "林夏")
        list.accept(listOf(first, latest), 2, false)
        val visible = list.rows.first().id
        val position = list.position
        list.accept(listOf(latest, first), 2, false)
        assertSame(position, list.position)
        val incoming = list.rows.first().id
        assertTrue(shouldFollowFirst(visible, incoming, 0, 0, scrolling = false))
        assertFalse(shouldFollowFirst(visible, incoming, 0, 1, scrolling = false))
        assertFalse(shouldFollowFirst(visible, incoming, 1, 0, scrolling = false))
        assertFalse(shouldFollowFirst(visible, incoming, 0, 0, scrolling = true))
        assertFalse(shouldFollowFirst(incoming, incoming, 0, 0, scrolling = false))
        assertFalse(shouldFollowFirst(null, incoming, 0, 0, scrolling = false))
    }

    @Test fun pageOffsetsFollowServedWindowsAndReorderedItemsAreNotDuplicated() {
        val list = Pages<Item> { it.id }
        list.accept(listOf(Item("a", "A"), Item("b", "B")), 5, false)
        list.accept(listOf(Item("b", "B2"), Item("d", "D")), 5, true)
        assertEquals(4, list.offset)
        assertTrue(list.hasMore)
        assertEquals(listOf("A", "B2", "D"), list.rows.map { it.name })
        list.accept(listOf(Item("q", "Q")), 1, false)
        assertEquals(1, list.offset)
        assertFalse(list.hasMore)
        assertEquals("q", list.rows.single().id)
    }

    @Test fun answeringRequiresExplicitChoicesAndCustomSingleSelectionReplacesThePreviousOne() {
        val question = Question("选哪一个？", null, null, listOf(Option("甲"), Option("乙")), false)
        val form = QuestionForm(PromptCard.Questions(listOf(question, question.copy(multi = true)), true, false))
        assertFalse(form.complete)
        form.select(0, 0)
        form.custom(0, "自选")
        assertEquals(emptyList<Int>(), form.choices[0].selected)
        form.select(0, 1)
        assertNull(form.choices[0].custom)
        assertFalse(form.complete)
        form.select(1, 1)
        form.select(1, 0)
        form.custom(1, "  附加  ")
        form.select(1, 4)
        assertTrue(form.complete)
        assertEquals(listOf(Choice(listOf(1)), Choice(listOf(0, 1), "附加")), form.answer().answers)
    }

    @Test fun documentBoundAndEncodingRejectHugeOrBinaryContentBeforeComposition() = runBlocking {
        val data = "\uFEFF小段文字\r\n".toByteArray()
        assertNull(data.inputStream().bounded(data.size - 1))
        val text = importText(data.inputStream().bounded(data.size)!!)
        assertEquals("小段文字\r\n", (text as LocalInput.Text).text)
        assertTrue(importText(byteArrayOf(0x80.toByte())) is LocalInput.Error)
        assertTrue(importText("a\u0000b".toByteArray()) is LocalInput.Error)
        assertTrue(importText("x".repeat(Workbench.MAX_TEXT + 1).toByteArray()) is LocalInput.Error)
    }

    @Test fun inlineAnswersAndEmptyFencesStayInTheTextInsteadOfBecomingLanguageNames() {
        for (text in listOf(
            "```本周清单已核对```", "```ok``` 后文", "```尚未完成\n下一行",
            "```", "```kt\n", "```kt\n  \n```",
        )) {
            assertEquals(listOf(Block(text)), markdownBlocks(text))
        }
    }

    @Test fun examplesKeepShorterFencesAndTrailingTextUntilAStandaloneClosingLine() {
        val body = "  ```kt\n    val x = 2\n\n  ```\n````kt\n```` 后文"
        val live = "说明\n```` markdown\n$body"
        val blocks = listOf(Block("说明"), Block(body, "markdown"))
        assertEquals(blocks, markdownBlocks(live))
        assertEquals(blocks + Block("结果"), markdownBlocks("$live\n  `````  \n结果"))
    }

    @Test fun incompleteCodeFencesStayReadableAsTheReplyGrows() {
        val source = "## 小结\n```kt\nval x = 2\n"
        val live = markdownBlocks(source)
        assertEquals("kt", live.last().language)
        assertEquals("val x = 2\n", live.last().text)
        val done = markdownBlocks(source + "```\n结果")
        assertEquals(listOf(null, "kt", null), done.map { it.language })
        assertEquals("结果", done.last().text)
    }
}
