import type { AuditEntry } from '../../../src/relay/audit.ts'
import { type AdminAPI, type AuditQuery, channelNames, firstPage } from './api.ts'
import { Empty, Feedback, Filter, PageHeader, Pager, time, useData } from './controls.tsx'
import { Icon } from './icons.tsx'

const platformNames = { ...channelNames, android: 'Android' }
const defaults: AuditQuery = { ...firstPage, category: 'all' }
const categories = { all: '全部类别', release: '版本', account: '账号', login: '登录设置' }
const icons = { release: 'package', account: 'users', login: 'shield' } as const
const actions = {
  release: {
    'draft-create': '创建草稿', 'draft-edit': '编辑草稿', 'draft-replace': '替换更新包', 'draft-delete': '删除草稿',
    'installer-publish': '发布安装包', 'installer-withdraw': '撤回安装包',
    publish: '发布版本', withdraw: '撤回版本', edit: '编辑管理信息', delete: '删除版本记录',
  },
  account: { create: '创建账号', disable: '停用账号', enable: '恢复账号', 'reset-password': '重置密码', 'dingtalk-create': '钉钉首次登录' },
  login: { configure: '配置企业应用', enable: '开启登录', disable: '关闭登录', rotate: '更换密钥', clear: '清除密钥' },
}

function action(entry: AuditEntry) {
  switch (entry.category) {
    case 'release': return actions.release[entry.action]
    case 'account': return actions.account[entry.action]
    case 'login': return actions.login[entry.action]
  }
}

function Target({ entry }: { entry: AuditEntry }) {
  if (entry.category === 'login') return '钉钉企业登录'
  if (entry.category === 'account') return '@' + entry.target
  return <details>
    <summary>{entry.platform && platformNames[entry.platform] + ' '}{entry.version}<code>{entry.target.slice(0, 8)}</code></summary>
    {entry.previousId && <p>原 ID：{entry.previousId}</p>}
    <p>版本 ID：{entry.target}</p>
  </details>
}

export function Audit({ api }: { api: AdminAPI }) {
  const { data, query, refresh, loading, error } = useData(api.audit, defaults)
  const reload = () => refresh()
  return <>
    <PageHeader title="操作记录" loading={loading} reload={reload} />
    <Feedback error={error} reload={reload} />
    {data && !error && <section className="panel" aria-label="变更历史" aria-busy={loading}>
      <div className="toolbar">
        <h2>变更历史</h2>
        <Filter label="操作类别" options={categories} value={query.category}
          change={category => refresh({ category, page: 1 })} />
      </div>
      {data.items.length ? <table className="audit">
        <thead><tr><th>时间</th><th>类别</th><th>操作</th><th>对象</th></tr></thead>
        <tbody>{data.items.map(entry => <tr key={entry.seq}>
          <td><time>{time(entry.at)}</time></td>
          <td><span className="source"><Icon name={icons[entry.category]} size={16} />{categories[entry.category]}</span></td>
          <td><strong>{action(entry)}</strong></td>
          <td><Target entry={entry} /></td>
        </tr>)}</tbody>
      </table> : <Empty name="clock" title="暂无操作记录" />}
      <Pager data={data} loading={loading} change={page => refresh({ page })} />
    </section>}
  </>
}
