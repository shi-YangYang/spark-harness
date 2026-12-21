import assert from 'node:assert/strict'
import { test } from 'node:test'
import { serviceMessage } from '../web/src/service-message.ts'

test('service notices keep user actions, not deployment and exception details', () => {
  const fallback = '无法连接，请检查网络。'
  for (const notice of [
    'Could not reach https://relay.example/v1', '连接 192.0.2.1:443 失败', 'wss://[::1]/events',
    '请先配置 SPARK_PUBLIC_HOST', 'TypeError: failed\n    at fetch', 'ECONNREFUSED', null,
  ]) assert.equal(serviceMessage(notice, fallback), fallback)
  for (const notice of ['账号或密码不正确。', '操作未确认，请重新加载并核对后再操作。', '权限不足，请联系管理员。']) {
    assert.equal(serviceMessage(notice, fallback), notice)
  }
  assert.equal(serviceMessage('无法连接中转服务，请检查地址与网络', fallback), '无法连接 Spark，请检查网络后重试。')
  assert.equal(serviceMessage('更新校验失败，请检查发行公钥与更新包。', fallback), '更新包验证失败，无法安装。请联系管理员。')
  assert.equal(serviceMessage('本机授权已关闭，中转撤销授权未确认。https://relay.example', fallback),
    '本机授权已关闭，撤销授权的结果尚未确认。请恢复连接后核对。')
})
