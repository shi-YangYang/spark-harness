package com.sparkharness.android.workbench

import com.sparkharness.android.team.Model
import com.sparkharness.android.team.Reply
import com.sparkharness.android.team.Target
import kotlinx.coroutines.cancel
import kotlinx.coroutines.currentCoroutineContext
import org.junit.Assert.*
import org.junit.Test
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

class FirstMessageTest {
    /** A different id than the chat already in the list; the default model is not the first. */
    private class Computer(flow: WorkbenchFlow) {
        @Volatile var optionsAvailable = true
        @Volatile var rejectCreate: String? = null
        @Volatile var rejectSend: String? = null
        @Volatile private var model = "m"

        private fun overview(): String {
            val choices = if (optionsAvailable) """{"id":"visual","name":"图片","vision":true},""" else ""
            val preset = if (optionsAvailable) """{"id":"lite","name":"极简"}""" else ""
            return """{"action":"overview","workspaces":[{"id":"w","name":"项目"},{"id":"z","name":"项目"}],
                "models":[${choices}{"id":"m","name":"模型"}],"presets":[$preset],"defaultModelId":"m","defaultWorkspaceId":"w"}"""
        }

        private fun response(action: String, failure: String? = null): String {
            if (failure != null) return """{"action":"error","code":"$failure"}"""
            val log = if (action == "history") ""","messages":[],"hasMore":false""" else ""
            return """{"action":"$action","session":{"id":"ack","modelId":"$model","title":"新会话",
                "updatedAt":1700000000002,"running":false}$log}"""
        }

        init {
            val usual = flow.pc.answer
            flow.pc.answer = { request ->
                val action = request["action"].asString
                when {
                    action == "overview" -> overview()
                    action == "create" -> {
                        model = request["modelId"].asString
                        response(action, rejectCreate)
                    }
                    request["sessionId"]?.asString != "ack" -> usual(request)
                    action == "send" -> {
                        flow.onSend?.invoke()
                        response(action, rejectSend)
                    }
                    else -> response(action)
                }
            }
        }
    }

    private suspend fun WorkbenchFlow.startDraft(): Computer {
        val computer = Computer(this)
        hub.resume()
        active()
        desk.openDraft()
        active()
        return computer
    }

    private fun WorkbenchFlow.requests(action: String) = pc.inputs.filter { it["action"].asString == action }

    @Test fun onlyLongUnfilteredModelListsMoveTheCurrentModelFirst() {
        val models = List(11) { Model("id$it", "Nova $it") }
        val short = models.take(10)
        assertSame(short, short.matchingModels("", "id9"))
        assertEquals(listOf(models[9]) + models.take(9) + models.last(), models.matchingModels("  ", "id9"))
        assertEquals(models, models.matchingModels("nova", "id9"))
        assertSame(models, models.matchingModels("", "removed"))
    }

    @Test fun legacyModelLabelsHideOnlyTheirOwnCodeAndKeepSelectionAndRouting() = exercise {
        Computer(this)
        val usual = pc.answer
        pc.answer = { request ->
            if (request["action"].asString != "overview") usual(request)
            else """{"action":"overview","workspaces":[{"id":"w","name":"项目"}],"presets":[],
                "defaultModelId":"routeZ2","models":[
                {"id":"routeZ2","name":"Nova · routeZ"},
                {"id":"routeA1","name":"Nova · routeA","vision":true},
                {"id":"named","name":"Nova（1）"},
                {"id":"hidden-id","name":"模型 · hidden"},
                {"id":"public-id","name":"Core · routeA"},
                {"id":"lite","name":"Core · lite"}]}"""
        }
        hub.resume()
        active()
        assertEquals(
            listOf("Nova（3）", "Nova（2）", "Nova（1）", "模型", "Core · routeA", "Core · lite"),
            desk.overview.models.map { it.name },
        )
        desk.openDraft()
        active()
        assertEquals("routeZ2", first.model?.id)
        assertEquals("Nova（3）", first.model?.name)
        val models = desk.overview.models
        assertEquals(listOf("routeZ2", "routeA1", "named"), models.matchingModels(" nOvA ").map { it.id })
        assertTrue(models.matchingModels("routeZ").isEmpty())
        assertSame(models, models.matchingModels("  "))
        val match = models.matchingModels("Nova（2）").single()
        assertEquals("routeZ2", first.model?.id)
        first.selectModel(match.id)
        assertTrue(checkNotNull(first.model).vision)
        first.edit("你好")
        first.send()
        active()
        assertEquals("routeA1", requests("create").single()["modelId"].asString)
        assertEquals("routeA1", requests("send").single()["modelId"].asString)
        assertEquals("Nova（2）", chat.model?.name)
        leave()
    }

