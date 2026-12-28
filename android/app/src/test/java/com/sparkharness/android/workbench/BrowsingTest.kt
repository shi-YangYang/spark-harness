package com.sparkharness.android.workbench

import org.junit.Assert.*
import org.junit.Test
import java.util.concurrent.atomic.AtomicInteger

class BrowsingTest {
    private fun WorkbenchFlow.directory(failFirstAppend: Boolean = false) {
        val default = pc.answer
        var fail = failFirstAppend
        pc.answer = { request ->
            when (request["action"].asString) {
                "files" -> {
                    val offset = request["offset"].asInt
                    if (fail && offset > 0) {
                        fail = false
                        """{"action":"error","code":"busy"}"""
                    } else {
                        val total = if (request.has("directoryId")) 0 else 45
                        val rows = (offset until minOf(total, offset + request["limit"].asInt)).joinToString(",") { index ->
                            val kind = if (index == 35) "directory" else "file"
                            val name = if (index == 35) "minutes" else "minute-$index.md"
                            """{"id":"f$index","name":"$name","kind":"$kind","path":"$name"}"""
                        }
                        """{"action":"files","workspaceId":"w","entries":[$rows],"total":$total,"incomplete":false}"""
                    }
                }
                "preview" -> {
                    val id = request["fileId"].asString
                    val name = "minute-" + id.drop(1) + ".md"
                    if (id == "f44") """{"action":"error","code":"not_found"}"""
                    else """{"action":"preview","workspaceId":"w","fileId":"$id","path":"$name","bytes":8,"text":"abc","truncated":true,"attachmentId":"a$id"}"""
                }
                else -> default(request)
            }
        }
    }

    @Test fun folderAndPreviewKeepTheSearchedWindowUnlessTheEntryIsGone() = exercise {
        directory()
        hub.resume()
        active()
        desk.openPage(Page.FILES)
        active()
        val files = desk.files
        files.searching = true
        files.search("  ")
        assertNull(desk.work)
        files.search("minute")
        assertEquals(Work.SEARCH, desk.work)
        active()
        val position = files.list.position
        desk.more(position, automatic = true)
        active()
        assertEquals(45, files.list.rows.size)
        position.index = 34
        position.offsetPx = 17
        for (text in listOf(" minute ", "minute")) {
            files.search(text)
            assertEquals(text, files.query)
            assertNull(desk.work)
            assertSame(position, files.list.position)
        }
        files.open(files.list.rows[35])
        active()
        assertEquals("minutes", files.directory?.name)
        assertFalse(files.searching)
        assertNotSame(position, files.list.position)
        val calls = count("files")
        desk.back()
        active()
        assertTrue(files.searching)
        assertEquals("minute", files.query)
        files.open(files.list.rows[37])
        active()
        assertEquals("minute-37.md", files.preview?.path)
        desk.back()
        active()
        assertEquals(Page.FILES, desk.page)
        assertNull(files.preview)
        assertSame(position, files.list.position)
        assertEquals(34, files.list.position.index)
        assertEquals(17, files.list.position.offsetPx)
        assertEquals("minute-37.md", files.list.rows[37].name)
        assertEquals(calls, count("files"))
        files.open(files.list.rows[44])
        active()
        assertNotNull(desk.error)
        desk.back()
        active()
        assertNotSame(position, files.list.position)
        assertEquals(30, files.list.rows.size)
        assertEquals(calls + 1, count("files"))
        desk.back()
        assertFalse(files.searching)
        assertEquals(Work.OPEN, desk.work)
        active()
        assertEquals(Page.FILES, desk.page)
        assertFalse(pc.inputs.last { it["action"].asString == "files" }.has("query"))
        assertEquals(0, count("history"))
        leave()
    }

