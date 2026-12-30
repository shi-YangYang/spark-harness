package com.sparkharness.android.team

import com.google.gson.JsonObject
import com.google.gson.JsonPrimitive
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.job
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import java.util.UUID

internal data class Address(val computerId: String, val channelId: String) {
    fun fields() = json {
        addProperty("computerId", computerId)
        addProperty("channelId", channelId)
    }
}

internal class MobileChannel(
    private val team: TeamClient,
    val owner: Any,
    private val address: Address,
    private val cipher: MobileCipher,
    private val elapsed: () -> Long,
    initialOffset: Long,
) : AutoCloseable {
    val computerId get() = address.computerId
    fun address() = address.fields()
    private val lifetime = Job()
    private val clock = Mutex()
    @Volatile private var clockOffset = initialOffset

    override fun close() {
        lifetime.cancel()
        cipher.close()
    }

    private suspend fun <T> linked(block: suspend () -> T): T {
        try {
            return coroutineScope {
                val job = currentCoroutineContext().job
                val registration = lifetime.invokeOnCompletion { job.cancel() }
                try {
                    job.ensureActive()
                    block().also { job.ensureActive() }
                } finally {
                    registration.dispose()
                }
            }
        } catch (cancelled: CancellationException) {
            // Preserve caller cancellation; translate only revocation of this particular link.
            currentCoroutineContext().ensureActive()
            if (!team.owns(owner)) fail(Problem.SIGNED_OUT)
            if (!lifetime.isActive) fail(Problem.DISCONNECTED)
            throw cancelled
        }
    }

    suspend fun pulse() = linked {
        clock.withLock {
            val response = team.request(owner, Route.PULSE, address())
            clockOffset = response.read { long("serverTime", 1) } - elapsed()
        }
    }

    suspend fun <T> call(
        request: JsonObject,
        mutation: Boolean,
        onRequest: ((String) -> Unit)? = null,
        decode: Wire.() -> T,
    ): T {
        var sent = false
        try {
            return linked {
                // Report the fresh envelope id on the caller's dispatcher. A caller
                // cannot supply an id or reuse one for another write.
                val requestId = UUID.randomUUID().toString()
                onRequest?.invoke(requestId)
                withContext(Dispatchers.Default) {
                    val deadline = elapsed() + 12_000
                    val header = Header(computerId, address.channelId, requestId, deadline + clockOffset)
                    val envelope = cipher.seal(header, request)
                    currentCoroutineContext().ensureActive()
                    if (elapsed() >= deadline) fail(Problem.TIMEOUT)
                    sent = true
                    val response = try {
                        team.request(owner, Route.CALL, envelope)
                    } catch (error: Exception) {
                        if (lifetime.isActive && (error is CancellationException ||
                                error is SparkException && error.problem in setOf(Problem.NETWORK, Problem.TIMEOUT))) {
                            team.cleanup(owner, Route.CANCEL, header.fields())
                        }
                        throw error
                    }
                    if (elapsed() >= deadline || elapsed() + clockOffset >= header.expiresAt) fail(Problem.TIMEOUT)
                    decodeReply(request, cipher.open(header, response), decode)
                }
            }
        } catch (error: SparkException) {
            if (sent && mutation && error.problem in uncertain) throw SparkException(error.problem, true)
            throw error
        }
    }

    private companion object {
        val uncertain = setOf(
            Problem.NETWORK, Problem.TIMEOUT, Problem.OFFLINE, Problem.DISCONNECTED, Problem.PROTOCOL,
            Problem.SIGNED_OUT, Problem.FAILED,
        )
    }
}

private val correlated = listOf(
    "workspaceId", "fileId", "friendId", "requestRevision", "clientId", "through", "channel", "days", "promptId", "sendReceipt",
)

internal fun <T> decodeReply(request: JsonObject, reply: JsonObject, decode: Wire.() -> T): T {
    if (reply["action"] == JsonPrimitive("error")) {
        val problem = reply.read {
            text("action")
            actionProblem(text("code"))
        }
        throw SparkException(problem, rejectedByDesktop = true)
    }
    protocol(reply["action"] == request["action"])
    if (request.has("sessionId")) {
        val session = reply["session"] as? JsonObject ?: fail(Problem.PROTOCOL)
        protocol(session["id"] == request["sessionId"])
    }
    for (key in correlated) if (reply.has(key)) protocol(reply[key] == request[key])
    return reply.read {
        text("action")
        decode()
    }
}
