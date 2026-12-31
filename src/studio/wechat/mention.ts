import type { Agent } from '@deepseek-ai/dsh-agent'
import type { WechatSession } from './login.ts'

export type GroupMention = {
  groups: readonly string[]; member?: string; preceding?: readonly string[]; nameSlot?: string; boundRoom?: string
  unresolvedRoom?: { room: string; group: string }
}
export type MentionOptions = { mention_name?: string; mention_all?: boolean; mentions?: string[] }

const opening = /^(?:(?:请|麻烦)\s*)?(?:你\s*)?(?:(?:帮我|替我|再|直接)\s*){0,2}/u
const destination = /^(?:(?:用|通过)?微信\s*)?(?:(?:在|到|往|向|给|去)\s*)?(?:微信\s*)?/u
const quotedGroup = /^(?:群聊?\s*)?(「[^」]+」|『[^』]+』|“[^”]+”|‘[^’]+’|"[^"]+"|'[^']+')(?:群聊?)?$/u
const everyone = /^(?:所有人|全体成员|全员)$/u
const quotes = /“[^”]*”|‘[^’]*’|「[^」]*」|『[^』]*』|"[^"]*"|'[^']*'|`[^`]*`/gu
const drafting = /草稿|拟稿|起草|示例|预览|(?:先|只|仅|帮我)(?:拟|写|准备|生成)|(?:给|让|供)我(?:先)?(?:看|过目|审|确认)/u
const preview = /看(?:看|一下|下)?(?:文案|原文|内容|效果)|(?:先|我想)看(?:看|一下|下)?$/u
const pending = /(?:等|待)我|(?:没|未)(?:有|经过?|征得)?我的?(?:同意|确认|批准)|(?:同意|确认|批准)(?:之?后|完)?再发/u
const cancel = /算了|(?:取消|撤销|作废|停一?下)(?:吧|了|发|提醒|通知|这条|$)/u
const doNotSend = /(?:别|不(?:要|用|必|需要|许)?|无需|禁止)\s*(?:再|真的?|实际|直接)?(?:发送|发(?:$|出去|了|吧|给|群|消息|这|那|到)|[@＠]|艾特|提醒|通知)/u
const question = /[?？]|什么|怎么|如何|是否|能否|能不能|会不会|[吗呢]$/u

// A later instruction can withdraw the request. Quoted message text is not an
// instruction, and an explicit question for the recipient isn't a help request.
function requestsDelivery(body: string) {
  const clauses = body.split(/[，,。；;！!\r\n]/u).map(part => part.trim()).filter(Boolean)
  return clauses.length > 0 && clauses.every(part => {
    if (drafting.test(part) || preview.test(part) || pending.test(part) || cancel.test(part) || doNotSend.test(part)) return false
    return !question.test(part) || /^(?:问|询问|(?:告诉|提醒|通知)(?:他|她|大家|全体))/u.test(part)
  })
}