    @Test fun reconnectReadsTheRootQueryOnceWithFreshEntriesUntilSearchIsClosed() = exercise {
        val fresh = pc.answer
        directory()
        hub.resume()
        active()
        desk.openPage(Page.FILES)
        active()
        desk.files.searching = true
        desk.files.search(" 1 ")
        active()
        val stale = desk.files.list.position
        desk.more(stale, automatic = true)
        active()
        val before = count("files")
        hub.pause()
        pc.answer = fresh
        hub.resume()
        active()
        val read = pc.inputs.filter { it["action"].asString == "files" }.drop(before).single()
        assertEquals("1", read["query"]?.asString)
        assertEquals(0, read["offset"].asInt)
        assertTrue(desk.files.searching)
        assertEquals(" 1 ", desk.files.query)
        assertNotSame(stale, desk.files.list.position)
        assertEquals("1.txt", desk.files.list.rows.single().name)
        assertNull(desk.seat.pendingFileQuery)
        desk.back()
        active()
        hub.pause()
        hub.resume()
        active()
        assertFalse(desk.files.searching)
        assertFalse(pc.inputs.last { it["action"].asString == "files" }.has("query"))
        leave()
    }

    @Test fun reconnectDoesNotExpandSubfolderSearchOrResumeAPickerOrRemovedWorkspace() = exercise {
        suspend fun interruptSearch() {
            desk.files.searching = true
            desk.files.search("minute")
            hub.pause()
            hub.resume()
            active()
            assertFalse(desk.files.searching)
            assertNull(desk.files.term)
        }
        directory()
        hub.resume()
        active()
        desk.openPage(Page.FILES)
        active()
        desk.more(desk.files.list.position, automatic = true)
        active()
        desk.files.open(desk.files.list.rows[35])
        active()
        assertNotNull(desk.files.directory)
        interruptSearch()
        assertEquals(Page.FILES, desk.page)
        assertNull(desk.files.directory)
        assertFalse(pc.inputs.last { it["action"].asString == "files" }.has("query"))

        desk.openPage(Page.SESSIONS)
        active()
        desk.openDraft()
        active()
        desk.pickFile()
        active()
        val before = count("files")
        interruptSearch()
        assertEquals(Page.DRAFT, desk.page)
        assertEquals(before, count("files"))

        desk.openPage(Page.FILES)
        active()
        workspaces("other")
        interruptSearch()
        assertEquals(Page.SESSIONS, desk.page)
        assertNull(desk.workspace)
        assertEquals(before + 1, count("files"))
        leave()
    }

    @Test fun failedAppendKeepsTheWindowAndRetriesOnlyByChoiceAtTheSameOffset() = exercise {
        directory(failFirstAppend = true)
        hub.resume()
        active()
        desk.openPage(Page.FILES)
        active()
        val list = desk.files.list
        val position = list.position
        desk.more(position, automatic = true)
        desk.more(position, automatic = true)
        active()
        assertEquals(30, list.offset)
        assertTrue(list.hasMore)
        assertSame(position, desk.retryPage)
        assertNotNull(desk.error)
        desk.more(position, automatic = true)
        desk.error = null
        desk.more(position, automatic = true)
        assertNull(desk.work)
        desk.more(position, automatic = false)
        active()
        assertNull(desk.retryPage)
        assertFalse(list.hasMore)
        assertEquals(45, list.rows.size)
        assertEquals(listOf(0, 30, 30), pc.inputs.filter { it["action"].asString == "files" }.map { it["offset"].asInt })
        desk.files.search("minute")
        active()
        assertNotSame(position, list.position)
        assertTrue(list.hasMore)
        desk.more(position, automatic = true)
        assertNull(desk.work)
        assertEquals(30, list.rows.size)
        leave()
    }

    @Test fun previewCanJoinAnUnsentDraftOrAnExplicitExistingRecipientButNeverAnotherLink() = exercise {
        hub.resume()
        active()
        desk.openDraft()
        active()
        first.edit("保留原来的草稿")
        desk.back()
        active()
        desk.openPage(Page.FILES)
        active()
        val original = desk.files.list.rows.single()
        desk.files.open(original)
        active()
        val preview = checkNotNull(desk.files.preview)
        desk.openDraft(preview)
        active()
        assertEquals("保留原来的草稿", first.draft)
        assertSame(preview, (first.attachment as Attachment.File).preview)
        assertEquals(0, count("history"))
        desk.back()
        active()
        desk.openPage(Page.FILES)
        active()
        val stale = desk.files.list.position
        hub.pause()
        hub.resume()
        active()
        desk.files.open(original, stale)
        assertEquals(Page.FILES, desk.page)
        desk.files.open(desk.files.list.rows.single())
        active()
        val fresh = checkNotNull(desk.files.preview)
        assertNotSame(preview, fresh)
        desk.openDraft(preview)
        assertEquals(Page.PREVIEW, desk.page)
        desk.attachFile()
        active()
        assertEquals(Page.SESSIONS, desk.page)
        assertSame(fresh, desk.toAttach)
        desk.openChat("s")
        active()
        assertEquals(target, chat.target)
        assertSame(fresh, (chat.attachment as Attachment.File).preview)
        assertEquals("保留原来的草稿", desk.seat.newDrafts["w"]?.text)
        assertEquals(0, count("create") + count("send"))
        leave()
    }