    @Test fun whitespaceIsOnlyAnEditingBufferAndIndentedFirstMessagesResumeVerbatim() = exercise {
        startDraft()
        first.edit("删除正文")
        val spaces = "  \t\n\u3000"
        first.edit(spaces)
        assertEquals(spaces, first.draft)
        assertFalse(first.canSend)
        assertFalse(hub.seat.hasDrafts)
        first.send()
        desk.back()
        active()
        assertNull(hub.seat.notice)
        assertTrue(hub.seat.newDrafts.isEmpty())
        desk.openDraft()
        active()
        assertEquals("", first.draft)
        first.selectPreset("lite")
        first.edit("  ")
        first.edit(first.draft + "第一行\n\t第二行  ")
        desk.back()
        active()
        assertTrue(hub.seat.hasDrafts)
        desk.openDraft()
        active()
        val original = "  第一行\n\t第二行  "
        assertEquals(original, first.draft)
        assertEquals("lite", first.preset?.id)
        assertEquals(0, count("create") + count("send"))
        first.send()
        active()
        assertEquals(original, requests("send").single()["text"].asString)
        assertFalse(hub.seat.hasDrafts)
        leave()
    }

    @Test fun newAndBackAreReadOnlyAndOneTapCreatesThenSendsToTheAcknowledgedTarget() = exercise {
        startDraft()
        assertEquals(Page.DRAFT, desk.page)
        assertNull(hub.seat.session)
        assertNull(desk.chat)
        assertEquals("m", first.model?.id)
        assertTrue(first.defaultPreset)
        first.send()
        first.edit("   ")
        first.send()
        first.edit("dsh-session:local")
        first.send()
        assertNotNull(desk.error)
        first.edit("新的问题")
        val previous = first
        desk.back()
        active()
        assertTrue(hub.seat.hasDrafts)
        assertTrue(hub.seat.drafts.isEmpty())
        assertEquals(1, desk.sessions.list.total)
        desk.openDraft()
        active()
        previous.edit("过期输入")
        previous.send()
        assertEquals("新的问题", first.draft)
        assertEquals(0, count("create") + count("send") + count("history") + count("pending"))
        val current = first
        current.send()
        current.send()
        active()
        assertEquals(Target("w", "ack"), chat.target)
        assertTrue(chat.promptLive)
        assertFalse(hub.seat.hasDrafts)
        assertFalse(current.canSend)
        assertEquals(listOf("create", "send"), pc.inputs.map { it["action"].asString }.filter { it in setOf("create", "send") })
        val create = requests("create").single()
        assertEquals("m", create["modelId"].asString)
        assertFalse(create.has("presetId"))
        assertEquals("w", create["workspaceId"].asString)
        val sent = requests("send").single()
        assertEquals("新的问题", sent["text"].asString)
        assertEquals("m", sent["modelId"].asString)
        assertEquals("ack", sent["sessionId"].asString)
        assertEquals("w", sent["workspaceId"].asString)
        leave()
    }

    @Test fun removedModelAndPresetCannotSilentlyFallBackOnRefresh() = exercise {
        val computer = startDraft()
        first.edit("保留")
        first.selectModel("visual")
        first.selectPreset("lite")
        assertTrue(first.canSend)
        computer.optionsAvailable = false
        desk.refresh(catalog = true)
        active()
        assertNull(first.model)
        assertNull(first.preset)
        assertFalse(first.defaultPreset)
        first.send()
        first.selectModel("m")
        assertFalse(first.canSend)
        first.selectPreset(null)
        assertTrue(first.canSend)
        assertEquals("保留", first.draft)
        assertEquals(0, count("create") + count("send") + count("selectModel"))
        leave()
    }

