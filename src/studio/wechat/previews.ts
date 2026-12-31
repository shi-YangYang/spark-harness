// DSH meters the serialized tool result in UTF-16 units. Stay below its
// 12,500-token inline limit, including JSON escaping and the result envelope.
const inlineLimit = 40_000
const textLimit = 1000
const asciiCost = Array.from({ length: 128 }, (_, i) => JSON.stringify(String.fromCharCode(i)).length - 2)
type MessageDetails = { scope: string; dsh_path: string; file_path?: string }
type SearchWindow = { total: number; note: string }

function fit(sizes: number[], details?: MessageDetails, search?: SearchWindow) {
  const total = search?.total ?? sizes.length
  const header = details ? JSON.stringify({ items: [], ...details }).length : 2
  const used = sizes.reduce((sum, size) => sum + size, Math.max(0, sizes.length - 1))
  const scope = details?.scope ?? ''
  if (sizes.length === total && header + used <= inlineLimit) return { count: total, free: inlineLimit - header - used, scope }

  // Reserve the longest possible count before choosing a prefix of whole rows.
  const omitted = (shown: number) => scope + `本次结果共 ${total} 条，仅预览前 ${shown} 条，其余已省略。` + (search?.note ?? '')
  let free = inlineLimit - JSON.stringify({ items: [], ...details, scope: omitted(total) }).length
  let count = 0
  for (const size of sizes) {
    const cost = size + (count ? 1 : 0)
    if (cost > free) break
    free -= cost
    count++
  }
  return { count, free, scope: omitted(count) }
}

export function listPreview<T>(items: T[], search?: SearchWindow) {
  const { count, scope } = fit(items.map(item => JSON.stringify(item).length), undefined, search)
  return scope ? { items: items.slice(0, count), scope } : items
}

type Hit = { start: number; end: number }

export function bodyHit(text: string, word: string): Hit | undefined {
  const lower = text.toLowerCase()
  const index = lower.indexOf(word)
  if (index < 0) return
  if (lower.length === text.length) return { start: index, end: index + word.length }

  // Lowercasing can expand a character (e.g. İ). Locate the original span.
  let start = 0, end = 0, offset = 0
  for (const char of text) {
    if (offset <= index) start = end
    end += char.length
    offset += char.toLowerCase().length
    if (offset >= index + word.length) break
  }
  return { start, end }
}

function excerpt(text: string, hit: Hit, free: number) {
  let { start, end } = hit
  while (start > 0 || end < text.length) {
    const left = start > 0 && (end === text.length || hit.start - start < end - hit.end)
    const code = text.charCodeAt(left ? start - 1 : end)
    // The projected body is well formed. Never split a surrogate pair.
    const width = code >= 0xd800 && code <= 0xdfff ? 2 : 1
    free -= asciiCost[code] ?? width
    if (free < 0 || end - start + width > textLimit) break
    if (left) start -= width
    else end += width
  }
  return text.slice(start, end)
}

export function messagePreview<T extends { content?: string; truncated?: boolean }>(
  selected: { item: T; hit?: Hit }[], details: MessageDetails, wholeText = false,
) {
  const plans = selected.map(({ item, hit = { start: 0, end: 0 } }) => {
    const text = item.content
    if (!wholeText && text && text.length > textLimit) item = { ...item, content: excerpt(text, hit, Infinity), truncated: true }
    const full = JSON.stringify(item).length
    const fixed = text ? JSON.stringify({ ...item, content: '', truncated: true }).length : full
    const match = text ? JSON.stringify(text.slice(hit.start, hit.end)).length - 2 : 0
    // Keep the complete hit, or a useful snippet, with each intact identity.
    const minimum = Math.min(full, fixed + Math.max(64, match))
    return { item, hit, text, minimum, extra: full - minimum, fixed, match }
  })
  const { count, scope, free } = fit(plans.map(plan => plan.minimum), details)
  const visible = plans.slice(0, count)
  // Short bodies release their unused share. Only allocation order changes.
  const byNeed = [...visible].sort((a, b) => a.extra - b.extra)
  let remaining = free
  for (const [index, plan] of byNeed.entries()) {
    const share = Math.floor(remaining / (count - index))
    if (plan.text && plan.extra > share) {
      const content = excerpt(plan.text, plan.hit, plan.minimum + share - plan.fixed - plan.match)
      plan.item = { ...plan.item, content, truncated: true }
    }
    remaining -= Math.min(share, plan.extra)
  }
  return { items: visible.map(plan => plan.item), ...details, scope }
}
