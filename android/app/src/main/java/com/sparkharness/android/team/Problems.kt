package com.sparkharness.android.team

enum class Problem(val hint: String) {
    CREDENTIALS("账号或密码不正确"),
    SIGNED_OUT("登录已失效，请重新登录"),
    ACCOUNT_DISABLED("账号已停用，请联系管理员"),
    MOBILE_DISABLED("当前账号不支持手机连接，请联系管理员"),
    KEYSTORE("无法保护登录信息，请重新登录"),
    UPGRADE("服务版本过低，请联系管理员升级"),
    NETWORK("暂时无法连接 Spark，请检查网络后重试"),
    TIMEOUT("请求超时，请检查连接"),
    RATE_LIMIT("请求较多，请稍后再试"),
    OFFLINE("电脑已离线，请打开电脑版并用同一账号登录"),
    DISCONNECTED("连接已断开，请重新连接这台电脑"),
    PROTOCOL("连接数据无效，请确认电脑和手机版本并重新连接"),
    INVALID_INPUT("请检查输入内容"),
    NOT_FOUND("内容已变更或失效，请刷新"),
    BUSY("电脑正忙，请稍后刷新"),
    UNAVAILABLE("请检查电脑上的工作台和模型是否可用"),
    DENIED("权限不足或已变化，请在电脑上处理"),
    TOO_LARGE("内容太大，请缩短文字或减小图片"),
    UNSUPPORTED("当前操作不受支持，请在电脑上处理"),
    FAILED("操作未完成，请在电脑上查看"),
    DINGTALK_DISABLED("钉钉登录未开启，请使用账号密码登录"),
    DINGTALK_BROWSER("无法打开系统浏览器，请检查默认浏览器"),
    DINGTALK_REDIRECT("钉钉登录配置不匹配，请联系管理员"),
    DINGTALK_EXPIRED("钉钉登录已过期，请重试"),
    DINGTALK_DENIED("未同意钉钉授权，请重试或使用账号密码登录"),
    DINGTALK_FAILED("钉钉授权失败，请确认所属企业后重试"),
}

/** Only local, finite messages cross into UI; never retain a request, response or provider error. */
class SparkException(
    val problem: Problem,
    val mayHaveCommitted: Boolean = false,
    internal val rejectedByDesktop: Boolean = false,
) : Exception(
    if (mayHaveCommitted) "操作可能已提交。请先刷新核对，不要重复提交。" else problem.hint,
)

internal fun fail(problem: Problem): Nothing = throw SparkException(problem)
internal fun protocol(ok: Boolean) { if (!ok) fail(Problem.PROTOCOL) }
internal fun input(ok: Boolean) { if (!ok) fail(Problem.INVALID_INPUT) }

internal fun httpProblem(status: Int, code: String?, login: Boolean): Problem = when {
    status == 401 -> if (login) Problem.CREDENTIALS else Problem.SIGNED_OUT
    status == 429 -> Problem.RATE_LIMIT
    status == 404 -> Problem.UPGRADE
    code == "account_disabled" -> Problem.ACCOUNT_DISABLED
    code == "mobile_disabled" -> Problem.MOBILE_DISABLED
    code == "dingtalk_disabled" -> Problem.DINGTALK_DISABLED
    code == "dingtalk_expired" -> Problem.DINGTALK_EXPIRED
    code == "dingtalk_invalid" -> Problem.DINGTALK_FAILED
    code == "computer_offline" -> Problem.OFFLINE
    code == "channel_closed" || code == "mobile_stale" -> Problem.DISCONNECTED
    status == 403 -> Problem.DENIED
    status == 408 || status == 504 -> Problem.TIMEOUT
    status == 413 -> Problem.TOO_LARGE
    status == 400 -> Problem.INVALID_INPUT
    status in 500..599 -> Problem.NETWORK
    else -> Problem.PROTOCOL
}

internal fun actionProblem(code: String) = when (code) {
    "invalid_input" -> Problem.INVALID_INPUT
    "not_found" -> Problem.NOT_FOUND
    "busy" -> Problem.BUSY
    "unavailable" -> Problem.UNAVAILABLE
    "denied" -> Problem.DENIED
    "too_large" -> Problem.TOO_LARGE
    "unsupported" -> Problem.UNSUPPORTED
    "failed" -> Problem.FAILED
    else -> Problem.PROTOCOL
}
