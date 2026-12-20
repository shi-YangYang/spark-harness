package com.sparkharness.android.workbench

import com.google.gson.JsonObject
import com.sparkharness.android.team.Counters
import com.sparkharness.android.team.Problem
import com.sparkharness.android.team.Reply
import com.sparkharness.android.team.UsageChannel
import org.junit.Assert.*
import org.junit.Test
import java.util.concurrent.atomic.AtomicInteger

class UsageReportTest {
    private val personal = Counters(1, 10, 6, 10, 4)
    private val peer = Counters(1, 3, 2, 4, 1)
    private val combined = Counters(2, 13, 8, 14, 5)
    private val zero = Counters(0, 0, 0, 0, 0)

    private fun Counters.fields() =
        """"requests":$requests,"uncachedInputTokens":$uncachedInputTokens,"outputTokens":$outputTokens,"cacheReadTokens":$cacheReadTokens,"cacheWriteTokens":$cacheWriteTokens"""

    private fun JsonObject.page(
        totals: Counters,
        rows: List<Pair<String, Counters>>,
        total: Int = rows.size,
        partial: Int = 0,
    ): String {
        val models = rows.joinToString(",") { (name, counts) -> """{"label":"$name",${counts.fields()}}""" }
        return """{"action":"usage","channel":${get("channel")},"days":${get("days")},"totals":{${totals.fields()}},"models":[$models],"total":$total,"partial":$partial}"""
    }

    private fun reject(code: String) = """{"action":"error","code":"$code"}"""

    private suspend fun WorkbenchFlow.openUsage(answer: JsonObject.() -> String) {
        val default = pc.answer
        pc.answer = { if (it["action"].asString == "usage") it.answer() else default(it) }
        hub.resume()
        active()
        desk.openPage(Page.USAGE)
        active()
    }

    @Test fun usageStartsWithAllTimeAndKeepsTheChosenPeriodOnlyForThisComputer() = exercise {
        openUsage { page(combined, listOf("M" to combined)) }
        assertEquals(0, desk.usage.report?.days)
        desk.usage.choose(0)
        for (days in listOf(1, 7, 30)) {
            desk.usage.choose(days)
            active()
            assertEquals(days, desk.usage.report?.days)
        }
        desk.back()
        active()
        desk.openPage(Page.USAGE)
        active()
        assertEquals(30, desk.usage.report?.days)
        hub.pause()
        online = listOf(pc.second)
        hub.resume()
        until { !hub.checking && hub.computers.singleOrNull()?.id == pc.second }
        hub.select(hub.computers.single())
        active()
        assertNull(desk.usage.report)
        desk.openPage(Page.USAGE)
        active()
        assertEquals(0, desk.usage.report?.days)
        val reads = pc.inputs.filter { it["action"].asString == "usage" }
        assertEquals(listOf(0, 1, 7, 30, 30, 0), reads.map { it["days"].asInt })
        assertTrue(reads.all { it["channel"].asString == "owner" })
        leave()
    }

    @Test fun ownerPagesNeverFallBackMidwayAndOnlyRetryTheFailedWindowByChoice() = exercise {
        openUsage {
            when (count("usage")) {
                1 -> page(combined, listOf("A" to personal), total = 2)
                2 -> reject("unsupported")
                else -> page(combined, listOf("B" to peer), total = 2)
            }
        }
        val usage = desk.usage
        val position = usage.position
        desk.more(position, automatic = true)
        active()
        assertSame(position, desk.retryPage)
        assertEquals(Problem.UNSUPPORTED.hint, desk.error)
        assertEquals("A", usage.report?.models?.single()?.label)
        desk.more(position, automatic = false)
        active()
        assertFalse(usage.more)
        assertEquals(listOf("A", "B"), usage.report?.models?.map { it.label })
        assertEquals(combined, usage.report?.totals)
        val reads = pc.inputs.filter { it["action"].asString == "usage" }
        assertEquals(listOf(0, 1, 1), reads.map { it["offset"].asInt })
        assertTrue(reads.all { it["channel"].asString == "owner" })
        leave()
    }

    @Test fun changedOwnerTotalsWithTheSameModelCountRequireAFreshWindow() = exercise {
        openUsage {
            val top = Counters(1, if (count("usage") == 1) 10 else 15, 0, 0, 0)
            val rows = listOf("Top" to top) + List(30) { "M$it" to Counters(1, 1, 0, 0, 0) }
            val totals = Counters(31, top.uncachedInputTokens + 30, 0, 0, 0)
            page(totals, rows.drop(get("offset").asInt).take(get("limit").asInt), total = rows.size)
        }
        val usage = desk.usage
        val original = checkNotNull(usage.report)
        val position = usage.position
        assertEquals(40L, original.totals.totalTokens)
        assertEquals(30, original.models.size)
        desk.more(position, automatic = true)
        active()
        assertSame(original, usage.report)
        assertFalse(usage.more)
        assertTrue(usage.incomplete)
        assertEquals("用量已变化，请刷新。", desk.error)
        assertNull(desk.retryPage)
        desk.error = null
        desk.more(position, automatic = true)
        assertNull(desk.work)

        desk.refresh(catalog = true)
        active()
        assertNotSame(position, usage.position)
        assertTrue(usage.more)
        desk.more(usage.position, automatic = true)
        active()
        val fresh = checkNotNull(usage.report)
        assertFalse(usage.more)
        assertFalse(usage.incomplete)
        assertEquals(31, fresh.models.size)
        assertEquals(15L, fresh.models.first().counters.totalTokens)
        assertEquals(45L, fresh.totals.totalTokens)
        assertEquals(fresh.totals.totalTokens, fresh.models.sumOf { it.counters.totalTokens })
        val reads = pc.inputs.filter { it["action"].asString == "usage" }
        assertEquals(listOf(0, 30, 0, 30), reads.map { it["offset"].asInt })
        assertTrue(reads.all { it["channel"].asString == "owner" })
        leave()
    }

