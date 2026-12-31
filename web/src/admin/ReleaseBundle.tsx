import { type Ref, useEffect, useRef, useState } from 'react'
import type { ListedInstaller } from '../../../src/relay/installers.ts'
import type { BundleState } from '../../../src/relay/release-bundle.ts'
import { type AdminAPI, type InstallerPreview, type Preview, previewBundle, previewInstaller } from './api.ts'
import {
  Badge, FailureNotice, Feedback, PageHeader, size, UploadProgress, useAction, useData, useDropFiles, useFilePreview, useUpload,
} from './controls.tsx'
import { Confirm } from './dialogs.tsx'
import { Icon } from './icons.tsx'

const platforms = { 'darwin-arm64': 'macOS Apple Silicon', 'win32-x64': 'Windows x64', android: 'Android' }
type Panel = 'installer' | 'bundle'
type Selection = Preview | InstallerPreview
const pickers = {
  installer: { label: '选择安装包', accept: '.dmg,.exe,.apk', hint: '.dmg、.exe 或 .apk' },
  bundle: { label: '选择更新包', accept: '.spark', hint: '合并包 .spark' },
}

function Picker({ panel, input, disabled, choose }: {
  panel: Panel; input: Ref<HTMLInputElement>; disabled: boolean; choose(panel: Panel, files: FileList | null): void
}) {
  const { label, accept, hint } = pickers[panel]
  return <label className="picker release-picker">
    <input ref={input} type="file" aria-label={label} accept={accept} disabled={disabled} onChange={event => {
      choose(panel, event.currentTarget.files)
      event.currentTarget.value = ''
    }} />
    <Icon name="upload" size={19} /><strong>{label}</strong>
    <small><span className="drop-cue">或拖入 </span>{hint}</small>
  </label>
}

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

function Pending({ selection, installers, upload, remove, publish }: {
  selection: Selection; installers: ListedInstaller[]; upload: ReturnType<typeof useUpload>; remove(): void; publish(): void
}) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    ref.current?.focus({ preventScroll: true })
    ref.current?.scrollIntoView({ block: 'nearest' })
  }, [selection])
  const direct = 'target' in selection
  const busy = upload.percent !== undefined
  const newer = !direct && installers.some(item => item.source === 'upload' && item.target !== 'android' &&
    item.version.localeCompare(selection.version, 'en', { numeric: true }) > 0)
  const destination = direct ? platforms[selection.target] : 'macOS 和 Windows'
  return <div className="pending" ref={ref} tabIndex={-1} role="group"
    aria-label={'待发布：' + destination + ' ' + selection.version}>
    <div className="line">
      <strong>{destination} · {selection.version}</strong>{!busy && <Badge tone="draft">待发布</Badge>}
    </div>
    <small><bdi>{selection.file.name}</bdi> · {size(selection.file.size)}</small>
    {!direct && <p className="multiline" tabIndex={0}>{selection.notes}</p>}
    {upload.percent !== undefined && <UploadProgress percent={upload.percent} />}
    <div className="line pending-actions">
      {!busy && <p>{direct ? '只更新此平台的下载，在线更新不变。'
        : newer ? '同步桌面安装包，保留下载页上较新的版本。' : '同时更新 macOS 和 Windows 安装包。'}</p>}
      <div className="buttons">
        {busy ? <button onClick={upload.cancel}>取消上传</button> :
          <button className="plain" onClick={remove}>{direct ? '移除安装包' : '移除'}</button>}
        <button className="primary" disabled={busy} onClick={publish}>{direct ? '确认发布安装包' : '确认发布'}</button>
      </div>
    </div>
  </div>
}

