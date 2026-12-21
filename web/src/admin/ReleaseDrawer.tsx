import { useEffect, useState } from 'react'
import type { ReleaseDetail, ReleaseItem, ReleaseMetadata, ReleaseState } from '../../../src/relay/releases.ts'
import { AdminError, channelDetails, channelNames, type Preview, preview, type ReleaseAPI, type ReleaseChannel } from './api.ts'
import { Badge, Copy, FailureNotice, Notice, size, time, useAction, useDropFiles, useFilePreview } from './controls.tsx'
import { Confirm, Drawer } from './dialogs.tsx'
import { Icon } from './icons.tsx'

export const statuses = {
  draft: '草稿', active: '分发中', paused: '已暂停', withdrawn: '已撤回', superseded: '已替换',
}
const empty = { title: '', remark: '' }
type Choice = 'replace' | 'remove' | 'publish' | 'withdraw'

function UpdateNotes({ notes, pending }: { notes: string; pending?: boolean }) {
  return <section className="group">
    <h3>{pending ? '更新说明预览' : '更新说明'} <small>用户可见</small></h3>
    <p className="multiline">{notes}</p>
  </section>
}

function Digest({ label, value }: { label: string; value: string | null }) {
  return <div className="digest">
    <dt>{label}{value && <Copy value={value} label={label} />}</dt>
    <dd>{value || '历史版本未记录'}</dd>
  </div>
}

function Details({ item, target }: { item: ReleaseItem; target: ReleaseChannel }) {
  return <>
    <div className="line version-heading">
      <Icon name="package" size={25} /><strong>{item.version}</strong>
      <Badge tone={item.status}>{statuses[item.status]}</Badge>
    </div>
    <UpdateNotes notes={item.notes} />
    <section className="group">
      <h3>管理信息 <small>仅管理员可见</small></h3>
      <dl className="facts">
        <div><dt>内部标题</dt><dd>{item.title || '未填写'}</dd></div>
        <div><dt>内部备注</dt><dd className="multiline">{item.remark || '未填写'}</dd></div>
      </dl>
    </section>
    <section className="group">
      <h3>更新包信息</h3>
      <dl className="facts">
        <div><dt>文件大小</dt><dd>{size(item.size)}</dd></div>
        <div><dt>{item.publishedAt ? '发布时间' : '创建时间'}</dt><dd>{time(item.createdAt)}</dd></div>
        {item.withdrawnAt && <div><dt>撤回时间</dt><dd>{time(item.withdrawnAt)}</dd></div>}
        <div><dt>更新时间</dt><dd>{time(item.updatedAt)}</dd></div>
      </dl>
      <details className="identifiers">
        <summary>版本标识与校验信息</summary>
        <dl className="facts">
          <Digest label="内容 SHA-256" value={item.sha256} />
          {target === 'workbench' && <Digest label="运行时指纹" value={item.runtime} />}
          <Digest label="版本 ID" value={item.id} />
        </dl>
      </details>
    </section>
  </>
}

