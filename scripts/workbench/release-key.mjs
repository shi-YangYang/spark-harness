import { createPrivateKey, createPublicKey } from 'node:crypto'
import { appendFileSync } from 'node:fs'

// Dedicated Actions entry. Never discover a developer's .env or signing key on disk.
export function takeSigningKey() {
  const pem = process.env.SPARK_UPDATE_PRIVATE_KEY
  delete process.env.SPARK_UPDATE_PRIVATE_KEY
  try {
    if (pem?.startsWith('-----BEGIN PRIVATE KEY-----')) {
      const key = createPrivateKey(pem)
      if (key.asymmetricKeyType === 'ed25519') {
        const actual = createPublicKey(key).export({ type: 'spki', format: 'der' }).toString('base64')
        return { key, actual }
      }
    }
  } catch { /* Never echo a parser error or the supplied secret. */ }
  throw new Error('请在 spark-release 环境配置 SPARK_UPDATE_PRIVATE_KEY（Ed25519 PKCS#8 PEM）')
}

if (import.meta.main) {
  const { actual } = takeSigningKey()
  const expected = process.env.SPARK_INSTALLER_UPDATE_PUBLIC_KEY
  if (expected && expected !== actual) {
    throw new Error('仓库变量 SPARK_INSTALLER_UPDATE_PUBLIC_KEY 与发行签名公钥不一致，请核对后再打包')
  }
  const setting = 'SPARK_INSTALLER_UPDATE_PUBLIC_KEY=' + actual
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, 'public_key=' + actual + '\n')
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY,
      '本地打包：请在 GitHub Actions 仓库变量中设置安装包公钥：\n\n    ' + setting + '\n')
  }
  console.log(setting)
}
