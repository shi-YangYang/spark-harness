import type { DatabaseSync } from 'node:sqlite'
import { TeamError, accessChanged, type Friend, type PendingMessage } from '../shared/team.ts'

type Grant = { revision: number; through: number }
type StoredGrant = Grant & { peer: string; friendshipId: string; claimedThrough: number }

function matches(friend: Friend, grant: Grant) {
  const access = friend.agentAccess
  return access?.allowed && access.onThisDevice && access.revision === grant.revision && access.through === grant.through
}

/** Local consent is never derived from a relay flag, old local_grants or a pending message. */
export class TaskGrants {
  readonly #db: DatabaseSync
  readonly #relay: string
  readonly #owner: string
  readonly #workspace = process.cwd()
  readonly #records = new Map<string, StoredGrant>()
  readonly #cleanup = new Set<string>()

  constructor(db: DatabaseSync, relay: string, owner: string) {
    this.#db = db
    this.#relay = relay
    this.#owner = owner
    db.exec(`
      CREATE TABLE IF NOT EXISTS local_task_grants (
        relay TEXT NOT NULL REFERENCES local_team ON DELETE CASCADE, owner TEXT NOT NULL,
        friendshipId TEXT NOT NULL, peer TEXT NOT NULL, workspace TEXT NOT NULL,
        revision INTEGER NOT NULL CHECK(revision > 0), through INTEGER NOT NULL,
        claimedThrough INTEGER NOT NULL CHECK(claimedThrough >= through),
        PRIMARY KEY (relay, owner, friendshipId)
      ) STRICT;
    `)
    // A changed launch workspace requires fresh consent, even if the relay login is unchanged.
    db.prepare('DELETE FROM local_task_grants WHERE relay = ? AND (owner <> ? OR workspace <> ?)')
      .run(relay, owner, this.#workspace)
    const saved = db.prepare(`
      SELECT friendshipId, peer, through, revision, claimedThrough FROM local_task_grants WHERE relay = ? AND owner = ?
    `).all(relay, owner) as StoredGrant[]
    for (const grant of saved) this.#records.set(grant.friendshipId, grant)
  }

  has(friend: Friend) {
    const grant = this.#records.get(friend.friendshipId)
    return grant?.peer === friend.handle && matches(friend, grant)
  }

  get cleanupFailed() { return this.#cleanup.size > 0 }

  // Retry a failed deletion without ever loading the stale record back into this login.
  stale(friends: Map<string, Friend>) {
    const ids = new Set(this.#cleanup)
    for (const id of this.#records.keys()) {
      const friend = friends.get(id)
      if (!friend || !this.has(friend)) ids.add(id)
    }
    return ids
  }

  enable(friend: Friend, grant: Grant) {
    if (!matches(friend, grant)) throw accessChanged()
    const { friendshipId, handle: peer } = friend
    const { revision, through } = grant
    // Never replace a record: a duplicate enable must not rewind a claim.
    try {
      this.#db.prepare(`
        INSERT INTO local_task_grants (relay, owner, friendshipId, peer, workspace, revision, through, claimedThrough)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(this.#relay, this.#owner, friendshipId, peer, this.#workspace, revision, through, through)
    } catch {
      throw new TeamError(500, 'local_consent_failed', '本机授权未保存，任务不会执行。请检查本机存储，关闭授权后再开启。')
    }
    this.#records.set(friendshipId, { peer, friendshipId, revision, through, claimedThrough: through })
  }

  revoke(friendshipId: string) {
    this.#records.delete(friendshipId)
    try {
      this.#db.prepare('DELETE FROM local_task_grants WHERE relay = ? AND owner = ? AND friendshipId = ?')
        .run(this.#relay, this.#owner, friendshipId)
      this.#cleanup.delete(friendshipId)
      return true
    } catch {
      this.#cleanup.add(friendshipId)
      return false
    }
  }

  // Revoke stale records against the fresh snapshot first. A claimed task may still need its original result delivered.
  authorized({ friendshipId, from, to, taskRevision, id }: PendingMessage) {
    const grant = this.#records.get(friendshipId)
    return !!grant && from === grant.peer && to === this.#owner && taskRevision === grant.revision && id > grant.through
  }

  claimed({ friendshipId, id }: PendingMessage) {
    return id <= (this.#records.get(friendshipId)?.claimedThrough ?? 0)
  }

  // The queue only advances in ascending order. A crash or cancellation cannot roll the cursor back.
  claim(request: PendingMessage) {
    if (!this.authorized(request)) return false
    const { friendshipId, id, taskRevision } = request
    const result = this.#db.prepare(`
      UPDATE local_task_grants SET claimedThrough = ?
      WHERE relay = ? AND owner = ? AND friendshipId = ? AND revision = ? AND workspace = ? AND claimedThrough < ?
    `).run(id, this.#relay, this.#owner, friendshipId, taskRevision, this.#workspace, id)
    if (!result.changes) return false
    this.#records.get(friendshipId)!.claimedThrough = id
    return true
  }
}