    @Test fun noticeAndWorkspaceChangesKeepDraftsSeparateAndDifferentComputerStartsEmpty() = exercise {
        Computer(this)
        open()
        chat.edit("现有会话")
        desk.back()
        active()
        desk.openDraft()
        active()
        first.edit("工作区一")
        first.selectPreset("lite")
        desk.openNotice(Target("z", "s"))
        active()
        assertEquals(Target("z", "s"), chat.target)
        assertEquals("", chat.draft)
        desk.back()
        active()
        desk.openDraft()
        active()
        assertEquals("", first.draft)
        first.edit("工作区二")
        desk.back()
        active()
        desk.changeWorkspace("w")
        active()
        desk.openDraft()
        active()
        assertEquals("工作区一", first.draft)
        assertEquals("lite", first.preset?.id)
        assertEquals("现有会话", hub.seat.drafts[target])
        assertEquals("工作区二", hub.seat.newDrafts["z"]?.text)
        hub.pause()
        online = listOf(pc.second)
        hub.resume()
        until { !hub.checking && hub.computers.singleOrNull()?.id == pc.second }
        hub.select(hub.computers.single())
        active()
        assertFalse(hub.seat.hasDrafts)
        assertNull(desk.editor)
        assertEquals(0, count("create") + count("send"))
        leave()
    }

    @Test fun sharedFileAndPickedFileStayLocalUntilSendAndNeverSurviveRebind() = exercise {
        Computer(this)
        hub.resume()
        active()
        desk.openPage(Page.FILES)
        active()
        desk.files.open(desk.files.list.rows.single())
        active()
        desk.attachFile()
        active()
        desk.openDraft()
        active()
        first.edit("查看文件")
        assertEquals("a", (first.attachment as Attachment.File).preview.attachmentId)
        desk.openNotice(target)
        assertEquals(Page.DRAFT, desk.page)
        hub.pause()
        hub.resume()
        active()
        assertNull(first.attachment)
        assertEquals("查看文件", first.draft)
        assertNotNull(hub.seat.notice)
        desk.pickFile()
        active()
        desk.back()
        active()
        assertEquals(Page.DRAFT, desk.page)
        desk.pickFile()
        active()
        desk.files.open(desk.files.list.rows.single())
        active()
        desk.attachFile()
        active()
        assertEquals(0, count("create") + count("send"))
        first.send()
        active()
        assertEquals("a", requests("send").single()["attachmentId"].asString)
        assertEquals(1, count("create"))
        assertNull(chat.attachment)
        leave()
    }

    @Test fun phoneImportResumesOnlyThisDraftAndUsesSelectedPresetAndVisionModel() = exercise {
        startDraft()
        first.edit("消息")
        assertFalse(first.beginImport(ImportKind.IMAGE))
        first.selectModel("visual")
        first.selectPreset("lite")
        assertTrue(first.beginImport(ImportKind.TEXT))
        val original = first
        val text = hub.seat.picking!!
        hub.pause()
        hub.document { LocalInput.Text("附件文字") }
        hub.resume()
        active()
        original.insert(text)
        assertEquals("消息", first.draft)
        first.insert(text)
        first.insert(text)
        assertEquals("消息\n附件文字", first.draft)
        assertTrue(first.beginImport(ImportKind.IMAGE))
        val photo = hub.seat.picking!!
        hub.document { LocalInput.Photo(byteArrayOf(-1, -40, -1, -39), 1, 1) }
        until { photo.result != null }
        first.insert(photo)
        first.selectModel("m")
        assertFalse(first.canSend)
        first.selectModel("visual")
        assertTrue(first.canSend)
        first.send()
        active()
        assertEquals("lite", requests("create").single()["presetId"].asString)
        val sent = requests("send").single()
        assertEquals("visual", sent["modelId"].asString)
        assertEquals("消息\n附件文字", sent["text"].asString)
        assertTrue(sent.has("image"))
        assertFalse(sent.has("attachmentId"))
        assertNull(chat.attachment)
        leave()
    }

