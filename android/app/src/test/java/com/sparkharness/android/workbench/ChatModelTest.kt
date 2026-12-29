package com.sparkharness.android.workbench

import org.junit.Assert.*
import org.junit.Test
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

class ChatModelTest {
    @Volatile private var selected = "m"
    @Volatile private var catalogReply: String? = null
    private val updated = """{"action":"overview","workspaces":[{"id":"w","name":"项目"}],"presets":[],
        "models":[{"id":"m","name":"模型"},{"id":"new","name":"新增","vision":true}],"defaultModelId":"m"}"""

    private suspend fun WorkbenchFlow.openExisting(holdPending: CountDownLatch? = null) {
        val usual = pc.answer
        pc.answer = { input ->
            when (val action = input["action"].asString) {
                "overview" -> catalogReply ?: usual(input)
                "history", "pending" -> {
                    if (action == "pending" && count("pending") == 2) holdPending?.await(4, TimeUnit.SECONDS)
                    val row = """{"id":"s","title":"问题","modelId":"$selected","updatedAt":1,"running":false}"""
                    val messages = when {
                        input.has("after") -> ""
                        input.has("before") -> """{"index":1,"role":"user","text":"问"}"""
                        else -> """{"index":2,"role":"assistant","text":"答"}"""
                    }
                    val more = !input.has("before") && !input.has("after")
                    val log = if (action == "history") ""","messages":[$messages],"hasMore":$more""" else ""
                    """{"action":"$action","session":$row$log}"""
                }
                else -> usual(input)
            }
        }
        open()
        chat.edit("未发送")
    }

    @Test fun pagingDuringAnEventReadRecoversTheSelectionWithoutAnotherEvent() = exercise {
        val route = relay.reply
        relay.reply = { request -> synchronized(pc) { route(request) } }
        val normal = pc.answer
        pc.answer = { input ->
            if (input["action"].asString != "watch") normal(input)
            else {
                val cursor = if (selected == "new") "b" else "a"
                val event = if (input["cursor"]?.asString == "a" && cursor == "b")
                    """{"workspaceId":"w","sessionId":"s","kind":"changed"}""" else ""
                """{"action":"watch","cursor":"$cursor","events":[$event],"reset":false}"""
            }
        }
        val release = CountDownLatch(1)
        openExisting(release)
        assertTrue(desk.eventDriven)
        catalogReply = updated
        selected = "new"
        try {
            until { count("pending") == 2 }
            assertEquals(Work.POLL, desk.work)
            assertEquals("new", chat.session?.modelId)
            assertTrue(chat.log.hasEarlier)
            assertEquals(1, count("overview"))
            desk.refresh(Work.MORE)
        } finally {
            release.countDown()
        }
        until { desk.work == null && chat.canSend }
        assertEquals(4, count("history")) // Open, interrupted update, older page, resumed update.
        assertEquals(2, count("overview"))
        assertEquals("new", chat.model?.id)
        assertEquals("未发送", chat.draft)
        assertEquals(listOf("问", "答"), chat.log.rows.map { it.text })
        assertEquals(0, count("selectModel") + count("send"))
        leave()
    }

    @Test fun aNewDesktopSelectionRefreshesOnceWithoutLosingTheDraftPhotoOrOlderPage() = exercise {
        openExisting()
        assertTrue(chat.beginImport(ImportKind.IMAGE))
        val photo = LocalInput.Photo(byteArrayOf(1, 2), 1, 1)
        chat.insert(checkNotNull(hub.seat.picking).apply { result = photo })
        selected = "new"
        catalogReply = updated
        desk.refresh(Work.MORE)
        active()
        assertEquals(1, count("overview"))
        desk.refresh(Work.POLL)
        active()
        assertEquals(2, count("overview"))
        assertEquals("new", chat.model?.id)
        assertEquals("未发送", chat.draft)
        assertSame(photo, chat.attachment)
        assertTrue(chat.canSend)
        assertEquals(listOf("问", "答"), chat.log.rows.map { it.text })
        assertEquals(0, count("selectModel") + count("send"))
        leave()
    }

    @Test fun missingSelectionsStayUnavailableWithoutPollingOrRepeatingAFreshCatalog() = exercise {
        openExisting()
        selected = "gone"
        repeat(2) {
            desk.refresh(Work.POLL)
            active()
        }
        assertEquals(2, count("overview"))
        assertNull(chat.model)
        assertFalse(chat.canSend)
        selected = "new"
        desk.refresh(catalog = true)
        active()
        desk.refresh(Work.POLL)
        active()
        assertEquals(3, count("overview"))
        assertNull(chat.model)
        catalogReply = updated
        desk.refresh(catalog = true)
        active()
        assertEquals(4, count("overview"))
        assertEquals("new", chat.model?.id)
        assertEquals("未发送", chat.draft)
        assertTrue(chat.canSend)
        assertEquals(0, count("selectModel") + count("send"))
        leave()
    }

    @Test fun failedCatalogLookupDoesNotInvalidateHistoryOrTriggerAnotherLookup() = exercise {
        openExisting()
        selected = "new"
        catalogReply = """{"action":"error","code":"not_found"}"""
        repeat(2) {
            desk.refresh(Work.POLL)
            active()
        }
        assertEquals(2, count("overview"))
        assertNotNull(desk.error)
        assertEquals("答", chat.log.rows.single().text)
        assertTrue(chat.promptLive)
        assertFalse(chat.canSend)
        catalogReply = updated
        desk.refresh(catalog = true)
        active()
        assertEquals(3, count("overview"))
        assertNull(desk.error)
        assertEquals("未发送", chat.draft)
        assertTrue(chat.canSend)
        leave()
    }
}
