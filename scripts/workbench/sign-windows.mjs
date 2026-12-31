import { execFileSync, spawnSync } from 'node:child_process'
import { copyFile, mkdtemp, open, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
  checkWindowsProduct, verifyWindowsFile, windowsCertificatePin, windowsFileInfo, windowsPowerShell, windowsSignatureReport,
} from '../../src/updates/windows-signature.ts'
import { releasePlan } from '../release-draft.mjs'
import { makeExe } from './distribution-windows.mjs'
import { checkDestination, publishInstaller, sha256 } from './installer-files.mjs'
import { readSource } from './publish.mjs'
import { windowsInput, windowsInputDigest } from './windows-input.mjs'

// Never import a local key or send a secret to git, NSIS, 7-Zip or the
// independent verifier. Only the native signer below receives private data.
export function takeWindowsIdentity(env = process.env) {
  const pfx = env.SPARK_WINDOWS_CERTIFICATE_BASE64
  const password = env.SPARK_WINDOWS_CERTIFICATE_PASSWORD
  delete env.SPARK_WINDOWS_CERTIFICATE_BASE64
  delete env.SPARK_WINDOWS_CERTIFICATE_PASSWORD
  const pin = windowsCertificatePin(env.SPARK_WINDOWS_CERT_SHA256)
  if (!pfx || !password || Buffer.from(pfx, 'base64').toString('base64') !== pfx) {
    throw new Error('请在 spark-release 配置 SPARK_WINDOWS_CERTIFICATE_BASE64 和 SPARK_WINDOWS_CERTIFICATE_PASSWORD')
  }
  return { pfx, password, pin }
}

// No PFX/password on the command line or in a file. UserKeySet without
// PersistKeySet releases the temporary key container on Dispose; no root is added.
const sign = checkWindowsProduct + `
if ((Get-AuthenticodeSignature -LiteralPath $env:SPARK_SIGN_FILE).Status -ne 'NotSigned') { exit 1 }
[Console]::InputEncoding = [Text.Encoding]::UTF8
$identity = [Console]::In.ReadToEnd() | ConvertFrom-Json
$cert = [Security.Cryptography.X509Certificates.X509Certificate2]::new(
    [Convert]::FromBase64String($identity.pfx), [string]$identity.password,
    [Security.Cryptography.X509Certificates.X509KeyStorageFlags]::UserKeySet)
try {
    $digest = [Security.Cryptography.SHA256]::Create().ComputeHash($cert.RawData)
    if ([BitConverter]::ToString($digest).Replace('-', '') -cne $env:SPARK_WINDOWS_CERT_SHA256 -or
        !$cert.HasPrivateKey -or $cert.Subject -cne 'CN=Spark Harness' -or $cert.Issuer -cne $cert.Subject -or
        $cert.NotBefore -gt [DateTime]::Now -or $cert.NotAfter -le [DateTime]::Now -or
        $cert.PublicKey.Oid.Value -ne '1.2.840.113549.1.1.1' -or $cert.PublicKey.Key.KeySize -ne 3072 -or
        $cert.Extensions['2.5.29.19'].CertificateAuthority -or
        $cert.Extensions['2.5.29.37'].EnhancedKeyUsages.Value -notcontains '1.3.6.1.5.5.7.3.3') { throw 'identity' }
    Set-AuthenticodeSignature -LiteralPath $env:SPARK_SIGN_FILE -Certificate $cert -HashAlgorithm SHA256 -IncludeChain Signer | Out-Null
} finally { $cert.Dispose() }
`

export function signWindowsFile(file, version, installer, { pfx, password, pin }, execute = spawnSync) {
  const { executable, env } = windowsPowerShell()
  const input = Buffer.from(JSON.stringify({ pfx, password }))
  try {
    const result = execute(executable, ['-NoProfile', '-NonInteractive', '-Command', sign], {
      input, timeout: 120_000, windowsHide: true, stdio: 'pipe',
      env: { ...env, ...windowsFileInfo(file, version, installer), SPARK_WINDOWS_CERT_SHA256: pin },
    })
    if (result.status !== 0) throw new Error('Windows 签名失败，请核对文件版本、PFX、密码、证书用途和指纹')
  } finally { input.fill(0) }
}

async function checkEmbeddedApp(work, output, version, pin) {
  console.log('Windows 安装包：解包并验证主程序签名')
  const directory = await mkdtemp(join(work, 'inspect-'))
  const file = join(directory, 'Spark Harness.exe')
  const { env } = windowsPowerShell()
  execFileSync(join(process.env.ProgramFiles, '7-Zip', '7z.exe'), [
    'e', '-y', '-r', '-o' + directory, output, 'Spark Harness.exe',
  ], { env, timeout: 180_000, stdio: 'ignore' })
  if (await sha256(file) !== await sha256(join(work, 'payload/Spark Harness.exe'))) {
    throw new Error('Windows 安装包未包含已签名的桌面应用')
  }
  // Exercise the same untrusted-root path as the updater. The signed release
  // itself is never modified or executed. Change a covered DOS stub byte only
  // in the temporary extracted file and require TRUST_E_BAD_DIGEST.
  await verifyWindowsFile(file, version, 'releaseEmbedded', pin)
  console.log('Windows 已解包主程序：篡改检查')
  const handle = await open(file, 'r+')
  try {
    const { buffer } = await handle.read(Buffer.alloc(1), 0, 1, 0x40)
    buffer[0] ^= 1
    await handle.write(buffer, 0, 1, 0x40)
  } finally { await handle.close() }
  if (await windowsSignatureReport(file, version, 'releaseTamper') !== '80096010') {
    throw new Error('Windows 文件篡改检验未得到预期的无效摘要结果')
  }
}

async function signWindows() {
  const identity = takeWindowsIdentity()
  if (process.platform !== 'win32' || process.env.GITHUB_ACTIONS !== 'true' || process.env.GITHUB_JOB !== 'windows_sign') {
    throw new Error('Windows 正式签名仅限受保护的 GitHub Actions 作业')
  }
  const { version, installers } = releasePlan(JSON.parse(readSource('package.json')), process.env)
  const name = installers[1]
  checkDestination(name)
  if (await windowsInputDigest(windowsInput, version, identity.pin) !== process.env.SPARK_WINDOWS_INPUT_SHA256) {
    throw new Error('Windows 签名输入与原生构建摘要不一致')
  }
  const work = await mkdtemp(join(dirname(windowsInput), '.windows-'))
  try {
    const output = join(work, name)
    await copyFile(join(windowsInput, 'spark.ico'), join(work, 'spark.ico'))
    await makeExe(work, join(windowsInput, 'app'), output, version, async file => {
      const installer = file === output
      console.log(installer ? 'Windows 安装包：签名并验签' : 'Windows 主程序：签名并验签')
      signWindowsFile(file, version, installer, identity)
      await verifyWindowsFile(file, version, installer ? 'releaseInstaller' : 'releaseApp', identity.pin)
    })
    const digest = await sha256(output)
    await checkEmbeddedApp(work, output, version, identity.pin)
    await publishInstaller(output, digest)
    console.log('Windows 主程序和安装包已完成自签名，并通过证书及文件完整性检查。')
  } finally { await rm(work, { recursive: true, force: true, maxRetries: 3 }) }
}

if (import.meta.main) await signWindows()
