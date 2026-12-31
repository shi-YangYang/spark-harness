package com.sparkharness.android.workbench

import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.sparkharness.android.team.Account
import com.sparkharness.android.team.Computer
import com.sparkharness.android.team.Interest
import com.sparkharness.android.team.Problem
import com.sparkharness.android.team.Workbench
import com.sparkharness.android.team.SparkException
import com.sparkharness.android.team.TeamClient
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

internal enum class Auth { START, RETRY, SIGNED_OUT, PASSWORD, DINGTALK, SIGNED_IN, EXIT }

// Keep both endpoints in edit order. IME composition and passwords belong to the current form.
internal data class LoginName(val text: String = "", val selectionStart: Int = 0, val selectionEnd: Int = selectionStart)

/** Main-thread owner of one verified team identity and at most one live desktop. */
internal class Hub(
    private val team: TeamClient,
    private val scope: CoroutineScope,
    notifications: NotificationPort? = null,
) {
    var auth by mutableStateOf(Auth.START)
        private set
    var account by mutableStateOf<Account?>(null)
        private set
    var loginName by mutableStateOf(LoginName())
        private set
    private val methods = LoginOptions(scope, team::loginMethods)
    val canDingTalk get() = methods.dingTalk
    val methodsHint get() = methods.hint
    var hint by mutableStateOf<String?>(null)
        private set
    var computers by mutableStateOf(emptyList<Computer>())
        private set
    var selected by mutableStateOf<Computer?>(null)
        private set
    var checking by mutableStateOf(false)
        private set
    var desk by mutableStateOf<Desktop?>(null)
        private set
    var seat by mutableStateOf(Seat())
        private set

    private var foreground = false
    private var connected: Connected? = null
    private var destination: String? = null
    private val owner get() = account?.let { user -> selected?.let { ReminderOwner(user.handle, it.id) } }
    val reminders = TaskReminders(notifications) {
        destination = null
        if (!foreground) stopWatching()
    }

    fun enableReminders(granted: Boolean) {
        if (!foreground || desk?.eventDriven != true) return
        reminders.enable(owner ?: return, granted)
    }

    fun openNotice(token: String) {
        val current = desk
        if (!foreground || current == null) {
            if (reminders.enabled) destination = token
            return
        }
        reminders.consume(owner, token)?.let(current::openNotice)
    }

    private fun active() = reminders.check(owner) || foreground

    private fun forgetNotices() {
        destination = null
        reminders.clear()
    }

    private var chooseExplicitly = false
    private var authentication: Job? = null
    private var watcher: Job? = null
    private val connection = Mutex()
    private var listing: Job? = null
    private var importing: Job? = null

    fun resume() {
        if (foreground) return
        foreground = true
        reminders.check(owner)
        when (auth) {
            Auth.START, Auth.RETRY -> if (authentication?.isActive != true) restore()
            Auth.SIGNED_OUT -> methods.start()
            Auth.SIGNED_IN -> {
                val current = connected
                if (current != null) current.show()
                else if (watcher?.isActive != true) watch()
            }
            else -> Unit
        }
    }

    fun pause() {
        foreground = false
        methods.stop()
        if (!reminders.check(owner)) return stopWatching()
        listing?.cancel()
        checking = false
        connected?.hide()
    }

    private fun authenticate(next: Auth, action: suspend () -> Unit) {
        methods.stop()
        val previous = authentication
        auth = next
        hint = null
        authentication = scope.launch {
            previous?.cancelAndJoin()
            try {
                action()
            } catch (error: SparkException) {
                ensureActive()
                if (next == Auth.START && error.problem == Problem.ACCOUNT_DISABLED) {
                    logout(error.problem.hint)
                } else if (next == Auth.START && error.problem !in expired) {
                    auth = Auth.RETRY
                    hint = error.problem.hint
                } else {
                    if (error.problem == Problem.DINGTALK_DISABLED) methods.disableDingTalk()
                    signedOut(error.problem.hint)
                }
            }
        }
    }

    fun restore() = authenticate(Auth.START) {
        val user = team.restore()
        if (user == null) signedOut() else signedIn(user)
    }

    fun editLoginName(value: LoginName) {
        if (foreground && auth == Auth.SIGNED_OUT) loginName = value
    }

    fun clearLoginName() {
        loginName = LoginName()
    }

    fun login(name: String, password: String) {
        if (auth != Auth.SIGNED_OUT) return
        authenticate(Auth.PASSWORD) { signedIn(team.login(name, password)) }
    }

    fun dingTalk(open: (String) -> Unit) {
        if (auth != Auth.SIGNED_OUT || !canDingTalk) return
        authenticate(Auth.DINGTALK) {
            signedIn(team.loginWithDingTalk { url ->
                if (!foreground) throw SparkException(Problem.DINGTALK_BROWSER)
                open(url)
            })
        }
    }

    fun logout(reason: String? = null) {
        if (auth == Auth.EXIT) return
        clearLoginName()
        reminders.disable()
        stopWatching()
        account = null
        selected = null
        computers = emptyList()
        chooseExplicitly = false
        clearSeat()
        authenticate(Auth.EXIT) {
            watcher?.join()
            val confirmed = team.logout()
            signedOut(reason ?: if (confirmed) null else "手机已退出登录，暂时无法确认远程登录是否已失效。")
        }
    }

    private fun signedOut(reason: String? = null) {
        auth = Auth.SIGNED_OUT
        hint = reason
        if (foreground) methods.start()
    }

    private fun signedIn(user: Account) {
        clearLoginName()
        account = user
        auth = Auth.SIGNED_IN
        hint = null
        if (foreground) watch()
    }

    // A disconnected selection can still own drafts. Distinguish it from a namesake coming online.
    private val computerLabels by derivedStateOf {
        namesakeLabels((listOfNotNull(selected) + computers).associate { it.id to it.name })
    }
    val selectedLabel get() = selected?.let(::computerLabel)

    fun computerLabel(computer: Computer): String = computerLabels[computer.id] ?: computer.name

    fun select(computer: Computer) {
        if (auth != Auth.SIGNED_IN || computer !in computers || desk?.locked == true) return
        if (selected?.id != computer.id) {
            reminders.disable()
            stopWatching()
            clearSeat()
            selected = computer
        }
        if (desk == null) watch()
    }

    private fun clearSeat() {
        importing?.cancel()
        seat = Seat()
    }

    fun refreshComputers() {
        if (checking || auth != Auth.SIGNED_IN || !foreground) return
        if (desk == null) {
            watch()
            return
        }
        val bound = desk
        listing = scope.launch {
            checking = true
            try {
                val result = team.computers()
                ensureActive()
                if (bound === desk) {
                    computers = result
                    hint = null
                    if (result.none { it.id == selected?.id }) failed(SparkException(Problem.OFFLINE))
                }
            } catch (error: SparkException) {
                ensureActive()
                if (bound === desk) failed(error)
            } finally {
                if (isActive) checking = false
            }
        }
    }

    private fun stopWatching() {
        connected = null
        forgetNotices()
        release()
        listing?.cancel()
        watcher?.cancel()
        checking = false
    }

    private fun release() {
        desk?.close()
        desk = null
    }

    /** Consecutive failures share a delay until a live link completes a heartbeat. */
    internal class LinkTiming {
        private var retry = FIRST_RETRY

        suspend fun backOff() {
            delay(retry)
            retry = (retry * 2).coerceAtMost(30_000L)
        }

        suspend fun keepAlive(pulse: suspend () -> Unit) {
            while (currentCoroutineContext().isActive) {
                delay(20_000)
                pulse()
                retry = FIRST_RETRY
            }
        }
    }

    private fun watch(wait: Long = 0) {
        if (auth != Auth.SIGNED_IN || !active()) return
        val previous = watcher
        stopWatching()
        val next = scope.launch(start = CoroutineStart.LAZY) {
            previous?.join()
            delay(wait)
            val timing = LinkTiming()
            while (isActive && active()) {
                try {
                    checking = true
                    team.identity()
                    val online = team.computers()
                    ensureActive()
                    computers = online
                    if (online.size > 1) chooseExplicitly = true
                    val target = selected
                    val found = if (target != null) online.find { it.id == target.id }
                        else online.singleOrNull()?.takeUnless { chooseExplicitly }
                    if (found == null) {
                        reminders.disable()
                        checking = false
                        hint = when {
                            target == null -> null
                            online.isEmpty() -> Problem.OFFLINE.hint
                            else -> "原电脑已离线，请选择在线电脑"
                        }
                        delay(5_000)
                    } else {
                        selected = found
                        connection.withLock { attach(found, timing) }
                    }
                } catch (error: SparkException) {
                    ensureActive()
                    checking = false
                    computers = emptyList()
                    hint = error.problem.hint
                    if (error.problem in expired) {
                        logout(hint)
                        return@launch
                    }
                    if (error.problem !in retryable || error.problem == Problem.OFFLINE ||
                        error.problem == Problem.DISCONNECTED) reminders.disable()
                    if (error.problem !in retryable) return@launch
                    timing.backOff()
                }
            }
        }
        watcher = next
        next.start()
    }

    private fun interest() = if (!foreground) Interest(background = true)
        else Interest(seat.session.takeIf { seat.page == Page.CHAT }, friends = seat.page.watchesFriends)

    /** Only the visible view owns history, list, pending and file requests.
     * Cancelling that child leaves the selected link and status stream intact. */
    private inner class Connected(
        val lifetime: CoroutineScope,
        val link: Workbench,
        val stream: EventStream?,
    ) {
        private var view: Job? = null

        fun hide() {
            release()
            view?.cancel()
            stream?.follow(Interest(background = true))
        }

        fun show() {
            stream?.follow(interest())
            if (!foreground || view?.isActive == true) return
            val previous = view
            view = lifetime.launch {
                previous?.join()
                val overview = link.overview()
                ensureActive()
                val live = Desktop(link, seat, overview, this, stream, { target ->
                    target?.let(reminders::viewed)
                    stream?.follow(interest())
                }, ::failed)
                desk = live
                checking = false
                hint = null
                val target = destination?.let { reminders.consume(owner, it) }
                destination = null
                live.start(target)
                awaitCancellation()
            }
        }
    }

    private suspend fun attach(computer: Computer, timing: LinkTiming) {
        try {
            coroutineScope {
                val link = team.connect(computer.id)
                val stream = EventStream(link, interest(), ::active, { desk?.legacyFriends() }) { batch ->
                    reminders.update(batch, desk?.chat?.target.takeIf { foreground })
                    if (foreground) desk?.changed(batch)
                }
                val supported = stream.open()
                if (!supported && reminders.enabled) reminders.disable(TaskReminders.UNSUPPORTED)
                ensureActive()
                val current = Connected(this, link, stream.takeIf { supported })
                connected = current
                current.show()
                if (supported) launch { stream.collect() }
                timing.keepAlive(link::pulse)
            }
        } finally {
            connected = null
            forgetNotices()
            release()
            withContext(NonCancellable) { team.disconnect() }
        }
    }

    private fun failed(error: SparkException) {
        if (error.problem == Problem.OFFLINE || error.problem == Problem.DISCONNECTED ||
            error.problem !in retryable) reminders.disable()
        computers = emptyList()
        hint = error.problem.hint
        when (error.problem) {
            in expired -> logout(hint)
            in retryable -> watch(2_000)
            else -> stopWatching()
        }
    }

    /** Document results can arrive on either side of onStart. Never reuse them for a new turn. */
    fun document(read: (suspend (ImportKind) -> LocalInput)?) {
        val owner = seat
        val ticket = owner.picking ?: return
        if (read == null || ticket.recipient !== owner.recipient) {
            owner.picking = null
            return
        }
        importing = scope.launch {
            val input = read(ticket.kind)
            ensureActive()
            if (owner === seat && owner.picking === ticket && seat.recipient === ticket.recipient) {
                ticket.result = input
            }
        }
    }

    private companion object {
        const val FIRST_RETRY = 4_000L
        val expired = setOf(Problem.SIGNED_OUT, Problem.ACCOUNT_DISABLED, Problem.KEYSTORE)
        val retryable = setOf(
            Problem.NETWORK, Problem.TIMEOUT, Problem.OFFLINE, Problem.DISCONNECTED, Problem.RATE_LIMIT,
        )
    }
}