function Editor({ state, item, fields, selection, update, choose, disabled, dragging, invalid }: {
  state: ReleaseState; item?: ReleaseItem; fields: ReleaseMetadata; selection?: Preview
  update(fields: ReleaseMetadata): void; choose(files?: FileList | null): void; disabled: boolean; dragging: boolean; invalid: boolean
}) {
  const canReplace = !item || item.status === 'draft'
  return <>
    {canReplace && <section data-drop="draft" className={'group upload' + (dragging ? ' dragging' : '')}>
      <h3>{item ? '替换更新包' : '更新包'}<small>{item ? '选填 · ' : ''}单通道 .spark 文件</small></h3>
      <label className="picker">
        <input type="file" aria-label="选择更新包" accept=".spark" disabled={disabled} onChange={event => {
          choose(event.currentTarget.files)
          event.currentTarget.value = ''
        }} />
        <Icon name={selection ? 'package' : 'upload'} size={25} />
        <strong>{selection ? selection.file.name : '选择或拖入更新包'}</strong>
        <small>{selection ? size(selection.size) + ' · 点击重新选择'
          : '最大 ' + size(state.maxBytes) + (state.floor ? ' · 版本须高于 ' + state.floor : '')}</small>
      </label>
      {item && invalid && <button type="button" disabled={disabled} onClick={() => choose()}>取消替换</button>}
      {selection && <div className="line preview">
        <strong>{selection.version}</strong><Badge tone="draft">待保存</Badge>
        <button type="button" className="plain" disabled={disabled} onClick={() => choose()}>移除</button>
      </div>}
    </section>}
    {(selection || item) && <UpdateNotes notes={(selection ?? item)!.notes} pending={!!selection} />}
    <section className="group">
      <h3>管理信息 <small>仅管理员可见</small></h3>
      <label className="field">
        内部标题
        <input value={fields.title} maxLength={80} disabled={disabled} placeholder="选填，最多 80 字"
          onChange={event => update({ ...fields, title: event.target.value })} />
      </label>
      <label className="field">
        内部备注
        <textarea rows={4} value={fields.remark} maxLength={512} disabled={disabled} placeholder="选填，最多 512 字"
          onChange={event => update({ ...fields, remark: event.target.value })} />
      </label>
    </section>
    {!item && <p className="hint">保存草稿不会发布更新。</p>}
  </>
}

