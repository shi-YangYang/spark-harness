package com.sparkharness.android.workbench

import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.sparkharness.android.team.Change
import com.sparkharness.android.team.Friend
import com.sparkharness.android.team.Overview
import com.sparkharness.android.team.Preview
import com.sparkharness.android.team.Problem
import com.sparkharness.android.team.Session
import com.sparkharness.android.team.SparkException
import com.sparkharness.android.team.Target
import com.sparkharness.android.team.Updates
import com.sparkharness.android.team.Workbench
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

internal val Page.watchesFriends get() = this == Page.FRIENDS || this == Page.AGENT
private enum class FriendRefresh(val wait: Long) { CHANGED(220L), RETRY(2_500L) }

private val workspacePages = setOf(Page.SESSIONS, Page.DRAFT, Page.CHAT, Page.FILES, Page.PREVIEW)
private const val REATTACH = "连接已更新，请重新添加附件。"

// Older desktops appended the route's own six-character prefix to duplicate
// and fallback labels. Keep ordinary model names and the actual routes intact.
private fun Overview.withModelLabels(): Overview {
    val names = models.associate { model ->
        val name = if (model.id.length < 6) model.name else model.name.removeSuffix(" · ${model.id.take(6)}")
        model.id to name
    }
    if (models.all { it.name == names[it.id] }) return this
    val labels = namesakeLabels(names)
    return copy(models = models.map { it.copy(name = labels[it.id] ?: names.getValue(it.id)) })
}

