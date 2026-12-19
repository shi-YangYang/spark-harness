import { useEffect, useRef, useState } from 'react'
import type { ListedInstaller } from '../../../src/relay/installers.ts'
import type { BundleState } from '../../../src/relay/release-bundle.ts'
import { type AdminAPI, type InstallerPreview, type Preview, previewBundle, previewInstaller } from './api.ts'
import { Badge, FailureNotice, Feedback, PageHeader, size, useAction, useData } from './controls.tsx'
import { Confirm } from './dialogs.tsx'
import { Icon } from './icons.tsx'

const platforms = { 'darwin-arm64': 'macOS Apple Silicon', 'win32-x64': 'Windows x64', android: 'Android' }
type Panel = 'installer' | 'bundle'

function Installers({ installers, blocked, withdraw }: {
  installers: ListedInstaller[]; blocked: boolean; withdraw(item: ListedInstaller): void
}) {
  return <div className="installer-list">
    {Object.entries(platforms).map(([target, platform]) => {
      const item = installers.find(entry => entry.target === target)
      return <div className="installer" key={target}>
        <div>
          <strong>{platform}</strong>
          <small>{item ? item.version + ' · ' + size(item.size) : '暂无安装包'}</small>
        </div>
        {item && <div className="buttons">
          {item.source === 'upload' && <button className="plain danger" aria-label={'撤回 ' + platform + ' 安装包'}
            disabled={blocked} onClick={() => withdraw(item)}>撤回</button>}
          <a href={item.url} download={item.name} aria-label={'下载 ' + platform + ' 安装包'}>
            <Icon name="download" size={17} />下载
          </a>
        </div>}
      </div>
    })}
  </div>
}

