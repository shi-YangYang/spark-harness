package com.sparkharness.android.workbench

import com.sparkharness.android.team.FriendHistory
import com.sparkharness.android.team.FriendKind.ASK
import com.sparkharness.android.team.FriendKind.REPLY
import com.sparkharness.android.team.FriendMessage
import com.sparkharness.android.ui.Line
import com.sparkharness.android.ui.friendLines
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