internal class Desktop(
    val api: Workbench,
    val seat: Seat,
    initial: Overview,
    private val scope: CoroutineScope,
    private val stream: EventStream?,
    private val follow: (Target?) -> Unit,
    private val lost: (SparkException) -> Unit,
) {
    private var catalog by mutableStateOf(initial)
    val overview by derivedStateOf { catalog.withModelLabels() }
    val workspaces by derivedStateOf { workspaceChoices(overview.workspaces) }
    val workspace get() = workspaces.find { it.id == seat.workspace }
    val page get() = seat.page
    val sessions = Sessions(this)
    val files = Browser(this)
    val people = People(this)
    val usage = UsageReport(this)
    var editor by mutableStateOf<MessageEditor?>(null)
        private set
    val chat get() = editor as? Chat
    val firstMessage get() = editor as? FirstMessage
    var agent by mutableStateOf<Agent?>(null)
        private set
    var toAttach by mutableStateOf<Preview?>(null)
        private set
    var retryPage by mutableStateOf<ListPosition?>(null)
        private set
    private data class Feedback(val message: String, val readFor: Page? = null, val sendRequest: String? = null)
    private var feedback by mutableStateOf<Feedback?>(null)
    var error: String?
        get() = feedback?.message
        set(value) { feedback = value?.let { Feedback(it) } }

    private var closed = false
    private var submitting = false
    private var poll: Job? = null
    val eventDriven get() = stream != null
    private var dirty: Change? = null
    private var friendRefresh: FriendRefresh? = null
    private val requests = Requests(scope) { failed(it) }
    val work get() = requests.work
    val locked get() = closed || requests.locked
    val canWrite get() = !locked && !seat.uncertain
    val loading get() = work == Work.OPEN || work == Work.SEARCH
    val canRefreshManually get() = !loading && !locked

    fun start(destination: Target? = null) {
        applyOverview(catalog)
        val fileQuery = seat.pendingFileQuery
        seat.pendingFileQuery = null
        if (destination != null && seat.picking == null) {
            if (!visit(destination)) {
                seat.friendTarget = null
                seat.recipient = null
                seat.page = Page.SESSIONS
            }
        } else {
            val address = seat.recipient
            if (address != null) enterEditor(address)
            else if (page == Page.PREVIEW) seat.page = Page.FILES
            else if (page == Page.FILES && fileQuery != null) files.resumeSearch(fileQuery)
            if (page == Page.AGENT) {
                seat.friendTarget?.let { agent = Agent(this, it) } ?: run { seat.page = Page.FRIENDS }
            }
        }
        request(Work.OPEN) { sync(Work.OPEN, catalogFresh = true) }
    }

    private fun visit(target: Target): Boolean {
        if (workspaces.none { it.id == target.workspaceId }) {
            seat.notice = "此提醒对应的工作区已不可用。"
            return false
        }
        if (workspace?.id != target.workspaceId) clearWorkspace(target.workspaceId)
        seat.picking = null
        seat.friendTarget = null
        agent = null
        enterEditor(seat.existing(target))
        return true
    }

    fun openNotice(target: Target) {
        fun interrupted(): Boolean {
            if (!locked && seat.picking == null && toAttach == null && editor?.attachment == null) return false
            seat.notice = "请先完成当前操作，再打开其他会话。"
            return true
        }
        if (interrupted()) return
        request(Work.OPEN) {
            applyOverview(api.overview())
            if (!interrupted() && visit(target)) sync(Work.OPEN, catalogFresh = true)
        }
    }

    // A change received during a read/write is drained afterwards, not lost
    // or allowed to interrupt a write. Unrelated sessions never open a log.
    fun changed(batch: Updates) {
        if (closed || !eventDriven) return
        if (page.watchesFriends) {
            if (stream?.friendEvents != true || !batch.friendsChanged && !batch.reset) return
            if (friendRefresh == FriendRefresh.CHANGED) return
            friendRefresh = FriendRefresh.CHANGED
            if (work == null) schedulePoll()
            return
        }
        val change = when (page) {
            Page.CHAT -> batch.events.firstOrNull { it.target == chat?.target }
            Page.SESSIONS -> batch.events.firstOrNull { it.kind != Change.OUTPUT && it.target.workspaceId == workspace?.id }
            else -> return
        }
        if (batch.reset) dirty = Change.CHANGED
        else if (change == null) return
        else if (dirty == null || change.kind != Change.OUTPUT) dirty = change.kind
        if (work == null && poll?.isActive != true) schedulePoll()
    }

    // The first directory read may already have finished before a legacy
    // desktop rejects the watch option. Restart only this page's timer.
    fun legacyFriends() {
        if (page.watchesFriends && work == null) schedulePoll()
    }

    private fun schedulePoll() {
        poll?.cancel()
        if (closed) return
        val wait = when (page) {
            Page.CHAT -> when {
                chat?.log?.catchingUp == true -> 300L
                eventDriven -> if (dirty != null) 140L else return
                chat?.session?.running == true || chat?.prompt != null -> 1_300L
                else -> 3_200L
            }
            Page.AGENT, Page.FRIENDS -> when {
                page == Page.FRIENDS && people.list.paged -> return
                stream?.friendEvents == true -> friendRefresh?.wait ?: return
                page == Page.FRIENDS -> 6_000L
                agent?.friend != null -> 2_500L
                else -> return
            }
            Page.SESSIONS -> when {
                workspace == null || seat.search.isNotBlank() || sessions.list.paged -> return
                eventDriven -> if (dirty != null) 220L else return
                else -> 6_000L
            }
            else -> return
        }
        poll = scope.launch {
            delay(wait)
            refresh(Work.POLL)
        }
    }

    fun close() {
        if (closed) return
        closed = true
        poll?.cancel()
        if (submitting) seat.uncertain = true
        if (editor?.attachment != null || toAttach != null) seat.notice = REATTACH
        editor = null
        agent = null
        toAttach = null
        seat.pendingFileQuery = if (page == Page.FILES && seat.recipient == null && workspace != null) files.rootQuery else null
        files.reset()
    }

    internal fun confirmSend(source: Chat, receipt: String): Boolean {
        if (chat !== source || seat.unresolvedSend != receipt) return false
        if (feedback?.sendRequest == receipt) feedback = null
        if (seat.notice == REATTACH) seat.notice = null
        seat.uncertain = false
        return true
    }

    private fun failed(failure: SparkException, readFor: Page? = null) {
        if (closed) return
        val unknownWrite = failure.mayHaveCommitted && work == Work.WRITE
        if (work == Work.MORE) retryPage = nextPage()
        val message = when (failure.problem) {
            Problem.NOT_FOUND -> when (page) {
                Page.CHAT -> "会话、附件或待办已变更。请刷新会话，再选择需要的内容。"
                Page.FILES, Page.PREVIEW -> {
                    files.missingEntry()
                    "文件已变更，请返回目录重新选择。"
                }
                else -> failure.problem.hint
            }
            Problem.DENIED -> when (page) {
                Page.CHAT -> "权限已变更，或该操作需要在电脑上完成。"
                Page.AGENT -> "对方的 Agent 授权已变化，请刷新后核对。"
                Page.FILES, Page.PREVIEW -> "内容受保护，无法在手机上预览。"
                else -> failure.problem.hint
            }
            Problem.UNAVAILABLE -> if (page == Page.DRAFT) "模型或预设不可用，请刷新后重新选择。" else failure.problem.hint
            Problem.UNSUPPORTED -> if (page == Page.PREVIEW) "仅支持 256 KB 以内的普通 UTF-8 文本。" else failure.problem.hint
            Problem.TOO_LARGE -> if (page == Page.USAGE) "模型明细过多，请缩短时间范围或更新电脑版。" else failure.problem.hint
            else -> failure.problem.hint
        }
        if (readFor == null || feedback == null || feedback?.readFor == readFor) {
            feedback = Feedback(message, readFor, if (unknownWrite) seat.unresolvedSend else null)
        }
        when (failure.problem) {
            Problem.SIGNED_OUT, Problem.ACCOUNT_DISABLED, Problem.NETWORK, Problem.OFFLINE,
            Problem.DISCONNECTED, Problem.TIMEOUT, Problem.MOBILE_DISABLED, Problem.UPGRADE,
            Problem.KEYSTORE -> lost(failure)
            else -> Unit
        }
    }

    internal suspend fun refreshChatModels() {
        try {
            applyOverview(api.overview())
        } catch (failure: SparkException) {
            // This failure belongs to the catalog, not the chat. In particular,
            // NOT_FOUND must not trigger another overview to check the workspace.
            currentCoroutineContext().ensureActive()
            failed(failure)
        }
    }

    private fun applyOverview(value: Overview) {
        catalog = value
        if (workspace != null) return
        if (seat.workspace != null) {
            clearWorkspace(null)
            seat.notice = "原工作区已不可用，请重新选择。"
            if (page in workspacePages) seat.page = Page.SESSIONS
        } else if (seat.allowDefaultWorkspace) {
            val initial = workspaces.find { it.id == value.defaultWorkspaceId } ?: workspaces.firstOrNull() ?: return
            clearWorkspace(initial.id)
        }
    }

    private fun clearWorkspace(id: String?) {
        seat.changeWorkspace(id)
        sessions.list.clear()
        files.reset()
        editor = null
        toAttach = null
    }

    fun changeWorkspace(id: String) {
        if (locked || id == seat.workspace || overview.workspaces.none { it.id == id }) return
        clearWorkspace(id)
        seat.notice = null
        seat.page = if (page == Page.FILES) Page.FILES else Page.SESSIONS
        refresh()
    }

    fun request(mode: Work, block: suspend () -> Unit): Boolean {
        if (closed) return false
        if (mode != Work.POLL && mode != Work.READ_RECEIPT) {
            retryPage = null
            error = null
        }
        return requests.start(mode) {
            try {
                block()
            } catch (failure: SparkException) {
                // A rejected write can invalidate the displayed grant. Only
                // re-read it; never repeat the action or clear its feedback.
                if (mode == Work.WRITE && page == Page.AGENT && friendRefresh == null) {
                    friendRefresh = FriendRefresh.RETRY
                }
                // A missing session or file need not mean its workspace vanished.
                // Check the catalog, never retry the user's operation.
                if (failure.problem != Problem.NOT_FOUND || page !in workspacePages || workspace == null) throw failure
                applyOverview(api.overview())
                if (workspace != null) throw failure
            } finally {
                schedulePoll()
            }
        }
    }

    /** Only explicit UI events enter here. The follow-up is always a read, even on resume. */
    fun write(action: suspend Workbench.() -> Unit) {
        if (!canWrite) return
        request(Work.WRITE) {
            val opening = page == Page.DRAFT
            submitting = true
            val rejected = try {
                api.action()
                null
            } catch (failure: SparkException) {
                // A dropped stream can cancel Requests' failure callback before close().
                // Keep the unresolved write on the seat before releasing the write lock.
                if (!closed && failure.mayHaveCommitted) seat.uncertain = true
                // Once creation was acknowledged, even a failed send must open the real
                // conversation. Reconcile it by reading; never repeat either mutation.
                if (!opening || page != Page.CHAT) throw failure
                currentCoroutineContext().ensureActive()
                failure
            } catch (cancelled: CancellationException) {
                seat.uncertain = true
                throw cancelled
            } finally {
                submitting = false
            }
            if (rejected != null) failed(rejected)
            if (!closed) sync(Work.OPEN)
        }
    }

    fun refresh(mode: Work = Work.OPEN, catalog: Boolean = false) {
        if (mode == Work.POLL && retryPage != null) return
        request(mode) {
            if (mode == Work.SEARCH) delay(350)
            if (catalog) applyOverview(api.overview())
            sync(mode, catalogFresh = catalog)
        }
    }

    // Supersede an outstanding read and leave the conversation subscription,
    // without replacing a retained browsing window with its first page.
    internal fun restoreList() {
        request(Work.OPEN) {
            follow(null)
            dirty = null
        }
    }

    private fun nextPage() = when (page) {
        Page.SESSIONS -> sessions.list.position.takeIf { sessions.list.hasMore }
        Page.FILES -> files.list.position.takeIf { files.list.hasMore }
        Page.FRIENDS -> people.list.position.takeIf { people.list.hasMore }
        Page.USAGE -> usage.position.takeIf { usage.more }
        else -> null
    }

    fun more(source: ListPosition, automatic: Boolean) {
        if (automatic && (error != null || retryPage === source)) return
        if (work != null && work != Work.POLL) return
        if (source === nextPage()) refresh(Work.MORE)
    }

    // Only these page reads can be completed by a later poll. In particular,
    // a catalog check and a write may share the request but not its outcome.
    private suspend fun readPage(mode: Work, chatChange: Change? = null, load: suspend () -> Unit) {
        if (mode == Work.MORE) return load()
        val target = page
        val source = if (chatChange != null) chat else null
        // Only a full page read consumes an invalidation. Keep a new event
        // received during that read, and restore it if pagination interrupts.
        if (target.watchesFriends) friendRefresh = null
        try {
            load()
        } catch (cancelled: CancellationException) {
            if (target.watchesFriends && target == page) friendRefresh = FriendRefresh.CHANGED
            if (source != null && source === chat && (dirty == null || dirty == Change.OUTPUT)) dirty = chatChange
            throw cancelled
        } catch (failure: SparkException) {
            // Keep access changes and workspace reconciliation on the normal failure path.
            if (failure.problem == Problem.NOT_FOUND || failure.problem == Problem.DENIED) throw failure
            currentCoroutineContext().ensureActive()
            if (target.watchesFriends && friendRefresh == null) friendRefresh = FriendRefresh.RETRY
            failed(failure, target)
            return
        }
        currentCoroutineContext().ensureActive()
        if (feedback?.readFor == target) feedback = null
    }

    private suspend fun sync(mode: Work, catalogFresh: Boolean = false) {
        follow(chat?.target.takeIf { page == Page.CHAT })
        val chatChange = dirty.takeIf { mode == Work.POLL }
        if (mode != Work.MORE) dirty = null
        when (page) {
            Page.SESSIONS -> readPage(mode) { sessions.load(mode == Work.MORE) }
            Page.DRAFT -> firstMessage?.useDefaultIfUnset()
            Page.CHAT -> chat?.let {
                readPage(mode, chatChange) { it.load(mode == Work.MORE, chatChange == Change.OUTPUT, catalogFresh) }
            }
            Page.FILES -> files.load(mode == Work.MORE)
            Page.PREVIEW -> files.preview()
            Page.FRIENDS -> readPage(mode) { people.load(mode == Work.MORE) }
            Page.AGENT -> agent?.let { readPage(mode) { it.load(mode) } }
            Page.USAGE -> usage.load(mode == Work.MORE)
            Page.PROFILE -> Unit
        }
    }

    fun openPage(next: Page) {
        if (locked || next == page) return
        // A filtered or paged snapshot can hide a session created without an acknowledgement.
        if (next == Page.SESSIONS && page == Page.DRAFT && seat.uncertain) resetRecentSessions()
        val retainSessions = next == Page.SESSIONS && when (page) {
            Page.CHAT -> sessions.retain(chat?.session)
            Page.DRAFT -> sessions.list.paged
            else -> false
        }
        val revisitFriend = agent?.id?.takeIf { next == Page.FRIENDS && people.list.paged }
        if (editor?.attachment != null) seat.notice = "已移除附件，如需发送请重新添加。"
        if (next != Page.FILES && next != Page.PREVIEW) files.reset()
        if (next != Page.SESSIONS) toAttach = null
        seat.recipient = null
        seat.friendTarget = null
        seat.picking = null
        editor = null
        agent = null
        seat.page = next
        when {
            retainSessions -> restoreList()
            revisitFriend != null -> request(Work.OPEN) { people.revisit(revisitFriend) }
            else -> refresh()
        }
    }

    fun openChat(id: String) {
        if (locked || page != Page.SESSIONS) return
        val target = Target(workspace?.id ?: return, id)
        enterEditor(seat.existing(target), toAttach)
        refresh()
    }

    fun openDraft(incoming: Preview? = toAttach) {
        val id = workspace?.id ?: return
        if (!canWrite || seat.recipient != null) return
        when (page) {
            Page.PREVIEW -> if (incoming == null || incoming !== files.preview) return
            Page.SESSIONS -> if (incoming !== toAttach) return
            else -> return
        }
        if (incoming != null && (incoming.workspaceId != id || incoming.text.isBlank())) return
        enterEditor(seat.newDrafts[id] ?: Recipient.New(id), incoming, focus = true)
        // Read the computer's current default, not the first model or the previous chat's.
        refresh(catalog = true)
    }

    private fun enterEditor(address: Recipient, file: Preview? = null, focus: Boolean = false) {
        if (closed || address.workspaceId != workspace?.id) return
        val initial = file?.takeIf { it.workspaceId == address.workspaceId }?.let { Attachment.File(it) }
        showEditor(when (address) {
            is Recipient.New -> FirstMessage(this, address, initial, focus)
            is Recipient.Existing -> Chat(this, address, initial)
        })
    }

    private fun showEditor(next: MessageEditor) {
        editor = next
        files.reset()
        toAttach = null
        seat.recipient = next.recipient
        seat.page = if (next is FirstMessage) Page.DRAFT else Page.CHAT
    }

    /** Bind the draft to the acknowledged target before any suspension in send. */
    internal fun acceptCreated(source: FirstMessage, created: Session): Chat {
        val target = Target(source.recipient.workspaceId, created.id)
        if (editor !== source || workspace?.id != target.workspaceId || target in seat.drafts) {
            throw SparkException(Problem.PROTOCOL, mayHaveCommitted = true)
        }
        val next = Chat(this, seat.existing(target), source.attachment, created)
        seat.save(next.recipient, source.draft)
        seat.save(source.recipient, "")
        resetRecentSessions()
        showEditor(next)
        return next
    }

    private fun resetRecentSessions() {
        seat.clearSearch()
        seat.archived = false
        sessions.list.clear()
    }

    fun openAgent(friend: Friend, source: ListPosition = people.list.position) {
        if (locked || page != Page.FRIENDS || source !== people.list.position || friend !in people.list.rows) return
        val target = FriendTarget(friend.id, friend.handle)
        seat.friendTarget = target
        agent = Agent(this, target, friend)
        seat.page = Page.AGENT
        refresh()
    }

    fun pickFile() {
        if (editor?.editable != true || editor?.attachment != null) return
        files.reset()
        editor = null
        seat.page = Page.FILES
        refresh()
    }

    fun attachFile() {
        val file = files.preview ?: return
        if (locked || file.workspaceId != workspace?.id || file.text.isBlank()) return
        val recipient = seat.recipient
        if (recipient == null) {
            toAttach = file
            if (seat.archived || seat.search.isNotEmpty()) sessions.list.clear()
            seat.clearSearch()
            seat.archived = false
            openPage(Page.SESSIONS)
        } else {
            enterEditor(recipient, file, focus = true)
            refresh()
        }
    }

    fun removePendingFile() {
        toAttach = null
    }

    val canGoBack get() = page != Page.SESSIONS || seat.searching || toAttach != null || seat.archived
    fun back() {
        if (locked) return
        when (page) {
            Page.PREVIEW -> files.leavePreview()
            Page.FILES -> when {
                files.back() -> Unit
                seat.recipient != null -> {
                    seat.recipient?.let { enterEditor(it, focus = true) }
                    refresh()
                }
                else -> openPage(Page.SESSIONS)
            }
            Page.AGENT -> openPage(Page.FRIENDS)
            Page.FRIENDS -> if (people.query != null) people.search(null) else openPage(Page.SESSIONS)
            Page.USAGE -> openPage(Page.PROFILE)
            Page.SESSIONS -> when {
                seat.searching -> sessions.endSearch()
                toAttach != null -> removePendingFile()
                seat.archived -> sessions.archiveTab(false)
            }
            else -> openPage(Page.SESSIONS)
        }
    }
}