export function ReleaseBundle({ api, seed, history, publishing }: {
  api: AdminAPI; seed?: BundleState; history(): void; publishing(value: boolean): void
}) {
  const { data, setData, loading, refresh, error } = useData(api.bundle, {}, seed)
  const action = useAction()
  const [panel, setPanel] = useState<Panel>('bundle')
  const [selection, setSelection] = useState<Preview | InstallerPreview>()
  const [withdrawal, setWithdrawal] = useState<ListedInstaller>()
  const [notice, setNotice] = useState('')
  const installer = useRef<HTMLInputElement>(null)
  const bundle = useRef<HTMLInputElement>(null)
  const picker = panel === 'installer' ? installer : bundle
  const upload = useRef<AbortController | null>(null)
  useEffect(() => () => upload.current?.abort(), [])
  useEffect(() => { if (notice) picker.current?.focus() }, [notice, picker])

  function reset() {
    action.clear()
    setSelection(undefined)
    setNotice('')
  }
  function reload() {
    reset()
    refresh()
  }
  function choose(target: Panel, input: HTMLInputElement) {
    const file = input.files?.[0]
    input.value = ''
    if (!data || !file) return
    void action.run('正在读取文件…', async () => {
      reset()
      setPanel(target)
      setSelection(target === 'installer' ? previewInstaller(file, data) : await previewBundle(file, data))
    })
  }
  function remove() {
    reset()
    picker.current?.focus()
  }
  function publish() {
    if (!selection || !data) return
    const direct = 'target' in selection
    void action.run(direct ? '正在上传安装包…' : '正在上传更新包…', async () => {
      publishing(true)
      upload.current = new AbortController()
      try {
        const next = direct
          ? await api.publishInstaller(data.revision, selection, upload.current.signal)
          : await api.publishBundle(data.revision, selection.file, upload.current.signal)
        setData(next)
        setSelection(undefined)
        setNotice(direct ? platforms[selection.target] + ' ' + selection.version + ' 已发布到下载页'
          : next.installers.some(item => item.target !== 'android' && item.source === 'upload')
            ? '在线更新已发布，下载页保留了较新的桌面安装包'
            : selection.version + ' 已发布，桌面安装包和在线更新已同步')
      } finally {
        upload.current = null
        publishing(false)
      }
    })
  }
  function withdraw() {
    if (!data || !withdrawal) return
    const { target, version } = withdrawal
    setWithdrawal(undefined)
    reset()
    setPanel('installer')
    void action.run('正在撤回安装包…', async () => {
      publishing(true)
      try {
        setData(await api.withdrawInstaller(data.revision, target, version))
        setNotice('已撤回 ' + platforms[target] + ' ' + version + ' 安装包')
      } finally { publishing(false) }
    })
  }

  // An interrupted write may already have committed. Require a fresh snapshot before offering any action.
  const preview = selection && 'notes' in selection ? selection : undefined
  const stale = action.error?.stale
  const feedback = <>
    <FailureNotice error={action.error} reload={reload} />
    {action.busy && <div className="transfer" role="status">
      {action.busy}<progress aria-label={action.busy} />
    </div>}
    {selection && <div className="buttons">
      {action.busy && <button onClick={() => upload.current?.abort()}>取消上传</button>}
      <button className="primary" disabled={action.blocked} onClick={publish}>
        {panel === 'installer' ? '确认发布安装包' : '确认发布'}
      </button>
    </div>}
  </>
  return <>
    <PageHeader title="版本管理" reload={reload} loading={loading || !!action.busy}>
      <a className="download-page" href="/download/" target="_blank" rel="noopener noreferrer">
        打开下载页<Icon name="external" size={16} />
      </a>
    </PageHeader>
    <Feedback error={error ?? (stale ? action.error : undefined)} notice={notice} reload={reload} />
    {loading && <p role="status">正在读取版本…</p>}
    {!loading && !error && !stale && data && <>
      <section className="panel bundle-panel" aria-labelledby="installers">
        <div className="line installer-header">
          <div>
            <h2 id="installers">新版本安装包</h2>
            <small>单独上传 .dmg、.exe 或 .apk，只更新对应平台的下载</small>
          </div>
          <label className="picker installer-picker">
            <input ref={installer} type="file" aria-label="选择安装包" accept=".dmg,.exe,.apk"
              disabled={action.blocked} onChange={event => choose('installer', event.currentTarget)} />
            <Icon name="upload" size={17} />选择安装包
          </label>
        </div>
        <Installers installers={data.installers} blocked={action.blocked || !!selection} withdraw={setWithdrawal} />
        {selection && 'target' in selection && <div className="line preview">
          <div>
            <strong>{platforms[selection.target]} · {selection.version}</strong>
            <small>{selection.file.name} · {size(selection.file.size)}</small>
          </div>
          <button className="plain" disabled={action.blocked} onClick={remove}>移除安装包</button>
        </div>}
        {panel === 'installer' && feedback}
      </section>
      <section className="panel bundle-panel" aria-labelledby="updates">
        <div className="line">
          <h2 id="updates">在线更新</h2>
          {data.workbench && <Badge tone="active">当前版本 {data.workbench.version}</Badge>}
        </div>
        <label className="picker">
          <input ref={bundle} type="file" aria-label="选择更新包" accept=".spark"
            disabled={action.blocked} onChange={event => choose('bundle', event.currentTarget)} />
          <Icon name={preview ? 'package' : 'upload'} size={25} />
          <strong>{preview ? preview.file.name : '选择更新包'}</strong>
          <small>{preview ? size(preview.size) + ' · 点击重新选择'
            : '选择 .spark，同步更新工作台和桌面安装包，不含 Android'}</small>
        </label>
        {preview && <>
          <div className="line preview">
            <strong>{preview.version}</strong><Badge tone="draft">待发布</Badge>
            <button className="plain" disabled={action.blocked} onClick={remove}>移除</button>
          </div>
          <p className="multiline">{preview.notes}</p>
        </>}
        {panel === 'bundle' && feedback}
      </section>
    </>}
    <button className="plain bundle-history" disabled={!!action.busy} onClick={history}>
      <Icon name="clock" size={16} />历史版本管理<Icon name="right" size={15} />
    </button>
    {withdrawal && <Confirm title="撤回安装包？" danger label="确认撤回" cancel={() => setWithdrawal(undefined)}
      description={platforms[withdrawal.target] + ' ' + withdrawal.version + ' 将停止下载，在线更新不受影响。'}
      confirm={withdraw} />}
  </>
}