    @Test fun archivingAndRestoringLeaveGlobalNoticesUntouched() = exercise {
        hub.resume()
        active()
        val session = desk.sessions.list.rows.single()
        desk.sessions.archive(session)
        active()
        assertNull(desk.error)
        assertNull(desk.seat.notice)

        val existing = "请重新添加附件。"
        desk.seat.notice = existing
        desk.sessions.archive(session.copy(archived = true))
        active()
        assertNull(desk.error)
        assertEquals(existing, desk.seat.notice)
        val writes = pc.inputs.filter { it["action"].asString == "archive" }
        assertEquals(listOf(true, false), writes.map { it["archived"].asBoolean })
        for (write in writes) {
            assertEquals(target.workspaceId, write["workspaceId"].asString)
            assertEquals(target.sessionId, write["sessionId"].asString)
        }
        leave()
    }

    @Test fun sessionSearchDebouncesOnlyNonEmptyTermsAndClearsImmediately() = exercise {
        hub.resume()
        active()
        val sessions = desk.sessions
        val initial = sessions.list.position
        desk.seat.searching = true
        sessions.search("  ")
        assertSame(initial, sessions.list.position)
        assertNull(desk.work)

        sessions.search(" qa ")
        assertEquals(Work.SEARCH, desk.work)
        active()
        val matches = sessions.list.position
        sessions.search(" qa d ")
        assertNotSame(matches, sessions.list.position)
        assertEquals(Work.SEARCH, desk.work)
        active()
        sessions.search("")
        assertEquals(Work.OPEN, desk.work)
        assertTrue(desk.seat.searching)
        active()

        sessions.search("qa")
        active()
        sessions.endSearch()
        assertEquals(Work.OPEN, desk.work)
        assertFalse(desk.seat.searching)
        assertEquals("", desk.seat.search)
        active()
        val reads = pc.inputs.filter { it["action"].asString == "sessions" }
        assertEquals(listOf(null, "qa", "qa d", null, "qa", null), reads.map { it["query"]?.asString })
        leave()
    }

    @Test fun readingADeepSessionPreservesItsSearchAndExplicitArchiveChangeResetsIt() = exercise {
        val default = pc.answer
        pc.answer = { request ->
            if (request["action"].asString != "sessions" || !request.has("query")) default(request)
            else {
                val offset = request["offset"].asInt
                val total = if (request["archived"].asBoolean) 0 else 45
                val rows = (offset until minOf(total, offset + request["limit"].asInt)).joinToString(",") { index ->
                    val id = if (index == 37) "s" else "s$index"
                    """{"id":"$id","title":"问题","updatedAt":1700000000001,"running":false}"""
                }
                """{"action":"sessions","sessions":[$rows],"total":$total}"""
            }
        }
        hub.resume()
        active()
        val list = desk.sessions.list
        desk.seat.searching = true
        desk.sessions.search("问题")
        active()
        val position = list.position
        desk.more(position, automatic = true)
        active()
        assertEquals(0, count("history"))
        val reads = count("sessions")
        position.index = 33
        position.offsetPx = 17
        for (text in listOf("问题 ", " 问题 ", "问题")) {
            desk.sessions.search(text)
            assertEquals(text, desk.seat.search)
            assertNull(desk.work)
            assertSame(position, list.position)
        }
        assertEquals(17, list.position.offsetPx)
        assertEquals(45, list.offset)
        desk.openChat(list.rows[37].id)
        active()
        desk.back()
        active()
        assertTrue(desk.seat.searching)
        assertEquals("问题", desk.seat.search)
        assertSame(position, list.position)
        assertEquals(33, list.position.index)
        assertEquals("m", list.rows[37].modelId)
        assertEquals(reads, count("sessions"))
        desk.sessions.archiveTab(true)
        active()
        assertNotSame(position, list.position)
        assertTrue(list.rows.isEmpty())
        assertEquals(1, count("history"))
        leave()
    }

