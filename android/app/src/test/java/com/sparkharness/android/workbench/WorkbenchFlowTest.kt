package com.sparkharness.android.workbench

import com.sparkharness.android.team.*
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.delay
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import org.junit.Assert.*
import org.junit.Test
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

class WorkbenchFlowTest {
    @OptIn(ExperimentalCoroutinesApi::class)
    @Test fun loginDiscoveryBacksOffWhileVisibleAndStopsInTheBackground() = runTest {
        val calls = mutableListOf<Long>()
        val options = LoginOptions(backgroundScope, {
            calls += testScheduler.currentTime
            if (calls.size <= 4) throw SparkException(Problem.NETWORK)
            LoginMethods(true, calls.size == 5)
        }, { testScheduler.currentTime })
        options.start()
        options.start()
        runCurrent()
        assertNotNull(options.hint)
        advanceTimeBy(15_000)
        options.stop()
        options.start()
        advanceTimeBy(15_000)
        assertEquals(listOf(0L), calls)
        advanceTimeBy(300_000)
        runCurrent()
        assertEquals(listOf(0L, 30_000L, 90_000L, 210_000L, 330_000L), calls)
        assertTrue(options.dingTalk)
        assertNull(options.hint)
        advanceTimeBy(120_000)
        runCurrent()
        assertFalse(options.dingTalk)
        assertEquals(450_000L, calls.last())
        options.stop()
        advanceTimeBy(300_000)
        assertEquals(6, calls.size)
        options.start()
        runCurrent()
        assertEquals(750_000L, calls.last())
        options.stop()
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test fun leavingLoginIgnoresLateDiscoveryEvenWhenTheReadCannotBeCancelled() = runTest {
        val options = LoginOptions(backgroundScope, {
            withContext(NonCancellable) { delay(5_000) }
            LoginMethods(true, true)
        }, { testScheduler.currentTime })
        options.start()
        runCurrent()
        options.stop()
        advanceTimeBy(120_000)
        assertFalse(options.dingTalk)
        assertNull(options.hint)
    }

    @Test fun loginNameRetainsTheCaretAndSelectionDirectionWithoutSubmitting() = exercise {
        relay.vault.clear()
        hub.resume()
        until { hub.canDingTalk }
        hub.editLoginName(LoginName("mi", 2))
        hub.resume()
        assertEquals(LoginName("mi", 2, 2), hub.loginName)
        hub.editLoginName(LoginName("mira", 4))
        hub.editLoginName(LoginName("mira", 2))
        assertEquals(LoginName("mira", 2, 2), hub.loginName)
        hub.editLoginName(LoginName("mira", 3, 1))
        hub.pause()
        hub.resume()
        assertEquals(LoginName("mira", 3, 1), hub.loginName)
        assertEquals(listOf("auth/methods"), relay.ledger.map { it.route })
    }

    @Test fun loginNameSurvivesBackgroundingButNotAbandoningOrCancellingSignIn() = exercise {
        relay.vault.clear()
        hub.resume()
        until { hub.canDingTalk }
        hub.editLoginName(LoginName("mira", 1, 3))
        hub.pause()
        hub.resume()
        assertEquals(LoginName("mira", 1, 3), hub.loginName)

        hub.pause()
        hub.clearLoginName()
        hub.resume()
        assertEquals(LoginName(), hub.loginName)
        hub.editLoginName(LoginName("alice", 5))
        leave()
        assertEquals(LoginName(), hub.loginName)
        assertEquals(listOf("auth/methods"), relay.ledger.map { it.route })
    }

    @Test fun discoveryFailureNeverMasksCredentialsOrBlocksAPasswordLogin() = exercise {
        relay.vault.clear()
        val original = relay.reply
        relay.reply = {
            when {
                it.route == "auth/methods" -> Reply("""{"message":"${relay.origin}/v1/auth/methods"}""", 503)
                it.route == "login" && it.body["handle"].asString == "wrong" -> Reply("{}", 401)
                else -> original(it)
            }
        }
        hub.resume()
        until { hub.methodsHint != null }
        assertEquals(Auth.SIGNED_OUT, hub.auth)
        assertEquals("暂时无法获取登录方式，请检查网络。", hub.methodsHint)
        assertFalse(hub.canDingTalk)
        assertNull(hub.hint)
        hub.editLoginName(LoginName("wrong", 5))
        hub.login(hub.loginName.text, "password")
        until { hub.auth == Auth.SIGNED_OUT }
        assertEquals(Problem.CREDENTIALS.hint, hub.hint)
        assertEquals(LoginName("wrong", 5), hub.loginName)
        hub.pause()
        hub.resume()
        hub.editLoginName(LoginName("alice", 5))
        hub.login(hub.loginName.text, "password")
        active()
        assertEquals(Auth.SIGNED_IN, hub.auth)
        assertEquals(LoginName(), hub.loginName)
        hub.editLoginName(LoginName("late edit", 9))
        assertEquals(LoginName(), hub.loginName)
        assertEquals(1, relay.ledger.count { it.route == "auth/methods" })
        assertEquals(2, relay.ledger.count { it.route == "login" })
    }

    @Test fun providerDisabledDuringSignInImmediatelyRemovesTheEntry() = exercise {
        relay.vault.clear()
        relay.reply = {
            if (it.route == "auth/dingtalk/start") Reply("""{"code":"dingtalk_disabled"}""", 409)
            else relay.default(it)
        }
        hub.resume()
        until { hub.canDingTalk }
        hub.dingTalk { error("Must not open an unavailable provider") }
        until { hub.auth == Auth.SIGNED_OUT }
        assertFalse(hub.canDingTalk)
        assertEquals(Problem.DINGTALK_DISABLED.hint, hub.hint)
        assertEquals(listOf("auth/methods", "auth/dingtalk/start"), relay.ledger.map { it.route })
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test fun onlyACompletedHeartbeatRestartsTheReconnectBackoff() = runTest {
        val timing = Hub.LinkTiming()
        val waits = mutableListOf<Long>()
        for (healthy in listOf(0, 0, 0, 0, 0, 1, 0)) {
            val connectedAt = testScheduler.currentTime
            var pulses = 0
            expectProblem(Problem.NETWORK) {
                timing.keepAlive {
                    if (++pulses > healthy) throw SparkException(Problem.NETWORK)
                }
            }
            val failedAt = testScheduler.currentTime
            assertEquals(20_000L * (healthy + 1), failedAt - connectedAt)
            timing.backOff()
            waits += testScheduler.currentTime - failedAt
        }
        assertEquals(listOf(4_000L, 8_000L, 16_000L, 30_000L, 30_000L, 4_000L, 8_000L), waits)
    }

    @Test fun waitingForTheFirstComputerConnectsWhenItSignsInWithoutManualRefresh() = exercise {
        online = emptyList()
        hub.resume()
        until { !hub.checking && relay.ledger.any { it.route == "mobile/computers" } }
        assertEquals(Auth.SIGNED_IN, hub.auth)
        assertTrue(hub.computers.isEmpty())
        assertNull(hub.hint)
        assertNull(hub.desk)
        assertEquals(0, relay.ledger.count { it.route == "mobile/connect" })
        online = listOf(pc.first)
        until(10_000) { hub.desk != null && desk.work == null }
        assertEquals(pc.first, hub.selected?.id)
        assertEquals(1, relay.ledger.count { it.route == "mobile/connect" })
        leave()
    }

    @Test fun autoConnectsOnlyTheFirstSoleRegistrationAndNeverCarriesDraftsToAnother() = exercise {
        open()
        assertEquals(pc.first, hub.selected?.id)
        assertFalse(desk.eventDriven)
        assertEquals("电脑", hub.selectedLabel)
        chat.edit("未发送")
        hub.pause()
        online = emptyList()
        hub.resume()
        until { !hub.checking && hub.computers.isEmpty() && hub.hint != null }
        assertEquals(Problem.OFFLINE.hint, hub.hint)
        online = listOf(pc.second)
        hub.refreshComputers()
        until { !hub.checking && hub.computers.singleOrNull()?.id == pc.second }
        assertEquals("原电脑已离线，请选择在线电脑", hub.hint)
        assertNull(hub.desk)
        assertEquals(pc.first, hub.selected?.id)
        assertNotEquals(hub.selectedLabel, hub.computerLabel(hub.computers.single()))
        assertEquals(setOf("电脑（1）", "电脑（2）"), setOf(hub.selectedLabel, hub.computerLabel(hub.computers.single())))
        assertEquals("未发送", hub.seat.drafts[target])
        assertEquals(1, relay.ledger.count { it.route == "mobile/connect" })
        hub.select(hub.computers.single())
        active()
        assertEquals(pc.second, hub.selected?.id)
        assertEquals("电脑", hub.selectedLabel)
        assertFalse(hub.seat.hasDrafts)
        assertNull(hub.seat.session)
        assertEquals(0, count("send"))
        leave()
        assertNull(relay.vault.value)
        assertNull(hub.account)
    }

    @Test fun blankReplySurvivesPickingButNotLeavingAndDoesNotSuppressAttachmentNotice() = exercise {
        open()
        val spaces = " \n\t"
        chat.edit(spaces)
        assertFalse(hub.seat.hasDrafts)
        desk.pickFile()
        active()
        desk.files.open(desk.files.list.rows.single())
        active()
        desk.attachFile()
        active()
        assertEquals(spaces, chat.draft)
        assertNotNull(chat.attachment)
        assertFalse(chat.canSend)
        chat.send()
        desk.back()
        active()
        assertNotNull(hub.seat.notice)
        assertTrue(hub.seat.drafts.isEmpty())
        desk.openChat("s")
        active()
        assertEquals("", chat.draft)
        assertNull(chat.attachment)
        assertEquals(0, count("send"))
        leave()
    }

    @Test fun returningToAFriendDropsBlankInputButKeepsBothTargetsAndRejectsLateEdits() = exercise {
        hub.resume()
        active()
        desk.openPage(Page.FRIENDS)
        active()
        val friend = desk.people.list.rows.single()
        desk.openAgent(friend)
        active()
        val blank = checkNotNull(desk.agent)
        blank.edit(" \n ")
        assertEquals(" \n ", blank.draft)
        assertFalse(blank.canSend)
        blank.send()
        assertFalse(hub.seat.hasDrafts)
        desk.back()
        active()
        desk.openAgent(friend)
        active()
        val original = checkNotNull(desk.agent)
        assertEquals("", original.draft)
        original.edit("  给好友\n")
        assertTrue(original.canSend)
        desk.openNotice(target)
        active()
        original.edit("过期输入")
        original.send()
        assertEquals("", chat.draft)
        chat.edit("  给自己\n")
        desk.back()
        active()
        desk.openPage(Page.FRIENDS)
        active()
        desk.openAgent(friend)
        active()
        val resumed = checkNotNull(desk.agent)
        assertEquals("  给好友\n", resumed.draft)
        resumed.edit("  ")
        desk.back()
        active()
        assertTrue(hub.seat.friendDrafts.isEmpty())
        assertTrue(hub.seat.hasDrafts)
        desk.openNotice(target)
        active()
        assertEquals("  给自己\n", chat.draft)
        chat.edit("\n")
        desk.back()
        active()
        assertFalse(hub.seat.hasDrafts)
        assertEquals(0, count("friendSend") + count("send"))
        leave()
    }

    @Test fun sameNameWorkspacesKeepDraftsAndPendingFilesBoundToTheSelectedTarget() = exercise {
        val other = "Abcd1234Other"
        workspaces(other, "w", default = "w")
        open()
        assertEquals("w", desk.workspace?.id)
        assertEquals(2, desk.workspaces.matching(" stuD ").size)
        assertTrue(desk.workspaces.matching(" abcd1234 ").isEmpty())
        val choice = desk.workspaces.matching("Studio").single { it.id != desk.workspace?.id }
        assertEquals(other, choice.id)
        assertEquals("Studio（1）", choice.label)
        assertEquals("Studio（2）", desk.workspace?.label)
        assertTrue(desk.workspaces.matching("missing").isEmpty())
        chat.edit("工作区一")
        desk.back()
        active()
        desk.openPage(Page.FILES)
        active()
        desk.files.open(desk.files.list.rows.single())
        active()
        desk.attachFile()
        active()
        assertEquals("w", desk.toAttach?.workspaceId)
        desk.changeWorkspace(choice.id)
        active()
        assertEquals(Page.SESSIONS, desk.page)
        assertEquals(other, pc.inputs.last()["workspaceId"].asString)
        assertNull(desk.toAttach)
        assertNull(desk.files.preview)
        desk.openChat("s")
        active()
        assertEquals(Target(other, "s"), chat.target)
        assertNull(chat.attachment)
        assertEquals("", chat.draft)
        chat.edit("工作区二")
        chat.send()
        active()
        val sent = pc.inputs.single { it["action"].asString == "send" }
        assertEquals(other, sent["workspaceId"].asString)
        assertFalse(sent.has("attachmentId"))
        assertEquals("工作区二", sent["text"].asString)
        desk.back()
        active()
        desk.changeWorkspace("w")
        active()
        desk.openChat("s")
        active()
        assertEquals("工作区一", chat.draft)
        assertEquals(1, count("send"))
        leave()
    }

    @Test fun removedWorkspaceNeedsExplicitChoiceEvenAfterRefreshResumeAndReappearance() = exercise {
        open()
        chat.edit("原草稿")
        val stale = chat
        assertTrue(stale.canSend)
        val initial = pc.inputs.size
        workspaces("other", default = "other")
        desk.refresh(catalog = true)
        active()
        assertEquals(Page.SESSIONS, desk.page)
        assertNull(desk.workspace)
        assertNull(desk.chat)
        assertNull(hub.seat.session)
        assertFalse(stale.canSend)
        desk.refresh(catalog = true)
        active()
        assertNull(desk.workspace)
        hub.pause()
        hub.resume()
        active()
        assertNull(desk.workspace)
        workspaces("w", "other", default = "w")
        desk.refresh(catalog = true)
        active()
        assertNull(desk.workspace)
        desk.openChat("s")
        desk.openDraft()
        active()
        assertTrue(pc.inputs.drop(initial).all { it["action"].asString in setOf("overview", "watch") })
        desk.changeWorkspace("other")
        active()
        assertNull(hub.seat.notice)
        desk.openDraft()
        active()
        first.selectModel("m")
        first.edit("新问题")
        assertEquals(0, count("create"))
        assertEquals(0, count("send"))
        first.send()
        active()
        assertEquals(Target("other", "s"), chat.target)
        assertEquals("", chat.draft)
        assertEquals("原草稿", hub.seat.drafts[target])
        assertEquals(1, count("create"))
        assertEquals(1, count("send"))
        leave()
    }

    @Test fun emptyFirstCatalogMayAutoSelectButMissingWorkspaceOnPollCancelsThePicker() = exercise {
        workspaces()
        hub.resume()
        active()
        assertNull(desk.workspace)
        assertEquals(0, count("sessions"))
        workspaces("other", "w", default = "w")
        desk.refresh(catalog = true)
        active()
        assertEquals("w", desk.workspace?.id)
        desk.openChat("s")
        active()
        assertTrue(chat.beginImport(ImportKind.TEXT))
        removed = true
        workspaces()
        desk.refresh(Work.POLL)
        active()
        assertEquals(3, count("overview"))
        assertNull(desk.workspace)
        assertNull(desk.chat)
        assertNull(hub.seat.picking)
        hub.document { error("Result belongs to the removed workspace") }
        workspaces("other")
        desk.refresh(catalog = true)
        active()
        assertNull(desk.workspace)
        assertEquals(1, count("sessions"))
        assertEquals(0, count("send"))
        leave()
    }

    @Test fun multipleSameNameComputersRequireChoiceAndRevocationClearsPrivateContent() = exercise {
        online = listOf(pc.first, pc.second)
        hub.resume()
        until { !hub.checking && hub.computers.size == 2 }
        assertNull(hub.desk)
        val labels = hub.computers.map(hub::computerLabel)
        assertEquals(2, labels.distinct().size)
        assertEquals(setOf("电脑（1）", "电脑（2）"), labels.toSet())
        assertEquals(0, relay.ledger.count { it.route == "mobile/connect" })
        hub.select(hub.computers.last())
        active()
        assertEquals(pc.second, hub.selected?.id)
        assertEquals(labels.last(), hub.selectedLabel)
        desk.openChat("s")
        active()
        chat.edit("未发送")
        revoke = true
        hub.refreshComputers()
        until { hub.auth == Auth.SIGNED_OUT && hub.canDingTalk }
        assertNull(hub.selected)
        assertNull(hub.account)
        assertNull(hub.desk)
        assertNull(relay.vault.value)
        assertFalse(hub.seat.hasDrafts)
    }

    @Test fun returningFromTheSystemPickerRevalidatesAndOnlyInsertsIntoTheOriginalTarget() = exercise {
        open()
        chat.edit("草稿")
        assertTrue(chat.beginImport(ImportKind.TEXT))
        val oldChat = chat
        val ticket = hub.seat.picking!!
        hub.pause()
        hub.document { LocalInput.Text("所选文字") }
        hub.resume()
        active()
        oldChat.insert(ticket)
        assertNotSame(oldChat, chat)
        assertEquals("草稿", chat.draft)
        chat.insert(ticket)
        chat.insert(ticket)
        assertEquals("草稿\n所选文字", chat.draft)
        assertNull(hub.seat.picking)
        assertTrue(chat.beginImport(ImportKind.IMAGE))
        desk.back()
        hub.document { error("A late result must not be read") }
        active()
        assertNull(hub.seat.picking)
        assertEquals(0, count("send"))
        leave()
    }

    @Test fun duplicateSendAndPromptResponsesAreSingleFlightAndCannotBeReplayed() = exercise {
        open()
        chat.edit("问题")
        assertTrue(chat.canSend)
        chat.send()
        chat.send()
        active()
        assertEquals(1, count("send"))
        assertEquals("", chat.draft)
        pending = true
        desk.refresh()
        active()
        val prompt = chat.prompt!!
        chat.answers!!.select(0, 0)
        desk.refresh()
        active()
        assertTrue(chat.answers!!.complete)
        val answer = chat.answers!!.answer()
        chat.respond(prompt, answer)
        chat.respond(prompt, answer)
        active()
        assertNull(chat.prompt)
        chat.respond(prompt, answer)
        assertEquals(1, count("respond"))
        leave()
    }

    private fun WorkbenchFlow.draftableQuestion(): AtomicReference<String> {
        val normal = pc.answer
        val key = AtomicReference(opaque())
        val session = """{"id":"s","title":"问题","updatedAt":1,"running":true}"""
        val card = """{"kind":"question","cancellable":true,"continued":false,"questions":[
            {"question":"地点","options":[{"label":"书店"}],"multi":true},
            {"question":"时间","options":[],"multi":false}]}"""
        pending = true
        pc.answer = { input ->
            val action = input["action"].asString
            when {
                action == "pending" && pending && input.has("draftKeys") -> {
                    val id = "submit-" + relay.ledger.count { it.route == "mobile/connect" }
                    """{"action":"pending","session":$session,"prompt":{"id":"$id","draftKey":"${key.get()}","card":$card}}"""
                }
                action == "respond" -> {
                    pending = false
                    """{"action":"respond","session":$session,"promptId":${input["promptId"]}}"""
                }
                else -> {
                    if (action == "stop") pending = false
                    normal(input)
                }
            }
        }
        return key
    }

    @Test fun questionDraftResumesOnlyOnTheFreshPromptAndNeverSendsItself() = exercise {
        draftableQuestion()
        open()
        val old = chat.prompt!!
        val form = chat.answers!!
        form.select(0, 0)
        form.custom(0, "  另选地点\n")
        assertFalse(form.complete)
        assertTrue(hub.seat.hasDrafts)
        hub.pause()
        assertTrue(hub.seat.hasDrafts)
        form.custom(0, "过期输入")
        hub.resume()
        active()
        val fresh = chat.prompt!!
        assertNotEquals(old.id, fresh.id)
        val resumed = chat.answers!!
        assertEquals(listOf(Choice(listOf(0), "  另选地点\n"), Choice(emptyList())), resumed.choices)
        assertFalse(resumed.complete)
        assertTrue(pc.inputs.none { it.toString().contains("另选地点") })
        resumed.custom(1, "周末")
        chat.respond(old, resumed.answer())
        assertEquals(0, count("respond"))
        chat.respond(fresh, resumed.answer())
        active()
        val write = pc.inputs.single { it["action"].asString == "respond" }
        assertEquals(setOf("action", "workspaceId", "sessionId", "promptId", "answer"), write.keySet())
        assertEquals(fresh.id, write["promptId"].asString)
        val answers = write.getAsJsonObject("answer").getAsJsonArray("answers")
        assertEquals("另选地点", answers[0].asJsonObject["custom"].asString)
        assertEquals(0, answers[0].asJsonObject["selected"].asJsonArray.single().asInt)
        assertEquals("周末", answers[1].asJsonObject["custom"].asString)
        assertFalse(hub.seat.hasDrafts)
        assertNull(chat.prompt)
        leave()
    }

    @Test fun questionDraftIsDiscardedForIdenticalReasksWithdrawalsAndLostTargets() = exercise {
        val key = draftableQuestion()
        open()
        chat.answers!!.select(0, 0)
        hub.pause()
        key.set(opaque())
        hub.resume()
        active()
        assertTrue(chat.answers!!.choices.first().selected.isEmpty())
        assertFalse(hub.seat.hasDrafts)
        suspend fun interrupt(invalidate: () -> Unit) {
            chat.answers!!.custom(1, "旧回答")
            hub.pause()
            invalidate()
            hub.resume()
            active()
            assertNull(chat.prompt)
            assertFalse(hub.seat.hasDrafts)
            removed = false
            pending = true
            desk.refresh()
            active()
            assertNull(chat.answers!!.choices.last().custom)
        }
        interrupt { pending = false }
        interrupt { removed = true }
        chat.answers!!.select(0, 0)
        assertTrue(hub.seat.hasDrafts)
        chat.respond(chat.prompt!!, Answer.Cancel)
        active()
        assertFalse(hub.seat.hasDrafts)
        hub.pause()
        key.set(opaque())
        pending = true
        hub.resume()
        active()
        chat.answers!!.select(0, 0)
        assertTrue(hub.seat.hasDrafts)
        chat.stop()
        active()
        assertFalse(hub.seat.hasDrafts)
        assertEquals(1, count("respond"))
        assertEquals(1, count("stop"))
        leave()
    }

    @Test fun questionDraftSurvivesARejectedAnswerButNotAnUncertainSubmission() = exercise {
        draftableQuestion()
        open()
        val normal = pc.answer
        pc.answer = { input ->
            if (input["action"].asString == "respond") {
                val code = if (count("respond") == 1) "busy" else "failed"
                """{"action":"error","code":"$code"}"""
            } else normal(input)
        }
        chat.answers!!.select(0, 0)
        chat.answers!!.custom(1, "周六")
        chat.respond(chat.prompt!!, chat.answers!!.answer())
        active()
        assertTrue(hub.seat.hasDrafts)
        hub.pause()
        hub.resume()
        active()
        assertTrue(chat.answers!!.complete)
        assertEquals(1, count("respond"))
        chat.respond(chat.prompt!!, chat.answers!!.answer())
        active()
        assertTrue(hub.seat.uncertain)
        assertFalse(hub.seat.hasDrafts)
        hub.pause()
        hub.resume()
        active()
        assertFalse(chat.answers!!.complete)
        assertEquals(2, count("respond"))
        assertTrue(pc.inputs.none { it.has("sendReceipt") })
        leave()
    }

    @Test fun questionDraftNeverMovesToAnotherRegistrationOrOutlivesSignOut() = exercise {
        draftableQuestion()
        open()
        chat.answers!!.custom(1, "只在这台电脑")
        hub.pause()
        online = listOf(pc.second)
        hub.resume()
        until { !hub.checking && hub.computers.singleOrNull()?.id == pc.second }
        assertTrue(hub.seat.hasDrafts)
        hub.select(hub.computers.single())
        active()
        desk.openChat("s")
        active()
        assertNull(chat.answers!!.choices.last().custom)
        chat.answers!!.select(0, 0)
        assertTrue(hub.seat.hasDrafts)
        leave()
        assertFalse(hub.seat.hasDrafts)
        assertEquals(0, count("respond"))
    }

    @Test fun missingTargetsRevokeVisiblePromptsAndFriendActionsImmediately() = exercise {
        pending = true
        open()
        val stale = chat.prompt!!
        removed = true
        desk.refresh()
        active()
        assertNull(chat.prompt)
        assertNull(chat.session)
        chat.respond(stale, Answer.Cancel)
        assertEquals(0, count("respond"))
        removed = false
        desk.openPage(Page.FRIENDS)
        active()
        desk.openAgent(desk.people.list.rows.single())
        active()
        val agent = desk.agent!!
        assertTrue(agent.authorized)
        removed = true
        desk.refresh()
        active()
        assertFalse(agent.authorized)
        assertTrue(agent.log.rows.isEmpty())
        agent.edit("未发")
        agent.send()
        assertEquals(0, count("friendSend"))
        leave()
    }

    @Test fun interruptedWriteIsFlaggedForReconciliationAndNotRetriedOnResume() = exercise {
        open()
        val release = CountDownLatch(1)
        onSend = { release.await(4, TimeUnit.SECONDS) }
        chat.edit("仅一次")
        chat.send()
        until { count("send") == 1 }
        hub.pause()
        release.countDown()
        hub.resume()
        active()
        assertTrue(hub.seat.uncertain)
        assertFalse(chat.canSend)
        assertEquals("仅一次", chat.draft)
        assertEquals(1, count("send"))
        leave()
    }

    private suspend fun WorkbenchFlow.openOnlyFriend(): Agent {
        desk.openPage(Page.FRIENDS)
        active()
        desk.openAgent(desk.people.list.rows.single())
        active()
        return checkNotNull(desk.agent)
    }

    @Test fun loadingTheCurrentChatCanRecoverPendingButNotTheCatalog() = exercise {
        open()
        val normal = pc.answer
        pc.answer = { input ->
            if (input["action"].asString == "overview") """{"action":"error","code":"busy"}"""
            else normal(input)
        }
        desk.refresh(catalog = true)
        active()
        desk.refresh(Work.POLL)
        active()
        assertEquals(Problem.BUSY.hint, desk.error)
        assertEquals(2, count("overview"))
        desk.error = null
        pc.answer = { input ->
            if (input["action"].asString == "pending") """{"action":"error","code":"busy"}""" else normal(input)
        }
        desk.refresh(Work.POLL)
        active()
        assertFalse(chat.promptLive)
        assertEquals(Problem.BUSY.hint, desk.error)
        pc.answer = normal
        desk.refresh(Work.POLL)
        active()
        assertTrue(chat.promptLive)
        assertNull(desk.error)
        leave()
    }

    @Test fun aCancelledPollCannotPublishItsFailureOnTheNextPage() = exercise {
        open()
        val normal = pc.answer
        val release = CountDownLatch(1)
        pc.answer = { input ->
            if (input["action"].asString == "history") {
                release.await(4, TimeUnit.SECONDS)
                """{"action":"error","code":"busy"}"""
            } else normal(input)
        }
        desk.refresh(Work.POLL)
        until { count("history") == 2 }
        desk.openPage(Page.FRIENDS)
        release.countDown()
        active()
        assertTrue(desk.people.list.loaded)
        assertNull(desk.error)
        leave()
    }

    @Test fun aBusyReceiptWaitsForAnotherVisitAndSuccessfulProgressSurvivesIt() = exercise {
        val normal = pc.answer
        val ask = """{"id":9,"kind":"ask","mine":true,"createdAt":1,"text":"问题"}"""
        val reply = """{"id":10,"kind":"reply","mine":false,"createdAt":2,"text":"回答","replyTo":9}"""
        pc.answer = { input ->
            when (input["action"].asString) {
                "friendHistory" -> """{"action":"friendHistory","friendId":"friend","messages":[$ask,$reply],"hasMore":false}"""
                "friendRead" -> if (count("friendRead") == 1) """{"action":"error","code":"busy"}""" else normal(input)
                else -> normal(input)
            }
        }
        hub.resume()
        active()
        val first = openOnlyFriend()
        first.viewed(10)
        active()
        assertEquals(Problem.BUSY.hint, desk.error)
        assertNull(hub.seat.readThrough[first.id])
        first.viewed(10) // the transcript reports the visible row when work returns to idle
        active()
        desk.refresh(Work.POLL)
        active()
        assertEquals(Problem.BUSY.hint, desk.error)
        first.viewed(10)
        active()
        assertEquals(1, count("friendRead"))

        val revisit = openOnlyFriend()
        first.viewed(10)
        active()
        assertEquals(1, count("friendRead"))
        revisit.viewed(10)
        active()
        assertEquals(2, count("friendRead"))
        assertEquals(10L, hub.seat.readThrough[first.id])
        val confirmed = openOnlyFriend()
        confirmed.viewed(9)
        active()
        confirmed.viewed(10)
        active()
        assertEquals(2, count("friendRead"))
        assertEquals(0, count("friendSend") + count("friendAccessRequest"))
        leave()
    }

    @Test fun leavingDuringAReceiptDoesNotConfirmItOrResendUntilSeenAgain() = exercise {
        val normal = pc.answer
        val release = CountDownLatch(1)
        pc.answer = { input ->
            if (input["action"].asString == "friendRead") release.await(4, TimeUnit.SECONDS)
            normal(input)
        }
        hub.resume()
        active()
        val original = openOnlyFriend()
        original.viewed(10)
        until { count("friendRead") == 1 }
        desk.back()
        release.countDown()
        active()
        assertEquals(Page.FRIENDS, desk.page)
        assertNull(hub.seat.readThrough[original.id])
        assertFalse(hub.seat.uncertain)
        val revisit = openOnlyFriend()
        assertEquals(1, count("friendRead"))
        revisit.viewed(10)
        active()
        assertEquals(2, count("friendRead"))
        assertEquals(10L, hub.seat.readThrough[original.id])
        leave()
    }

    @Test fun onlyTheDisplayedMessageCanBecomeReadAndOneIntentHasOneFriendSend() = exercise {
        hub.resume()
        active()
        val agent = openOnlyFriend()
        assertEquals(0, count("friendRead"))
        agent.viewed(400)
        active()
        assertEquals(0, count("friendRead"))
        agent.viewed(10)
        active()
        agent.viewed(10)
        active()
        assertEquals(1, count("friendRead"))
        agent.edit("请回答")
        agent.send()
        agent.send()
        active()
        assertEquals(1, count("friendSend"))
        assertEquals("", agent.draft)
        leave()
    }
}