    @Test fun knownSendFailureStaysOnRealSessionAndManualRetryDoesNotCreateAgain() = exercise {
        val computer = startDraft()
        val initial = first
        initial.edit("内容")
        computer.rejectSend = "busy"
        initial.send()
        active()
        assertEquals(Page.CHAT, desk.page)
        assertEquals(Target("w", "ack"), chat.target)
        assertEquals("内容", chat.draft)
        assertTrue(hub.seat.newDrafts.isEmpty())
        assertTrue(chat.canSend)
        assertNotNull(desk.error)
        assertFalse(requests("history").single().has("sendReceipt"))
        computer.rejectSend = null
        desk.refresh()
        active()
        initial.send()
        assertEquals(1, count("send"))
        chat.edit("改后内容")
        chat.send()
        active()
        assertEquals(1, count("create"))
        assertEquals(listOf("内容", "改后内容"), requests("send").map { it["text"].asString })
        assertTrue(requests("send").all { it["sessionId"].asString == "ack" })
        assertFalse(hub.seat.hasDrafts)
        leave()
    }

    @Test fun ambiguousCreateBlocksResubmissionAcrossRefreshAndReconnectUntilReviewed() {
        for (code in listOf("unavailable", "busy", "denied", "not_found")) exercise {
            val computer = startDraft()
            first.edit("保留原稿")
            first.selectModel("visual")
            computer.rejectCreate = code
            first.send()
            active()
            first.send()
            active()
            assertEquals(code, 1, count("create"))
            assertTrue(code, hub.seat.uncertain)
            assertNull(hub.seat.session)
            desk.refresh(catalog = true)
            active()
            assertFalse(first.canSend)
            first.send()
            hub.pause()
            hub.resume()
            active()
            assertEquals("保留原稿", first.draft)
            assertFalse(first.canSend)
            first.send()
            desk.back()
            active()
            assertEquals(Page.SESSIONS, desk.page)
            assertTrue(hub.seat.uncertain)
            assertEquals(1, count("create"))
            assertEquals(0, count("send"))

            // The explicit review action refreshes choices, never the write.
            computer.optionsAvailable = false
            hub.seat.uncertain = false
            desk.refresh(catalog = true)
            active()
            desk.openDraft()
            active()
            assertEquals("保留原稿", first.draft)
            assertFalse(first.canSend)
            first.selectModel("m")
            assertTrue(first.canSend)
            assertEquals(1, count("create"))
            assertEquals(0, count("send"))
            leave()
        }
    }

    @Test fun onlyUnconfirmedCreateReturnsToFreshRecentSessionsInsteadOfPagedSearch() = exercise {
        val computer = Computer(this)
        val answer = pc.answer
        pc.answer = { request ->
            if (request["action"].asString != "sessions" || !request.has("query")) answer(request)
            else {
                val offset = request["offset"].asInt
                val rows = (offset until minOf(31, offset + request["limit"].asInt)).joinToString(",") { id ->
                    """{"id":"old$id","title":"旧会话","updatedAt":1700000000001,"running":false}"""
                }
                """{"action":"sessions","sessions":[$rows],"total":31}"""
            }
        }
        hub.resume()
        active()
        hub.seat.searching = true
        desk.sessions.search("旧会话")
        active()
        val list = desk.sessions.list
        val position = list.position
        desk.more(position, automatic = true)
        active()
        assertTrue(list.paged)
        val reads = count("sessions")
        desk.openDraft()
        active()
        first.edit("待核对")
        desk.back()
        active()
        assertSame(position, list.position)
        assertEquals("旧会话", hub.seat.search)
        assertEquals(reads, count("sessions"))

        desk.openDraft()
        active()
        computer.rejectCreate = "unavailable"
        first.send()
        active()
        desk.back()
        active()
        assertTrue(hub.seat.uncertain)
        assertEquals("待核对", hub.seat.newDrafts["w"]?.text)
        assertFalse(hub.seat.searching)
        assertNotSame(position, list.position)
        assertEquals(reads + 1, count("sessions"))
        val latest = requests("sessions").last()
        assertFalse(latest.has("query"))
        assertFalse(latest["archived"].asBoolean)
        assertEquals(0, latest["offset"].asInt)
        assertNull(hub.seat.session)
        assertEquals(1, count("create"))
        assertEquals(0, count("send"))
        leave()
    }

