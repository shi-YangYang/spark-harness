import assert from 'node:assert/strict'
import test from 'node:test'
import type { Friend } from '../src/shared/team.ts'
import { trackRequestedGrants } from '../web/src/friends/access.ts'

function peer(canAskRevision: number, canAsk: boolean, outgoing?: 'pending' | 'declined'): Friend {
  return {
    friendshipId: 'original', handle: 'beta', displayName: '小林', last: null, unread: 0,
    accessRequest: { outgoing }, agentAccess: { canAskRevision, canAsk, allowed: false, onThisDevice: false, through: 0, revision: 0 },
  }
}

test('a pending access request can only lead to its exact successor, not a restored or replacement grant', () => {
  const pending = trackRequestedGrants([peer(2, false, 'pending')])
  const granted = peer(3, true)
  const ready = trackRequestedGrants([granted], pending)
  assert.deepEqual(ready?.get('original'), { handle: 'beta', revision: 3 })
  assert.deepEqual(trackRequestedGrants([{ ...granted, displayName: '新昵称' }], ready), ready)
  assert.equal(trackRequestedGrants([granted], pending, 'original'), undefined)
  for (const other of [
    peer(2, false, 'declined'), peer(2, false), peer(4, false), peer(5, true),
    { ...granted, friendshipId: 'new' }, { ...granted, handle: 'beta2' }, { ...granted, accessRequest: undefined },
  ]) {
    assert.equal(trackRequestedGrants([other], pending), undefined)
    assert.equal(trackRequestedGrants([other], ready), undefined)
  }
  assert.equal(trackRequestedGrants([granted], trackRequestedGrants([], ready)), undefined)
})