    @Test fun deepFriendRechecksGrantAndReconcilesMetadataWithoutReplacingTheDirectory() = exercise {
        val default = pc.answer
        val revision = AtomicInteger(1)
        pc.answer = { request ->
            if (request["action"].asString != "friends") default(request)
            else {
                val offset = request["offset"].asInt
                val version = revision.get()
                val canAsk = version == 1
                val matches = if (request["query"]?.asString == "@lin") listOf(30) else (0..30).toList()
                val rows = matches.drop(offset).take(request["limit"].asInt).joinToString(",") { index ->
                    val id = if (index == 30) "friend" else "friend$index"
                    val handle = if (index == 30) "lin" else "lin$index"
                    """{"id":"$id","handle":"$handle","name":"联系人$version","unread":$version,"canAsk":$canAsk,"taskRevision":$version}"""
                }
                """{"action":"friends","friends":[$rows],"total":${matches.size}}"""
            }
        }
        hub.resume()
        active()
        desk.openPage(Page.FRIENDS)
        active()
        val list = desk.people.list
        val position = list.position
        desk.more(position, automatic = true)
        active()
        assertTrue(list.rows.last().canAsk)
        assertEquals(0, count("friendHistory"))
        revision.set(2)
        desk.openAgent(list.rows.last())
        active()
        val agent = checkNotNull(desk.agent)
        assertEquals("联系人2", agent.friend?.name)
        assertFalse(agent.authorized)
        assertEquals(1, count("friendHistory"))
        agent.edit("不应发送")
        agent.send()
        revision.set(3)
        desk.back()
        active()
        val reads = pc.inputs.filter { it["action"].asString == "friends" }
        assertEquals(listOf(null, null, "@lin", "@lin"), reads.map { it["query"]?.asString })
        assertEquals(listOf(0, 30, 0, 0), reads.map { it["offset"].asInt })
        assertEquals(listOf(30, 30, 1, 1), reads.map { it["limit"].asInt })
        assertSame(position, list.position)
        assertEquals(31, list.rows.size)
        assertEquals(1, list.rows.first().unread)
        assertEquals(3, list.rows.last().unread)
        assertEquals("联系人3", list.rows.last().name)
        assertFalse(list.rows.last().canAsk)
        assertEquals(0, count("friendSend") + count("friendRead"))
        leave()
    }

    @Test fun usageStopsOnAnEmptyContinuationAndChangingDaysInvalidatesTheOldWindow() = exercise {
        val default = pc.answer
        val counts = """"requests":1,"uncachedInputTokens":4,"outputTokens":2,"cacheReadTokens":0,"cacheWriteTokens":0"""
        pc.answer = { request ->
            if (request["action"].asString != "usage") default(request)
            else {
                val days = request["days"].asInt
                val rows = if (request["offset"].asInt == 0) """{"label":"模型",$counts}""" else ""
                """{"action":"usage","channel":"owner","days":$days,"totals":{$counts},"models":[$rows],"total":2,"partial":0}"""
            }
        }
        hub.resume()
        active()
        desk.openPage(Page.USAGE)
        active()
        val usage = desk.usage
        assertTrue(usage.more)
        assertFalse(usage.incomplete)
        val position = usage.position
        desk.more(position, automatic = true)
        active()
        assertFalse(usage.more)
        assertTrue(usage.incomplete)
        assertSame(position, usage.position)
        assertEquals(1, usage.report?.models?.size)
        desk.refresh()
        assertFalse(desk.canRefreshManually)
        usage.choose(days = 30)
        active()
        assertTrue(desk.canRefreshManually)
        assertNotSame(position, usage.position)
        assertTrue(usage.more)
        assertEquals(30, usage.report?.days)
        desk.more(position, automatic = true)
        assertNull(desk.work)
        assertEquals(3, count("usage"))
        val reads = pc.inputs.filter { it["action"].asString == "usage" }
        assertTrue(reads.all { it["channel"].asString == "owner" })
        assertEquals(listOf(0, 1, 0), reads.map { it["offset"].asInt })
        leave()
    }
}