    @Test fun notFoundCreateStillNeedsReviewWhenCatalogDropsTheWorkspace() = exercise {
        val computer = startDraft()
        computer.rejectCreate = "not_found"
        val answer = pc.answer
        pc.answer = { request ->
            if (request["action"].asString == "overview")
                """{"action":"overview","workspaces":[],"models":[],"presets":[]}"""
            else answer(request)
        }
        first.edit("原工作区的消息")
        first.send()
        active()
        assertNull(desk.workspace)
        assertEquals(Page.SESSIONS, desk.page)
        assertTrue(hub.seat.uncertain)
        assertEquals("原工作区的消息", hub.seat.newDrafts["w"]?.text)
        assertEquals(1, count("create"))
        assertEquals(0, count("send"))
        leave()
    }

    @Test fun invalidCreateInputLeavesDraftEditableWithoutReview() = exercise {
        val computer = startDraft()
        computer.rejectCreate = "invalid_input"
        first.edit("可以修改")
        first.send()
        active()
        assertFalse(hub.seat.uncertain)
        assertEquals("可以修改", first.draft)
        assertTrue(first.canSend)
        assertEquals(1, count("create"))
        assertEquals(0, count("send"))
        leave()
    }

    @Test fun unconfirmedCreationDoesNotSendOrReplayAfterReconnect() = exercise {
        val computer = startDraft()
        computer.rejectCreate = "failed"
        first.edit("待核对")
        first.send()
        active()
        assertTrue(hub.seat.uncertain)
        hub.pause()
        hub.resume()
        active()
        assertEquals("待核对", first.draft)
        assertFalse(first.canSend)
        first.send()
        assertEquals(1, count("create"))
        assertEquals(0, count("send"))
        leave()
        assertFalse(hub.seat.hasDrafts)
    }

    @Test fun interruptionAfterCreationResumesIntoTheAcknowledgedTargetWithoutReplaying() = exercise {
        startDraft()
        val release = CountDownLatch(1)
        onSend = { release.await(4, TimeUnit.SECONDS) }
        first.edit("仅一次")
        first.send()
        until { count("send") == 1 }
        hub.pause()
        release.countDown()
        hub.resume()
        active()
        assertTrue(hub.seat.uncertain)
        assertEquals(Target("w", "ack"), chat.target)
        assertFalse(chat.canSend)
        assertEquals("仅一次", chat.draft)
        assertEquals(1, count("create"))
        assertEquals(1, count("send"))
        leave()
    }

    /** Lose the response after the desktop decrypted the send; retain only its wire id. */
    private suspend fun WorkbenchFlow.loseSend(initial: Boolean = false): String {
        val release = CountDownLatch(1)
        onSend = { release.await(4, TimeUnit.SECONDS) }
        if (initial) {
            startDraft()
            first.selectModel("visual")
            first.edit("仅一次")
            assertTrue(first.beginImport(ImportKind.IMAGE))
            val photo = hub.seat.picking!!
            hub.document { LocalInput.Photo(byteArrayOf(-1, -40, -1, -39), 1, 1) }
            until { photo.result != null }
            first.insert(photo)
            first.send()
        } else {
            open()
            chat.edit("仅一次")
            chat.send()
        }
        until { count("send") == 1 }
        val id = relay.ledger.last { it.route == "mobile/call" }.body["requestId"].asString
        hub.pause()
        release.countDown()
        assertTrue(hub.seat.uncertain)
        return id
    }

