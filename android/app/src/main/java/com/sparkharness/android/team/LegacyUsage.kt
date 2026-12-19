package com.sparkharness.android.team

private const val PAGE_SIZE = 50
private const val MAX_PAGES = 10

private operator fun Counters.plus(other: Counters) = Counters(
    requests + other.requests,
    uncachedInputTokens + other.uncachedInputTokens,
    outputTokens + other.outputTokens,
    cacheReadTokens + other.cacheReadTokens,
    cacheWriteTokens + other.cacheWriteTokens,
)

// The same model can rank first in one source and last in the other. Only
// paginate locally once both lists have been read and sorted as a whole.
internal suspend fun Workbench.legacyUsage(days: Int): Usage {
    val personal = completeUsage(UsageChannel.PERSONAL, days)
    val peer = completeUsage(UsageChannel.PEER, days)
    val models = (personal.models + peer.models)
        .groupBy(ModelUsage::label, ModelUsage::counters)
        .map { (label, counts) -> ModelUsage(label, counts.reduce(Counters::plus)) }
        .sortedWith(compareByDescending<ModelUsage> { it.counters.totalTokens }.thenBy { it.label })
    protocol(personal.partial <= Int.MAX_VALUE - peer.partial)
    return Usage(
        UsageChannel.OWNER, days, personal.totals + peer.totals, models, models.size, personal.partial + peer.partial,
    )
}

private suspend fun Workbench.completeUsage(channel: UsageChannel, days: Int): Usage {
    val first = usage(channel, days, limit = PAGE_SIZE)
    if (first.total > PAGE_SIZE * MAX_PAGES) fail(Problem.TOO_LARGE)
    val models = first.models.toMutableList()
    var page = first
    var pages = 1
    while (models.size < first.total) {
        protocol(page.models.isNotEmpty())
        if (pages >= MAX_PAGES) fail(Problem.TOO_LARGE)
        page = usage(channel, days, models.size, PAGE_SIZE)
        pages++
        if (!page.sameSummary(first)) fail(Problem.NOT_FOUND)
        models += page.models
    }
    protocol(models.size == first.total)
    val sum = models.fold(Counters(0, 0, 0, 0, 0)) { total, row -> total + row.counters }
    protocol(sum == first.totals)
    return first.copy(models = models)
}
