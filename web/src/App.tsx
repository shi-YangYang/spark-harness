import { lazy, Suspense, useEffect, useState } from 'react'
import { Bot } from 'lucide-react'
import type { StudioState } from '../../src/shared/studio.ts'
import type { Friend } from '../../src/shared/team.ts'
import { useStudio } from './api.ts'
import { Contacts } from './Contacts.tsx'
import { Settings } from './Settings.tsx'
import { Header, Sidebar, type View } from './navigation.tsx'
import { Button, FeedbackProvider, Modal, Spinner } from './ui.tsx'
import { newDraft, type Draft } from './chat/Composer.tsx'
import { ChatSettings } from './chat/ChatSettings.tsx'
import { FriendChat } from './chat/FriendChat.tsx'
import { Personal } from './chat/Personal.tsx'

const Usage = lazy(() => import('./usage/Usage.tsx'))
const title = { personal: '个人助手', contacts: '通讯录', settings: '设置', usage: '用量', friend: '好友消息' }

function Workbench({ state, error }: { state: StudioState; error: string }) {
  const [route, setRoute] = useState<View>({ page: 'personal', id: state.active?.sessionId })
  const [drawer, setDrawer] = useState(false)
  const [drafts, setDrafts] = useState<Map<string, Draft>>(new Map())
  const { team, sessions } = state
  const friend = route.page === 'friend' ? team.snapshot?.friends.find(f => f.friendshipId === route.id) : undefined
  const view: View = route.page === 'friend' && !friend ? { page: 'contacts' } : route
  const session = view.page === 'personal' ? sessions.find(s => s.id === view.id) : undefined
  const personal = view.page === 'personal'
  const key = view.page === 'friend' ? 'friend/' + view.id : 'personal/' + (personal ? view.id ?? '' : '')
  const badge = !!team.snapshot && (!!team.snapshot.incoming.length || team.snapshot.friends.some(f => f.unread))
  const auto = !!friend && team.auto.includes(friend.friendshipId)
  const alert = error || team.error

  useEffect(() => {
    // Drafts belong to one running browser tab and one authenticated team account.
    setDrafts(previous => new Map([...previous].filter(([id]) => !id.startsWith('friend/'))))
  }, [team.user?.handle])

  function go(next: View) {
    setDrawer(false)
    setRoute(next)
  }
  function saveDraft(id: string, draft: Draft) {
    setDrafts(previous => new Map(previous).set(id, draft))
  }
  function share(target: Friend, text: string) {
    const id = 'friend/' + target.friendshipId
    if (drafts.get(id)?.text && !window.confirm('覆盖与 @' + target.handle + ' 的未发送草稿？')) return
    saveDraft(id, newDraft(text, 'ask'))
    go({ page: 'friend', id: target.friendshipId })
  }
  const edit = { draft: drafts.get(key) ?? newDraft(), update: (next: Draft) => saveDraft(key, next) }
  const navigation = { view, state, go }

  return <div className="workbench">
    <Sidebar {...navigation} />
    {drawer && <Modal title="对话导航" drawer onClose={() => setDrawer(false)}>
      <Sidebar {...navigation} close={() => setDrawer(false)} />
    </Modal>}
    <main className="workspace">
      <Header title={friend?.displayName ?? session?.title ?? title[view.page]} friend={friend}
        open={() => setDrawer(true)} badge={badge}
        workspace={personal ? session?.workspace ?? state.preferences.workspace : undefined}
        settings={() => go({ page: 'settings' })}>
        {auto && <span className="flex auto-flag"><Bot />自动答复</span>}
        {friend && <ChatSettings key={friend.friendshipId} friend={friend} enabled={auto} />}
      </Header>
      {alert && <div className="connection" role="alert">{alert}
        {error ? <button onClick={() => location.reload()}>重新加载</button> :
          team.status === 'expired' && view.page !== 'contacts' && <button onClick={() => go({ page: 'contacts' })}>重新登录</button>}
      </div>}
      {personal && <Personal key={key} {...edit} state={state} id={view.id} go={go} share={share} />}
      {friend && <FriendChat key={key} {...edit} friend={friend} team={team} />}
      {view.page === 'contacts' && <Contacts go={go} team={team} />}
      {view.page === 'settings' && <Settings state={state} />}
      {view.page === 'usage' && <Suspense fallback={<div className="starting"><Spinner /></div>}>
        <Usage busy={!!state.active || !!team.answering.length} />
      </Suspense>}
    </main>
  </div>
}

export function App() {
  const { state, error, refresh } = useStudio()
  if (!state) return <div className="starting">
    <img src="/spark.svg" alt="spark-harness" width={44} height={44} />
    {error ? <><p role="alert">{error}</p><Button onClick={() => location.reload()}>重新加载</Button></> : <Spinner />}
  </div>
  return <FeedbackProvider refresh={refresh}>
    <Workbench state={state} error={error} />
  </FeedbackProvider>
}
