package com.sparkharness.android.workbench

import com.sparkharness.android.team.FriendHistory
import com.sparkharness.android.team.FriendKind.ASK
import com.sparkharness.android.team.FriendKind.REPLY
import com.sparkharness.android.team.FriendMessage
import com.sparkharness.android.ui.FriendPreview
import com.sparkharness.android.ui.Line
import com.sparkharness.android.ui.friendLines
import com.sparkharness.android.ui.friendPreview
import com.sparkharness.android.ui.liveAnswerAfter
import com.sparkharness.android.ui.timestamp
import org.junit.Assert.*
import org.junit.Test

class FriendTranscriptTest {
    private val log = FriendLog()
    private val first = FriendMessage(1, ASK, true, 1, "哪天见？")
    private val second = FriendMessage(2, ASK, true, 2, "几点？")
    private val day = FriendMessage(5, REPLY, false, 5, "星期五见。", replyTo = first.id)
    private val time = FriendMessage(6, REPLY, false, 6, "下午两点。", replyTo = second.id)

    private fun page(vararg messages: FriendMessage, earlier: Boolean = false): List<Line> {
        log.accept(FriendHistory("friend", messages.toList(), hasMore = !earlier), earlier)
        return log.friendLines("小北")
    }

    private fun List<Line>.unanswered() = filter { it.byline.orEmpty().endsWith("未收到回复") }.map { it.id }

    @Test fun listPreviewDistinguishesFourSpeakersWithoutRepeatingTheContact() {
        val question = first.copy(text = "排期已确认")
        val answer = day.copy(text = "\r\n  ## **排期已确认**\n更多细节")
        assertEquals("我：排期已确认", friendPreview(question, null)?.text)
        assertEquals("好友：排期已确认", friendPreview(question.copy(mine = false), null)?.text)
        assertEquals("我的 Agent：排期已确认", friendPreview(answer.copy(mine = true), null)?.text)
        assertEquals("对方 Agent：排期已确认", friendPreview(answer, null)?.text)
        assertEquals(answer.text, page(answer).single().text)
    }

    @Test fun draftsTakePrecedenceAndHumanTextStaysLiteral() {
        val draft = "\n  ## **原文**\r\n  `保留`  "
        val question = first.copy(text = draft)
        assertEquals(FriendPreview("草稿 · ## **原文** `保留`", isDraft = true), friendPreview(day, draft))
        assertEquals(FriendPreview("我：## **原文** `保留`"), friendPreview(question, "  \n"))
        assertNull(friendPreview(null, null))
        val prefix = "文".repeat(127)
        assertEquals("草稿 · $prefix…", friendPreview(null, "\n".repeat(150) + prefix + "📅更多")?.text)
    }

    @Test fun answerPreviewsKeepLiteralPunctuationCodeAndUnfinishedSpans() {
        fun preview(text: String) = friendPreview(day.copy(text = text), null)?.text
        for (marker in listOf("- ", "* ", "> ")) {
            assertEquals("对方 Agent：明天 14:00", preview("$marker**明天** `14:00`"))
        }
        val literal = "#12：-3 >2；2 ** 3 ** 2，`未闭合"
        assertEquals("对方 Agent：$literal", preview(literal))
        assertEquals("对方 Agent：# **原文**", preview("```kt\n\n# **原文**\n```"))
        val short = day.copy(text = "```本周清单已核对```")
        assertEquals("对方 Agent：本周清单已核对", preview(short.text))
        assertEquals(short.text, page(short).single().text)
        assertEquals("对方 Agent：```还没完``", preview("```还没完``"))
        val excerpt = day.copy(text = "> **只收到一半", truncated = true)
        assertEquals("对方 Agent：**只收到一半…", friendPreview(excerpt, null)?.text)
    }