    private fun WorkbenchFlow.confirmOnRead(id: String, wait: CountDownLatch? = null) {
        val normal = pc.answer
        pc.answer = { request ->
            val reply = normal(request)
            if (request["sendReceipt"]?.asString == id) {
                wait?.await(4, TimeUnit.SECONDS)
                reply.dropLast(1) + ""","sendReceipt":"$id"}"""
            } else reply
        }
    }

    @Test fun cancelledWriteKeepsItsReceiptBeforeTheViewCloses() = exercise {
        open()
        val normal = relay.reply
        relay.reply = { request ->
            val response = normal(request)
            if (request.route == "mobile/call" && pc.inputs.last()["action"].asString == "send")
                Reply("{}", 503)
            else response
        }
        chat.edit("继续")
        desk.write {
            try {
                chat.deliver(chat.draft, "m")
            } finally {
                // The stream cancels the writer before its transport failure reaches Requests.
                currentCoroutineContext().cancel()
            }
        }
        active()
        val id = relay.ledger.last { it.route == "mobile/call" }.body["requestId"].asString
        assertNull(desk.error)
        assertEquals(id, hub.seat.unresolvedSend)
        assertFalse(chat.canSend)
        hub.pause()
        confirmOnRead(id)
        hub.resume()
        active()
        assertFalse(hub.seat.uncertain)
        assertEquals("", chat.draft)
        assertEquals(1, count("send"))
        leave()
    }

    @Test fun reconnectConfirmsFirstAndFollowingMessagesWithoutCreatingOrSendingAgain() {
        for (initial in listOf(true, false)) exercise {
            val id = loseSend(initial)
            confirmOnRead(id)
            hub.resume()
            active()
            assertFalse(hub.seat.uncertain)
            assertNull(hub.seat.notice)
            assertNull(desk.error)
            assertFalse(hub.seat.hasDrafts)
            assertEquals("", chat.draft)
            assertEquals(if (initial) "ack" else "s", chat.target.sessionId)
            assertTrue(chat.promptLive)
            assertFalse(chat.canSend)
            desk.refresh()
            active()
            assertEquals(listOf(id), requests("history").mapNotNull { it["sendReceipt"]?.asString })
            assertFalse(requests("send").single().has("sendReceipt"))
            assertEquals(if (initial) 1 else 0, count("create"))
            leave()
        }
    }

    @Test fun legacyHistoryFallsBackOnceAndIdenticalWordsNeverConfirmDelivery() = exercise {
        val id = loseSend()
        val normal = pc.answer
        pc.answer = { request ->
            if (request.has("sendReceipt")) """{"action":"error","code":"invalid_input"}"""
            else normal(request).replace(""""messages":[]""", """"messages":[{"index":1,"role":"user","text":"仅一次"}]""")
        }
        hub.resume()
        active()
        assertEquals("仅一次", chat.log.rows.single().text)
        desk.refresh()
        active()
        assertEquals(listOf(id), requests("history").mapNotNull { it["sendReceipt"]?.asString })
        assertTrue(hub.seat.uncertain)
        assertEquals("仅一次", chat.draft)
        assertFalse(chat.canSend)
        assertEquals(1, count("send"))
        leave()
    }

    @Test fun lateReceiptDoesNotClearAnEditedDraftOrAnUnrelatedReview() {
        for (manual in listOf(true, false)) exercise {
            val id = loseSend()
            val release = CountDownLatch(1)
            confirmOnRead(id, release)
            hub.resume()
            until { requests("history").any { it.has("sendReceipt") } }
            if (manual) {
                hub.seat.uncertain = false
                hub.seat.uncertain = true // a different write now requires review
            } else {
                hub.seat.save(chat.recipient, "改写")
                hub.seat.save(chat.recipient, "仅一次")
            }
            release.countDown()
            active()
            assertTrue(chat.log.loaded)
            assertTrue(hub.seat.uncertain)
            assertEquals("仅一次", chat.draft)
            assertFalse(chat.canSend)
            assertEquals(1, count("send"))
            leave()
        }
    }
}
