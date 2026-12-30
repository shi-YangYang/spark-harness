package com.sparkharness.android.team

data class LoginMethods(val password: Boolean, val dingtalk: Boolean)
data class Account(val handle: String, val displayName: String? = null)
data class Computer(val id: String, val name: String)

data class Item(val id: String, val name: String)
data class Model(val id: String, val name: String, val vision: Boolean = false)
data class Overview(
    val workspaces: List<Item>,
    val models: List<Model>,
    val presets: List<Item>,
    val defaultWorkspaceId: String? = null,
    val defaultModelId: String? = null,
)

data class Target(val workspaceId: String, val sessionId: String)
enum class Outcome { COMPLETED, STOPPED, INTERRUPTED, FAILED, LIMITED }
enum class OfficialFailure(val hint: String) {
    LOGIN("本次请求因登录失效中断，请重新提问"),
    MISSING("spark订阅尚未开通，请联系管理员"),
    BALANCE("spark订阅额度不足，请联系管理员"),
    LIMITED("spark订阅请求较多，请稍后重试"),
    UNAVAILABLE("spark订阅暂时不可用，请稍后重试或联系管理员"),
}
data class Session(
    val id: String,
    val title: String,
    val updatedAt: Long,
    val running: Boolean,
    val modelId: String? = null,
    val pinned: Boolean = false,
    val archived: Boolean = false,
    val outcome: Outcome? = null,
    val officialFailure: OfficialFailure? = null,
)

enum class Role { USER, ASSISTANT }
data class Message(
    val index: Long,
    val role: Role,
    val text: String,
    val partial: Boolean = false,
    val truncated: Boolean = false,
)
data class History(val session: Session, val messages: List<Message>, val hasMore: Boolean, val sendReceipt: String? = null)
data class Sessions(val sessions: List<Session>, val total: Int)

enum class EntryKind { DIRECTORY, FILE }
data class Entry(val id: String, val name: String, val kind: EntryKind, val path: String)
data class Files(val workspaceId: String, val entries: List<Entry>, val total: Int, val incomplete: Boolean)
data class Preview(
    val workspaceId: String,
    val fileId: String,
    val path: String,
    val bytes: Long,
    val text: String,
    val truncated: Boolean,
    val attachmentId: String,
)

data class Pending(val session: Session, val prompt: Prompt? = null)
data class Prompt(val id: String, val card: PromptCard, val draftKey: String? = null)
enum class ApprovalTool { READ, TODO_WRITE, ASK_USER_QUESTION }
sealed interface PromptCard {
    data object Desktop : PromptCard
    data class Approval(val tool: ApprovalTool, val reason: String) : PromptCard
    data class Questions(
        val questions: List<Question>,
        val cancellable: Boolean,
        val continued: Boolean,
    ) : PromptCard
}
data class Question(
    val question: String,
    val header: String?,
    val detail: String?,
    val options: List<Option>,
    val multi: Boolean,
)
data class Option(val label: String, val description: String? = null)
sealed interface Answer {
    data object Cancel : Answer
    data class Approval(val allowOnce: Boolean) : Answer
    data class Questions(val answers: List<Choice>) : Answer
}
data class Choice(val selected: List<Int>, val custom: String? = null)

data class Friends(val friends: List<Friend>, val total: Int)
data class Friend(
    val id: String,
    val name: String,
    val handle: String,
    val unread: Int,
    val canAsk: Boolean,
    val taskRevision: Long?,
    val last: FriendMessage?,
    val requestRevision: Long? = null,
    val accessRequest: AccessRequest? = null,
)
enum class AccessRequest { PENDING, DECLINED }
enum class FriendKind { ASK, REPLY }
data class FriendMessage(
    val id: Long,
    val kind: FriendKind,
    val mine: Boolean,
    val createdAt: Long,
    val text: String,
    val replyTo: Long? = null,
    val truncated: Boolean = false,
)
data class FriendHistory(val friendId: String, val messages: List<FriendMessage>, val hasMore: Boolean)
data class FriendReceipt(val friendId: String, val clientId: String, val messageId: Long)

enum class UsageChannel { PERSONAL, PEER, OWNER }
data class Counters(
    val requests: Long,
    val uncachedInputTokens: Long,
    val outputTokens: Long,
    val cacheReadTokens: Long,
    val cacheWriteTokens: Long,
) {
    val inputTokens: Long get() = uncachedInputTokens + cacheReadTokens + cacheWriteTokens
    val totalTokens: Long get() = inputTokens + outputTokens
}
data class ModelUsage(val label: String, val counters: Counters)
data class Usage(
    val channel: UsageChannel,
    val days: Int,
    val totals: Counters,
    val models: List<ModelUsage>,
    val total: Int,
    val partial: Int,
) {
    internal fun sameSummary(other: Usage) =
        total == other.total && totals == other.totals && partial == other.partial
}
