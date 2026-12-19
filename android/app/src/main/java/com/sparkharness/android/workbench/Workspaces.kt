package com.sparkharness.android.workbench

import com.sparkharness.android.team.Item

internal data class WorkspaceChoice(val id: String, val name: String, val code: String, val sameName: Boolean) {
    // Put the discriminator first so ellipsizing long names never hides it.
    fun qualify(text: String) = if (sameName) "$code · $text" else text
    val label get() = qualify(name)
}

internal fun workspaceChoices(items: List<Item>): List<WorkspaceChoice> {
    val names = items.groupingBy { it.name.lowercase() }.eachCount()
    val prefixes = items.groupBy { it.id.take(8).lowercase() }
    return items.map { item ->
        val prefix = item.id.take(8)
        val group = prefixes.getValue(prefix.lowercase())
        val code = if (group.size == 1) prefix else "$prefix-${1 + group.count { it.id < item.id }}"
        WorkspaceChoice(item.id, item.name, code, names.getValue(item.name.lowercase()) > 1)
    }
}

internal fun List<WorkspaceChoice>.matching(query: String): List<WorkspaceChoice> {
    val text = query.trim()
    return if (text.isEmpty()) this else filter {
        it.name.contains(text, ignoreCase = true) || it.code.contains(text, ignoreCase = true)
    }
}