// Spaces can belong to names in any script. Only split before a recognizable
// instruction or time clause, and check for competing longer names in the group.
const messageStart = /\s+(?=提醒|通知|告诉|转告|询问|问|请|麻烦|[今明][天早晚]|后天|(?:本|下)?(?:周|星期)[一二三四五六日天]|[上中下]午|晚上|\d{1,2}[点时])/u
const anotherMember = /^([^，,：:。!！?？;；\r\n@＠、「」“”‘’『』"']+?)(?:(?:[，,、和及与]\s*)?(?:[@＠]|艾特(?:一下)?)|、)\s*/u

// In an unquoted address, 微信 can start a title and 里/中/内 can end one.
// Every possible title contains the first (shortest) scoped search term.
function groupNames(before: string, prefix: string, keyword: string) {
  const names = new Set([keyword, before.slice(prefix.length).trim()])
  for (const { index } of prefix.matchAll(/微信|[在到往向给去]/gu)) {
    const title = before.slice(index)
    names.add(title)
    names.add(title.replace(/[里中内]$/u, '').trimEnd())
  }
  return [...names]
}

/** Only the opening address in a live desktop message can request a notification.
 * Undefined is ordinary prose. Null is an unresolved request, never a plain send. */
export function requestedMention(input: string): GroupMention | null | undefined {
  const request = input.trim().normalize().replace(opening, '')
  const at = /[@＠]|艾特(?:一下)?/u.exec(request)
  if (!at) return
  if (at.index === 0) return null
  const before = request.slice(0, at.index).trimEnd().replace(/[，,]$/u, '').trimEnd()
  const prefix = destination.exec(before)![0]
  const address = before.slice(prefix.length).replace(/[里中内]$/u, '').trim()
  const quoted = quotedGroup.exec(address)?.[1].slice(1, -1)
  // Don't interpret text after a body delimiter or inside a quote as a directive.
  if (!quoted && /[\r\n，,。；;：:！!？?「」“”‘’『』"'《》`]/u.test(address)) return
  if (!prefix && !quoted && !/[群组]$/u.test(address)) return
  const group = (quoted ?? address).trim()
  let rest = request.slice(at.index + at[0].length).trimStart()
  if ((/[\w.-]$/u.test(before) && /^[\w-]+(?:\.[\w-]+)+\b/u.test(rest)) ||
      /(?:原文|转发|内容|发消息|文字|不要|别|不用)$/u.test(group)) return
  // Only a contiguous address list belongs to this instruction. A later @ in
  // the body or a quote must not authorize an additional notification.
  const preceding: string[] = []
  for (;;) {
    const next = anotherMember.exec(rest)
    if (!next) break
    const name = next[1].trim()
    if (!name || everyone.test(name) || messageStart.test(name)) return null
    preceding.push(name)
    rest = rest.slice(next[0].length)
  }
  const nameSlot = rest.split(/[，,：:。!！?？;；\r\n]/u, 1)[0].trim()
  const name = nameSlot.split(messageStart, 1)[0]
  if (!group || /^(?:这个|那个|该|刚才的)?群(?:聊)?$/u.test(group) || !name || /[@＠、]/u.test(name)) return null
  const body = rest.slice(name.length).replace(/^[，,：:\s]+/u, '').replace(quotes, '…')
  if (!requestsDelivery(body) || /(?:^|[\s，,、和及与或])(?:[@＠]|艾特)/u.test(body)) return null
  const groups = quoted ? [group] : groupNames(before, prefix, group)
  if (everyone.test(name)) return preceding.length ? null : { groups }
  return { groups, member: name, preceding: preceding.length ? preceding : undefined,
    nameSlot: name === nameSlot ? undefined : nameSlot }
}

// Only an independently addressed follow-up can be ordinary text while the
// opening reminder is outstanding. Never use a quote or a second @ as a grant.
export function separateRecipients(input: string, mention: GroupMention) {
  const names = new Set<string>()
  const clauses = input.normalize().replace(quotes, '…').split(/[，,。；;！!\r\n]/u)
  for (const clause of clauses.slice(1)) {
    const address = /^\s*(?:再|另(?:外)?|同时|然后|接着|还|并)\s*(?:再)?(?:用微信)?(?:发(?:送)?给|给|回复|告诉|转告|通知)\s*(.+)$/u.exec(clause)
    if (!address) continue
    const name = address[1].split(/发(?:送)?(?:一条|消息|个|[：:…])|[：:…]/u, 1)[0].trim()
    if (name && !/[@＠]|艾特|备注/u.test(name) && !mention.groups.includes(name)) names.add(name)
  }
  return names.size ? names : undefined
}

type Origin = { owner: AbortSignal; cwd: string; session?: WechatSession }
type Clarification = {
  owner: AbortSignal; cwd: string; login: string; next: number; group: string; room: string; name: string
}
const nickname = /^(?:完整的?)?群(?:内)?(?:昵称|名片)\s*(?:是|为|叫|[:：])\s*/u
const disambiguator = /^[ ._·（(【｜—-][\p{L}\p{N} ._·（）()【】｜—-]+$/u
const proceed = /^(?:就|请)?(?:按|照)?(?:刚才|之前|原来|上面)?的?(?:内容|原话|那条)?(?:发|发送)(?:给他|给她)?$/u

/** Remember a verified destination, never the text or a permission to send.
 * Only the adjacent live owner turn may supply one precise group nickname. */
export function mentionTurns() {
  const pending = new WeakMap<Agent, Clarification>()
  return {
    complete(agent: Agent, turn: Origin & { number: number; mention?: GroupMention | null }) {
      const { owner, cwd, session, number, mention } = turn
      if (!session || !mention?.unresolvedRoom || !mention.member || mention.boundRoom) return
      pending.set(agent, { owner, cwd, login: session.revision, next: number + 1,
        ...mention.unresolvedRoom, name: mention.member })
    },
    claim(agent: Agent, grant: Origin, turn: number, text: string) {
      const saved = pending.get(agent)
      pending.delete(agent)
      if (!saved || saved.next !== turn || saved.owner !== grant.owner || saved.cwd !== grant.cwd ||
          saved.login !== grant.session?.revision) return nickname.test(text) ? null : requestedMention(text)
      const input = text.trim().normalize().replace(/[。！!]$/u, '')
      const [name, suffix, extra] = input.replace(nickname, '').replace(/^[@＠]\s*/u, '').split(/[，,。\r\n]/u, 3)
      const member = name.trim()
      const short = member.startsWith(saved.name) && disambiguator.test(member.slice(saved.name.length))
      if (!short && !nickname.test(input)) {
        if (/^(?:继续|确认|取消|算了|就这样|别发|不要发|发吧|好的?)$/u.test(input)) return null
        return requestedMention(text)
      }
      if (!member || everyone.test(member) || /[@＠、]/u.test(member) || extra !== undefined ||
          (suffix && !proceed.test(suffix.trim()))) return null
      return { groups: [saved.group], member, boundRoom: saved.room }
    },
  }
}