    @Test fun onlyConfirmedAnswerTablesSimplifyThePreviewAndNeverReplaceTheMessage() {
        val header = "| **项目** | `负责人` | 日期 |"
        val start = "$header\r\n| :--- | :---: | ---: |"
        val text = "$start\r\n| 上线 | 小雨 | 周五 |"
        val answer = day.copy(text = text)
        val own = answer.copy(mine = true, truncated = true)
        assertEquals("对方 Agent：项目 · 负责人 · 日期", friendPreview(answer, null)?.text)
        assertEquals("我的 Agent：项目 · 负责人 · 日期…", friendPreview(own, null)?.text)
        assertEquals("对方 Agent：| 项目 | 负责人 | 日期 |…",
            friendPreview(day.copy(text = start, truncated = true), null)?.text)
        val literal = text.replace("\r\n", " ")
        assertEquals("我：$literal", friendPreview(first.copy(text = text), null)?.text)
        assertEquals(FriendPreview("草稿 · $literal", true), friendPreview(answer, text))
        val rows = page(first.copy(text = text), answer, own.copy(id = 6))
        assertEquals(listOf(true, false, false), rows.map { it.human })
        assertTrue(rows.all { it.text == text })
    }

    @Test fun onlyOneDirectReplyToTheDisplayedTailCanStartAtItsByline() {
        page(first, second)
        page(second, time)
        assertEquals(time.id, log.liveAnswerAfter(second.id))
        assertNull(log.liveAnswerAfter(null)) // Opening with the pair already loaded.
        assertNull(log.liveAnswerAfter(first.id)) // Two arrivals, not a reply to the displayed question.
        assertNull(log.liveAnswerAfter(time.id)) // Repaint, paging or a jump back to latest.
        page(second, day, time)
        assertNull(log.liveAnswerAfter(second.id))
        assertNull(log.liveAnswerAfter(day.id))
    }

    @Test fun lateReversedOrUnrelatedMessagesKeepTheOrdinaryTailBehavior() {
        page(first, second, day)
        assertNull(log.liveAnswerAfter(second.id))
        val others = listOf(
            time.copy(mine = true), time.copy(kind = ASK), time.copy(replyTo = null), time.copy(truncated = true),
        )
        for (other in others) {
            page(second, other)
            assertNull(log.liveAnswerAfter(second.id))
        }
        for (other in listOf(second.copy(mine = false), second.copy(kind = REPLY))) {
            page(other, time)
            assertNull(log.liveAnswerAfter(second.id))
        }
        page(first, day)
        log.accept(FriendHistory("friend", listOf(second, time), hasMore = true), earlier = false, reading = true)
        assertNull(log.liveAnswerAfter(first.id)) // Never position the old page while a different tail is pending.
        log.showLatest()
        assertNull(log.liveAnswerAfter(day.id)) // The jump goes to the end of the new page.
    }

    @Test fun eachIncomingReplyClearsOnlyItsQuestion() {
        assertEquals(listOf(1L, 2L), page(first, second).unanswered())
        val rows = page(second, day)
        assertEquals(listOf(2L), rows.unanswered())
        assertEquals("我 · ${timestamp(2)} · 未收到回复", rows[1].byline)
        assertEquals("小北的 Agent · ${timestamp(5)}", rows.last().byline)
        assertEquals(listOf("哪天见？", "几点？", "星期五见。"), rows.map { it.text })
        assertTrue(page(day, time).unanswered().isEmpty())
    }

    @Test fun repliesOnAnotherPageMatchByIdEvenWhenTheSecondAnswerArrivesFirst() {
        val early = time.copy(id = 4)
        assertTrue(page(early).unanswered().isEmpty())
        assertEquals(listOf(1L), page(first, second, earlier = true).unanswered())
        val rows = page(early, day)
        assertEquals(listOf(1L, 2L, 4L, 5L), rows.map { it.id })
        assertTrue(rows.unanswered().isEmpty())
    }

    @Test fun wrongDirectionMissingOrInvalidReferencesCannotClearAnAsk() {
        val peer = FriendMessage(3, ASK, false, 3, "另一个问题", replyTo = first.id)
        val ownAgent = FriendMessage(4, REPLY, true, 4, "**节选**", replyTo = second.id, truncated = true)
        val rows = page(
            first, second, peer, ownAgent,
            day.copy(replyTo = null), time.copy(replyTo = 7), first.copy(id = 7),
        )
        assertEquals(listOf(1L, 2L, 7L), rows.unanswered())
        assertEquals("小北 · ${timestamp(3)}", rows[2].byline)
        assertEquals("我的 Agent · ${timestamp(4)}", rows[3].byline)
        assertEquals("**节选**", rows[3].text)
        assertTrue(rows[3].truncated)
        assertNull(Line(1, "个人会话", human = true).byline)
    }
}
