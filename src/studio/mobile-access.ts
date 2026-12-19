import { createHash } from 'node:crypto'
import { realpathSync, statSync } from 'node:fs'
import { basename } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import type { Context } from '@deepseek-ai/cordis'
import type { SessionHeader, SessionId } from '@deepseek-ai/dsh-session'
import type { Workspace } from '@deepseek-ai/dsh-workspace'
import { programBoundary } from '../program-paths.ts'
import { transaction } from '../shared/database.ts'
import type { MobileResult } from '../shared/mobile.ts'

type ErrorCode = Extract<MobileResult, { action: 'error' }>['code']
export class MobileFailure extends Error {
  readonly code: ErrorCode
  constructor(code: ErrorCode) {
    super(code)
    this.code = code
  }
}

export const reference = (...parts: string[]) => createHash('sha256').update(JSON.stringify(parts)).digest('base64url')
export const label = (value: string, fallback: string) =>
  value.replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim().slice(0, 160).toWellFormed() || fallback

function localRoot(header: SessionHeader) {
  // A seeded fork can include an inherited peer log without a parent ID.
  return !header.origin && !header.parentSession && !header.delegationDepth && !header.isSeeded
}

export type MobileTarget = { workspaceId: string; sessionId: string }

/** Keep owner tags separate from the desktop's registry and session logs.
 * Never adopt an unknown session on a phone request, or overwrite a prior
 * owner's tag when another account signs into the same desktop profile. */
export function mobileAccess(ctx: Context, db: DatabaseSync, relay: string, isPeer: (id: string) => boolean) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS local_mobile_sessions (
      sessionId TEXT PRIMARY KEY, createdAt INTEGER NOT NULL, relay TEXT NOT NULL, owner TEXT NOT NULL
    ) STRICT;
  `)
  const tag = db.prepare('INSERT OR IGNORE INTO local_mobile_sessions (sessionId, createdAt, relay, owner) VALUES (?, ?, ?, ?)')
  const mine = db.prepare(`
    SELECT 1 FROM local_mobile_sessions AS s
    WHERE s.sessionId = ? AND s.createdAt = ? AND s.relay = ? AND s.owner = ?
    AND NOT EXISTS (SELECT 1 FROM local_friend_threads AS f
                    WHERE f.sessionId = s.sessionId AND (f.owner != s.owner OR f.relay != s.relay))
  `)
  const protectedPath = programBoundary()
  let owner: string | undefined

  function remember(header: SessionHeader, user: string) {
    if (localRoot(header) && !isPeer(header.id)) tag.run(header.id, header.createdAt, relay, user)
  }

  ctx.on('session/created', session => {
    if (owner) remember(session.header, owner)
  }, { global: true })

  function bind(user: string) {
    // Include existing local conversations at verified desktop login, even if
    // the owner has temporarily disabled connections. No content is copied.
    transaction(db, () => {
      for (const workspace of ctx.workspaceRegistry.list()) {
        for (const header of workspace.getSessionHeaders()) remember(header, user)
      }
    })
    owner = user
  }

  function usable(workspace: Workspace) {
    try {
      return realpathSync.native(workspace.path) === workspace.path &&
        statSync(workspace.path).isDirectory() && !protectedPath(workspace.path, process.cwd())
    } catch { return false }
  }

  function scope(user: string, signal: AbortSignal) {
    function check() {
      signal.throwIfAborted()
      if (owner !== user) throw new MobileFailure('denied')
    }

    function workspace(workspaceId: string) {
      check()
      const result = ctx.workspaceRegistry.list().find(w => reference('workspace', w.id) === workspaceId)
      if (!result || !usable(result)) throw new MobileFailure('not_found')
      return result
    }

    function owns(w: Workspace, header: SessionHeader) {
      if (!localRoot(header) || header.cwd !== w.path || isPeer(header.id) ||
          !mine.get(header.id, header.createdAt, relay, user)) return false
      const live = ctx.sessions.get(header.id)
      return !live || (!ctx.workingDirectory.host(live) && ctx.workingDirectory.get(live) === w.path &&
        !live.inheritedEventCount && live.header.createdAt === header.createdAt)
    }

    function session(target: MobileTarget) {
      const w = workspace(target.workspaceId)
      const header = w.getSessionHeaders().find(h => reference('session', h.id) === target.sessionId)
      if (!header || !owns(w, header)) throw new MobileFailure('not_found')
      return header
    }

    // A local signal is only a hint. Resolve the same live, registered and
    // owned root used by history again before releasing a reference.
    function target(id: SessionId): MobileTarget | undefined {
      check()
      const live = ctx.sessions.get(id)
      for (const w of ctx.workspaceRegistry.list()) {
        if (live && live.header.cwd !== w.path) continue
        const header = w.getSessionHeaders().find(h => h.id === id)
        if (header && owns(w, header) && usable(w)) {
          return { workspaceId: reference('workspace', w.id), sessionId: reference('session', id) }
        }
      }
    }

    function workspaces() {
      check()
      return ctx.workspaceRegistry.list().filter(usable).map(w => ({
        id: reference('workspace', w.id),
        name: label(basename(w.title || w.path), '工作区'),
        current: w.path === process.cwd(),
      }))
    }

    return { check, workspace, session, owns, workspaces, target }
  }
  return { bind, unbind: () => { owner = undefined }, scope }
}

export type MobileScope = ReturnType<ReturnType<typeof mobileAccess>['scope']>
