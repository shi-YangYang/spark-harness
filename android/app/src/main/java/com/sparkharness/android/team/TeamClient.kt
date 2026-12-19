package com.sparkharness.android.team

import android.content.Context
import android.os.SystemClock
import com.google.gson.JsonObject
import com.sparkharness.android.BuildConfig
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.job
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import java.util.concurrent.atomic.AtomicReference

/** One client per application session. Authentication and target changes supersede earlier attempts. */
class TeamClient internal constructor(
    private val http: TeamHttp,
    private val vault: TokenVault,
    private val elapsed: () -> Long,
) {
    constructor(context: Context) : this(
        TeamHttp(BuildConfig.RELAY_URL), AndroidVault(context, BuildConfig.RELAY_URL), SystemClock::elapsedRealtime,
    )

    val origin: String get() = http.origin

    // A Workbench keeps only this opaque identity, not a reference to a credential.
    private class Login(val account: Account, val token: String) { val identity = Any() }
    private val authenticating = Transition()
    private val switching = Transition()
    private val state = Mutex()
    @Volatile private var active: Login? = null
    private val channel = AtomicReference<MobileChannel?>()

    suspend fun loginMethods(): LoginMethods = http.request(Route.METHODS).read {
        protocol(flag("password"))
        LoginMethods(true, flag("dingtalk"))
    }

    suspend fun login(handle: String, password: String): Account {
        val name = handle.trim().lowercase()
        if (!handlePattern.matches(name) || password.length !in 8..256) fail(Problem.CREDENTIALS)
        return signIn(name) {
            http.request(Route.LOGIN, json {
                addProperty("handle", name)
                addProperty("password", password)
            })
        }
    }

    suspend fun loginWithDingTalk(openBrowser: suspend (String) -> Unit): Account =
        signIn(null) { http.dingTalk(openBrowser) }

    private suspend fun signIn(requested: String?, issue: suspend () -> JsonObject): Account = authenticating.run {
        signOut()
        currentCoroutineContext().ensureActive()
        val login = issue().read {
            val token = opaque("token")
            val account = obj("user") { Account(handle(), label("displayName", 48)) }
            Login(account, token)
        }
        var published = false
        try {
            protocol(requested == null || requested == login.account.handle)
            val verified = http.request(Route.SESSION, token = login.token).read { handle() }
            protocol(verified == login.account.handle)
            withContext(Dispatchers.IO) {
                state.withLock {
                    currentCoroutineContext().ensureActive()
                    vault.save(login.token)
                    currentCoroutineContext().ensureActive()
                }
            }
            currentCoroutineContext().ensureActive()
            active = login
            published = true
            login.account
        } finally {
            if (!published) {
                withContext(NonCancellable + Dispatchers.IO) { state.withLock { vault.clear() } }
                http.cleanup(Route.LOGOUT, json(), login.token)
            }
        }
    }

    /** Network errors leave a saved login available for a later deliberate retry. */
    suspend fun restore(): Account? = authenticating.run {
        if (active != null) return@run identity()
        val token = withContext(Dispatchers.IO) { state.withLock { vault.load() } } ?: return@run null
        try {
            val account = http.request(Route.SESSION, token = token).read { Account(handle()) }
            currentCoroutineContext().ensureActive()
            active = Login(account, token)
            account
        } catch (error: SparkException) {
            if (error.problem == Problem.SIGNED_OUT) {
                withContext(NonCancellable + Dispatchers.IO) { state.withLock { vault.clear() } }
            }
            throw error
        }
    }

    suspend fun identity(): Account {
        val login = requireLogin()
        val handle = request(login.identity, Route.SESSION).read { handle() }
        if (handle != login.account.handle) {
            expire(login)
            fail(Problem.SIGNED_OUT)
        }
        return login.account
    }

    /** Returns true only if no credential was present or the relay acknowledged logout. */
    suspend fun logout(): Boolean = authenticating.run { signOut() }

    private suspend fun signOut(): Boolean {
        switching.cancel()
        val (token, link) = withContext(NonCancellable + Dispatchers.IO) {
            state.withLock {
                val old = active
                active = null
                val previous = channel.getAndSet(null)
                previous?.close()
                val bearer = old?.token ?: vault.load()
                if (bearer != null) vault.clear()
                bearer to previous
            }
        }
        if (token == null) return true
        if (link != null) http.cleanup(Route.DISCONNECT, link.address(), token)
        return http.cleanup(Route.LOGOUT, json(), token)
    }

    private suspend fun expire(login: Login) {
        withContext(NonCancellable + Dispatchers.IO) {
            state.withLock {
                if (active === login) {
                    active = null
                    channel.getAndSet(null)?.close()
                    vault.clear()
                }
            }
        }
    }

    suspend fun computers(): List<Computer> = request(requireLogin().identity, Route.COMPUTERS).read {
        list("computers", 8) {
            val name = label("name", 48)
            protocol(name.isNotBlank() && name == name.trim() && !Regex("""[/\\\p{Cf}]""").containsMatchIn(name))
            Computer(uuid("id"), name)
        }.also { rows -> protocol(rows.distinctBy { it.id }.size == rows.size) }
    }

    suspend fun connect(computerId: String): Workbench = switching.run {
        input(uuid.matches(computerId))
        val owner = requireLogin().identity
        disconnectCurrent()
        currentCoroutineContext().ensureActive()
        val key = withContext(Dispatchers.Default) { phoneKey() }
        val reply = request(owner, Route.CONNECT, json {
            addProperty("computerId", computerId)
            addProperty("publicKey", key.publicText())
        })
        val received = elapsed()
        val (id, computerKey, time) = reply.read {
            Triple(uuid("channelId"), text("publicKey"), long("serverTime", 1))
        }
        val address = Address(computerId, id)
        var pending: MobileCipher? = null
        var installed = false
        try {
            val cipher = MobileCipher(key, computerKey)
            pending = cipher
            val link = MobileChannel(this@TeamClient, owner, address, cipher, elapsed, time - received)
            state.withLock {
                currentCoroutineContext().ensureActive()
                if (!owns(owner)) fail(Problem.SIGNED_OUT)
                channel.set(link)
                installed = true
            }
            Workbench(link)
        } finally {
            if (!installed) {
                pending?.close()
                cleanup(owner, Route.DISCONNECT, address.fields())
            }
        }
    }

    suspend fun disconnect(): Boolean = switching.run { disconnectCurrent() }

    private suspend fun disconnectCurrent(): Boolean {
        val link = channel.getAndSet(null) ?: return true
        link.close()
        return cleanup(link.owner, Route.DISCONNECT, link.address())
    }

    private fun requireLogin() = active ?: fail(Problem.SIGNED_OUT)
    internal fun owns(owner: Any) = active?.identity === owner

    internal suspend fun request(owner: Any, route: Route, body: JsonObject? = null): JsonObject {
        val login = requireLogin()
        if (owner !== login.identity) fail(Problem.SIGNED_OUT)
        currentCoroutineContext().ensureActive()
        try {
            val response = http.request(route, body, login.token)
            currentCoroutineContext().ensureActive()
            if (active !== login) fail(Problem.SIGNED_OUT)
            return response
        } catch (error: SparkException) {
            if (error.problem == Problem.SIGNED_OUT) expire(login)
            throw error
        }
    }

    internal suspend fun cleanup(owner: Any, route: Route, body: JsonObject): Boolean {
        val login = active?.takeIf { it.identity === owner } ?: return false
        return http.cleanup(route, body, login.token) { expire(login) }
    }
}

private class Transition {
    private val pending = AtomicReference<Job?>()
    private val lock = Mutex()

    fun cancel() { pending.get()?.cancel() }

    suspend fun <T> run(action: suspend () -> T): T = coroutineScope {
        val job = currentCoroutineContext().job
        pending.getAndSet(job)?.cancel()
        try {
            lock.withLock {
                job.ensureActive()
                action()
            }
        } finally {
            pending.compareAndSet(job, null)
        }
    }
}