    @Test fun legacyModelOnALaterPageMergesBeforeRankingAndRefreshStartsWithOwnerAgain() = exercise {
        openUsage {
            when (get("channel").asString) {
                "owner" -> if (count("usage") == 1) reject("invalid_input") else page(combined, listOf("M" to combined))
                "personal" -> {
                    val rows = if (get("offset").asInt == 0) List(30) { "A$it" to personal } else listOf("M" to personal)
                    page(Counters(31, 310, 186, 310, 124), rows, total = 31, partial = 2)
                }
                else -> page(peer, listOf("M" to peer), partial = 1)
            }
        }
        val usage = desk.usage
        val result = checkNotNull(usage.report)
        assertEquals(UsageChannel.OWNER, result.channel)
        assertEquals(31, result.total)
        assertEquals(30, result.models.size)
        assertEquals(3, result.partial)
        assertEquals(Counters(32, 313, 188, 314, 125), result.totals)
        assertEquals("M", result.models.first().label)
        assertEquals(combined, result.models.first().counters)
        assertTrue(usage.more)
        val position = usage.position
        desk.more(position, automatic = true)
        active()
        assertFalse(usage.more)
        assertEquals(31, usage.report?.models?.map { it.label }?.distinct()?.size)
        val reads = pc.inputs.filter { it["action"].asString == "usage" }
        assertEquals(listOf("owner", "personal", "personal", "peer"), reads.map { it["channel"].asString })
        assertEquals(listOf(0, 0, 30, 0), reads.map { it["offset"].asInt })
        desk.refresh()
        active()
        assertNotSame(position, usage.position)
        assertEquals(40L, usage.report?.totals?.totalTokens)
        assertEquals(1, usage.report?.models?.size)
        hub.pause()
        hub.resume()
        active()
        assertNotSame(usage, desk.usage)
        assertEquals(combined, desk.usage.report?.totals)
        assertEquals(6, count("usage"))
        leave()
    }

    @Test fun deniedAndIncompleteLegacyReadsNeverPublishHalfAReport() = exercise {
        openUsage {
            val days = get("days").asInt
            when {
                days == 0 -> reject("denied")
                get("channel").asString == "owner" -> reject("unsupported")
                get("channel").asString == "peer" -> reject("busy")
                days == 1 -> page(personal, listOf("M" to personal))
                days == 7 -> page(personal, listOf("M" to personal), total = 501)
                get("offset").asInt == 0 -> page(combined, listOf("A" to personal), total = 2)
                else -> page(combined, emptyList(), total = 2)
            }
        }
        assertEquals(Problem.DENIED.hint, desk.error)
        assertEquals(1, count("usage"))
        val messages = listOf(
            1 to Problem.BUSY.hint,
            30 to Problem.PROTOCOL.hint,
            7 to "模型明细过多，请缩短时间范围或更新电脑版。",
        )
        for ((days, message) in messages) {
            desk.usage.choose(days)
            active()
            assertNull(desk.usage.report)
            assertEquals(message, desk.error)
            assertFalse(desk.usage.more)
        }
        assertEquals(9, count("usage"))
        leave()
    }

    @Test fun emptyLegacySourceDoesNotHideTheOtherSourceOrLeakIntoTheNextPeriod() = exercise {
        openUsage {
            when {
                get("channel").asString == "owner" -> reject("unsupported")
                get("channel").asString == "peer" && get("days").asInt == 0 -> page(peer, listOf("M" to peer))
                else -> page(zero, emptyList())
            }
        }
        assertEquals(peer, desk.usage.report?.totals)
        desk.usage.choose(7)
        active()
        assertEquals(zero, desk.usage.report?.totals)
        assertTrue(checkNotNull(desk.usage.report).models.isEmpty())
        assertFalse(desk.usage.more)
        assertEquals(6, count("usage"))
        leave()
    }

    @Test fun relayBadRequestIsNotAnOlderDesktop() = exercise {
        hub.resume()
        active()
        val original = relay.reply
        val calls = AtomicInteger()
        relay.reply = {
            if (it.route == "mobile/call") {
                calls.incrementAndGet()
                Reply("{}", 400)
            } else original(it)
        }
        desk.openPage(Page.USAGE)
        active()
        assertEquals(Problem.INVALID_INPUT.hint, desk.error)
        assertNull(desk.usage.report)
        assertEquals(1, calls.get())
        leave()
    }
}
