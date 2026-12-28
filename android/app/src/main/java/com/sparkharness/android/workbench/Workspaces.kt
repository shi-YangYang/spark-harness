package com.sparkharness.android.workbench

import com.sparkharness.android.team.Item
import com.sparkharness.android.team.Model

// Only namesakes need a suffix. Sort by the stable internal key, not the current
// list position or selection, and leave existing names such as "资料（2）" alone.
internal fun namesakeLabels(names: Map<String, String>): Map<String, String> = buildMap {
    val used = names.values.mapTo(mutableSetOf()) { it.lowercase() }
    for (group in names.entries.groupBy { it.value.lowercase() }.values) {
        if (group.size < 2) continue
        var order = 1
        for ((id, name) in group.sortedBy { it.key }) {
            var label: String
            do { label = "$name（${order++}）" } while (!used.add(label.lowercase()))
            put(id, label)
        }
    }
}

internal data class WorkspaceChoice(val id: String, val name: String, val label: String) {
    val sameName get() = label != name
    fun qualify(text: String) = if (sameName) "$label · $text" else text
}

internal fun workspaceChoices(items: List<Item>): List<WorkspaceChoice> {
    val labels = namesakeLabels(items.associate { it.id to it.name })
    return items.map { item ->
        WorkspaceChoice(item.id, item.name, labels[item.id] ?: item.name)
    }
}

internal fun List<WorkspaceChoice>.matching(query: String) = matchingNames(query, WorkspaceChoice::label)

internal val List<Model>.showModelSearch get() = size > 10

internal fun List<Model>.matchingModels(query: String, current: String? = null): List<Model> {
    if (query.isNotBlank()) return matchingNames(query, Model::name)
    if (!showModelSearch || current == null) return this
    val index = indexOfFirst { it.id == current }
    return if (index <= 0) this else toMutableList().apply { add(0, removeAt(index)) }
}

private inline fun <T> List<T>.matchingNames(query: String, name: (T) -> String): List<T> {
    val text = query.trim()
    return if (text.isEmpty()) this else filter { name(it).contains(text, ignoreCase = true) }
}