export function ReleaseBundle({ api, seed, history, publishing }: {
  api: AdminAPI; seed?: BundleState; history(): void; publishing(value: boolean): void
}) {
  const { data, setData, loading, refresh, error } = useData(api.bundle, {}, { seed })
  const action = useAction()
  const file = useFilePreview<Selection>()
  const [panel, setPanel] = useState<Panel>('bundle')
  const [withdrawal, setWithdrawal] = useState<ListedInstaller>()
  const [notice, setNotice] = useState('')
  const installer = useRef<HTMLInputElement>(null)
  const bundle = useRef<HTMLInputElement>(null)
  const picker = panel === 'installer' ? installer : bundle
  const upload = useUpload()
  useEffect(() => { if (notice) picker.current?.focus() }, [notice, picker])

  function reset(message?: string) {
    action.clear()
    file.clear(message)
    setNotice('')
  }
  function reload() {
    reset()
    refresh()
  }
  const blocked = !data || loading || !!error || action.blocked || !!withdrawal
  function choose(target: Panel, source: FileList | DataTransfer | null) {
    if (!data || blocked) return
    action.clear()
    setPanel(target)
    setNotice('')
    void file.read(source, item => target === 'installer' ? previewInstaller(item, data) : previewBundle(item, data))
  }
  const dragging = useDropFiles(blocked ? undefined : (transfer, zone) => {
    if (!zone) { reset('请将文件拖到安装包或在线更新区域'); return }
    // Both cards accept a drop. Browse controls keep their explicit type restrictions.
    const name = transfer.files[0]?.name ?? ''
    const target = /\.spark$/i.test(name) ? 'bundle' : /\.(dmg|exe|apk)$/i.test(name) ? 'installer' : undefined
    const fallback = zone === 'installer' ? 'installer' : 'bundle'
    if (!target && transfer.files.length === 1) {
      setPanel(fallback)
      reset('请拖入一个 .dmg、.exe、.apk 安装包或 .spark 更新包，不支持文件夹')
      return
    }
    choose(target ?? fallback, transfer)
  })
  function remove() {
    reset()
    picker.current?.focus()
  }
  function publish() {
    const { selection } = file
    if (blocked || !data || !selection || !file.current()) return
    const direct = 'target' in selection
    void action.run(direct ? '正在上传安装包…' : '正在上传更新包…', async () => {
      publishing(true)
      try {
        const next = await upload.send(events => direct
          ? api.publishInstaller(data.revision, selection, events)
          : api.publishBundle(data.revision, selection.file, events))
        setData(next)
        setNotice(direct ? platforms[selection.target] + ' ' + selection.version + ' 已发布到下载页'
          : next.installers.some(item => item.target !== 'android' && item.source === 'upload')
            ? '在线更新已发布，下载页保留了较新的桌面安装包'
            : selection.version + ' 已发布，桌面安装包和在线更新已同步')
      } finally {
        file.clear()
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
  const stale = action.error?.stale
  const status = file.reading ? '正在读取文件…' : !file.selection && action.busy
  const feedback = <>
    <FailureNotice error={action.error ?? file.error} reload={reload} />
    {status && <small role="status">{status}</small>}
    {data && file.selection && <Pending selection={file.selection} installers={data.installers} upload={upload}
      publish={publish} remove={remove} />}
  </>
  // A withdrawal or a separate download can leave a floor without a shared live version.
  const live = data?.installers.filter(item => item.source === 'update')
  const version = live?.length === 2 && live[0].version === live[1].version ? live[0].version : undefined
  const panelClass = 'panel bundle-panel' + (dragging ? ' dragging' : '')
  return <>
    <PageHeader title="版本管理" reload={reload} loading={loading || !!action.busy}>
      <button className="bundle-history" aria-label="历史版本管理" disabled={!!action.busy} onClick={history}>
        <Icon name="clock" size={16} />历史版本
      </button>
      <a className="download-page" aria-label="打开下载页" href="/download/" target="_blank" rel="noopener noreferrer">
        下载页<Icon name="external" size={16} />
      </a>
    </PageHeader>
    <Feedback error={error ?? (stale ? action.error : undefined)} notice={notice} reload={reload} />
    {loading && <p role="status">正在读取版本…</p>}
    {!loading && !error && !stale && data && <>
      <section className={panelClass} data-drop="installer" aria-labelledby="installers">
        <div className="line">
          <h2 id="installers">新版本安装包</h2>
          <small>按平台发布，在线更新不变</small>
        </div>
        <Picker panel="installer" input={installer} disabled={blocked} choose={choose} />
        {panel === 'installer' && feedback}
        <Installers installers={data.installers} blocked={blocked || !!file.selection || !!file.reading} withdraw={setWithdrawal} />
      </section>
      <section className={panelClass} data-drop="bundle" aria-labelledby="updates">
        <div className="line">
          <h2 id="updates">在线更新</h2>
          {version && <Badge tone="active">当前版本 {version}</Badge>}
          <small>macOS 和 Windows</small>
        </div>
        <Picker panel="bundle" input={bundle} disabled={blocked} choose={choose} />
        {panel === 'bundle' && feedback}
      </section>
    </>}
    {withdrawal && <Confirm title="撤回安装包？" danger label="确认撤回" cancel={() => setWithdrawal(undefined)}
      description={platforms[withdrawal.target] + ' ' + withdrawal.version +
        ' 将停止下载，在线更新不受影响。再次上架需用更高版本。'}
      confirm={withdraw} />}
  </>
}