export function ReleaseDrawer({ api, state, id, close, saved, finish }: {
  api: ReleaseAPI; state: ReleaseState; id?: string; close(): void; saved(created: boolean): void; finish(message?: string): void
}) {
  const [detail, setDetail] = useState<ReleaseDetail>()
  const [editing, setEditing] = useState(!id)
  const file = useFilePreview<Preview>()
  const { selection } = file
  const [upload, setUpload] = useState<AbortController>()
  const [fields, setFields] = useState<ReleaseMetadata>(empty)
  const [question, setQuestion] = useState<Choice>()
  const [message, setMessage] = useState('')
  const { run, busy, blocked, error, clear } = useAction()
  const item = detail?.item
  const draft = item?.status === 'draft'
  const current = item?.status === 'active' || item?.status === 'paused'
  const changed = selection || (item && (fields.title.trim() !== item.title || fields.remark.trim() !== item.remark))
  const version = selection?.version ?? (draft ? item.version : undefined)
  const old = version && state.floor && version.localeCompare(state.floor, 'en', { numeric: true }) <= 0

  useEffect(() => {
    if (id) void run('正在读取…', async () => {
      const result = await api.detail(id)
      if (result.revision !== state.revision) throw new AdminError(412, '版本列表已变化，请重新加载')
      setDetail(result)
    })
  }, [api, id, state.revision])

  function edit(value: boolean) {
    clear()
    setMessage('')
    setEditing(value)
    file.clear()
    setFields(item ? { title: item.title, remark: item.remark } : empty)
  }

  function choose(source?: FileList | DataTransfer | null) {
    if (blocked || question) return
    clear()
    if (source === undefined) file.clear()
    else void file.read(source, next => preview(next, state, api.target))
  }
  const dragging = useDropFiles(!editing || (item && !draft) || blocked || question ? undefined : (transfer, zone) => {
    if (zone === 'draft') choose(transfer)
    else {
      clear()
      file.clear('请将文件拖到更新包区域')
    }
  })

  function save() {
    if (!file.current() || !changed || (selection && old)) return
    void run(selection ? '正在上传…' : '正在保存…', async () => {
      const transfer = selection && api.target !== 'workbench' ? new AbortController() : undefined
      setUpload(transfer)
      try {
        const result = selection
          ? await api.saveDraft(detail?.revision ?? state.revision, selection.file, fields, item?.id, transfer?.signal)
          : await api.edit(detail!, fields)
        setDetail(result)
        edit(false)
        setMessage(selection ? '草稿已保存' : '管理信息已更新')
        saved(!item)
      } catch (reason) {
        file.clear()
        throw reason
      } finally { setUpload(undefined) }
    })
  }

  function confirm() {
    if (!detail || !question) return
    if (question === 'replace') { save(); return }
    const message = { publish: '已发布 ', withdraw: '已撤回 ', remove: '已删除 ' }
    const verifying = question === 'publish' && api.target !== 'workbench'
    void run(verifying ? '正在复核安装包并发布…' : '正在处理…', async () => {
      await api[question](detail)
      finish(message[question] + detail.item.version)
    })
  }

  const prompts = {
    replace: { title: '替换草稿更新包？', label: '确认替换',
      description: '将用 ' + selection?.version + ' 的完整更新包替换原草稿，原文件无法恢复。' },
    publish: { title: '发布 ' + item?.version + '？', label: '确认发布',
      description: channelNames[api.target] + '通道将只分发此版本，用户仍需确认安装。已发布的版本号和更新内容不可修改。' },
    withdraw: { title: '撤回 ' + item?.version + '？', label: '确认撤回',
      description: '停止分发此版本，不会卸载已安装版本，也不会自动恢复旧版。再次发布须使用更高版本号。' },
    remove: { title: '删除 ' + item?.version + (draft ? ' 草稿？' : ' 记录？'), label: '确认删除',
      description: (draft ? '草稿和更新包将永久删除。' : '历史记录将永久删除，已发布版本下限不变。') + '操作记录将保留。' },
  }

  return <Drawer title={editing ? (item ? '编辑 ' + item.version : '新建版本') : '版本详情'}
    busy={busy} close={close} submit={editing ? () => selection && item ? setQuestion('replace') : save() : undefined}
    footer={<>
      <FailureNotice error={error ?? file.error} reload={() => finish()} />
      {file.reading && <small role="status">正在读取更新包…</small>}
      {!editing && item && busy && <small role="status">{busy}</small>}
      {upload && selection && <div className="transfer" role="status">
        正在上传并校验 {size(selection.size)}，请保持页面打开。
        <progress aria-label="上传并校验中" />
      </div>}
      <div className="buttons" key={editing ? 'edit' : 'view'}>
        {editing ? <>
          {upload ? <button type="button" onClick={() => upload.abort()}>停止上传</button> :
            <button type="button" disabled={!!busy}
              onClick={() => item && !error?.stale ? edit(false) : close()}>取消</button>}
          <button className="primary" type="submit" disabled={blocked || !!file.reading || !!file.error || !changed || !!(selection && old)}>
            {busy || (item ? '保存更改' : '保存草稿')}
          </button>
        </> : item && <>
          {!current && <button type="button" className="danger plain remove" disabled={blocked} onClick={() => setQuestion('remove')}>
            <Icon name="trash" size={16} />删除
          </button>}
          <button type="button" disabled={blocked} onClick={() => edit(true)}><Icon name="edit" size={16} />编辑</button>
          {current && <button type="button" className="danger" disabled={blocked} onClick={() => setQuestion('withdraw')}>撤回版本</button>}
          {draft && <button type="button" className="primary" disabled={blocked || !!old}
            onClick={() => setQuestion('publish')}>发布版本</button>}
        </>}
      </div>
    </>}>
    <small>{channelDetails[api.target]}</small>
    {message && !error && <div className="notice success" role="status"><Icon name="check" />{message}</div>}
    {old && <Notice>版本号须高于 {state.floor}，请更换更新包。</Notice>}
    {current && item.status === 'paused' && <Notice>分发已暂停，请检查更新包是否完整。</Notice>}
    {editing ? <Editor state={state} item={item} fields={fields} selection={selection}
      disabled={blocked} dragging={dragging} invalid={!!file.error} update={setFields} choose={choose} />
      : item ? <Details item={item} target={api.target} /> : <p role="status">{busy}</p>}
    {question && <Confirm {...prompts[question]} danger={question !== 'publish'}
      cancel={() => setQuestion(undefined)} confirm={confirm} />}
  </Drawer>
}
