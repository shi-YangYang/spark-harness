import { useEffect, useRef, useState } from 'react'
import type { BundleState } from '../../../src/relay/release-bundle.ts'
import { type AdminAPI, type Preview, previewBundle } from './api.ts'
import { Badge, FailureNotice, Feedback, Notice, PageHeader, size, useAction, useData } from './controls.tsx'
import { Icon } from './icons.tsx'

const platforms = { 'darwin-arm64': 'macOS Apple Silicon', 'win32-x64': 'Windows x64' }

function Installers({ installers }: Pick<BundleState, 'installers'>) {
  return <section className="panel bundle-panel" aria-labelledby="installers">
    <h2 id="installers">新版本安装包</h2>
    <div className="installer-list">
      {Object.entries(platforms).map(([target, platform]) => {
        const item = installers.find(entry => entry.target === target)
        return <div className="installer" key={target}>
          <div>
            <strong>{platform}</strong>
            <small>{item ? item.version + ' · ' + size(item.size) : '暂无安装包'}</small>
          </div>
          {item && <a href={item.url} download={item.name} aria-label={'下载 ' + platform + ' 安装包'}>
            <Icon name="download" size={17} />下载
          </a>}
        </div>
      })}
    </div>
  </section>
}

export function ReleaseBundle({ api, seed, history, publishing }: {
  api: AdminAPI; seed?: BundleState; history(): void; publishing(value: boolean): void
}) {
  const { data, setData, loading, refresh, error } = useData(api.bundle, {}, seed)
  const action = useAction()
  const [selection, setSelection] = useState<Preview>()
  const [notice, setNotice] = useState('')
  const picker = useRef<HTMLInputElement>(null)
  const upload = useRef<AbortController | null>(null)
  useEffect(() => () => upload.current?.abort(), [])
  useEffect(() => { if (notice) picker.current?.focus() }, [notice])

  function reset() {
    action.clear()
    setSelection(undefined)
    setNotice('')
  }
  function reload() {
    reset()
    refresh()
  }
  function choose(file: File) {
    if (!data) return
    void action.run('正在读取更新包…', async () => {
      reset()
      setSelection(await previewBundle(file, data))
    })
  }
  function publish() {
    if (!selection || !data) return
    void action.run('正在上传并校验更新包…', async () => {
      publishing(true)
      upload.current = new AbortController()
      try {
        const next = await api.publishBundle(data.revision, selection.file, upload.current.signal)
        setData(next)
        setSelection(undefined)
        setNotice(selection.version + ' 已发布，安装包和在线更新已同步')
      } finally {
        upload.current = null
        publishing(false)
      }
    })
  }

  // An interrupted write may already have committed. Require a fresh snapshot before offering any action.
  const stale = action.error?.stale
  return <>
    <PageHeader title="版本管理" reload={reload} loading={loading || !!action.busy} />
    <Feedback error={error ?? (stale ? action.error : undefined)} notice={notice} reload={reload} />
    {loading && <p role="status">正在读取版本…</p>}
    {!loading && !error && !stale && data && <>
      <Installers installers={data.installers} />
      <section className="panel bundle-panel" aria-labelledby="updates">
        <div className="line">
          <h2 id="updates">在线更新</h2>
          {data.workbench && <Badge tone="active">当前版本 {data.workbench.version}</Badge>}
        </div>
        {!data.configured && <Notice>尚未配置发行公钥，请在中转设置 SPARK_UPDATE_PUBLIC_KEY 后再发布。</Notice>}
        <label className="picker">
          <input ref={picker} type="file" aria-label="选择更新包" accept=".spark"
            disabled={action.blocked || !data.configured} onChange={event => {
              const file = event.target.files?.[0]
              event.target.value = ''
              if (file) choose(file)
            }} />
          <Icon name={selection ? 'package' : 'upload'} size={25} />
          <strong>{selection ? selection.file.name : '选择更新包'}</strong>
          <small>{selection ? size(selection.size) + ' · 点击重新选择'
            : '选择一个 .spark 包，同步发布两平台安装包和在线更新'}</small>
        </label>
        {selection && <>
          <div className="line preview">
            <strong>{selection.version}</strong><Badge tone="draft">待验签</Badge>
            <button className="plain" disabled={action.blocked} onClick={() => {
              reset()
              picker.current?.focus()
            }}>移除</button>
          </div>
          <p className="multiline">{selection.notes}</p>
        </>}
        <FailureNotice error={action.error} reload={reload} />
        {action.busy && <div className="transfer" role="status">
          {action.busy}<progress aria-label={action.busy} />
        </div>}
        {selection && <div className="buttons">
          {action.busy && <button onClick={() => upload.current?.abort()}>取消上传</button>}
          <button className="primary" disabled={action.blocked} onClick={publish}>确认发布</button>
        </div>}
      </section>
    </>}
    <button className="plain bundle-history" disabled={!!action.busy} onClick={history}>
      <Icon name="clock" size={16} />历史版本管理<Icon name="right" size={15} />
    </button>
  </>
}
