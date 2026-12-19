import { createCipheriv, createDecipheriv, createECDH, hkdfSync, randomBytes, type ECDH } from 'node:crypto'
import { matchesMobileResult, mobileAction, mobileOutput, mobileResult, type MobileAction, type MobileResult } from './mobile.ts'
import { MOBILE_BYTES, type MobileEnvelope, type MobileHeader } from './mobile-wire.ts'
import { TeamError } from './team.ts'

export function mobileKey() {
  const key = createECDH('prime256v1')
  key.generateKeys()
  return key
}

export function mobilePublic(key: ECDH) {
  return key.getPublicKey().toString('base64url')
}

export function correlation({ computerId, channelId, requestId, expiresAt }: MobileHeader): MobileHeader {
  return { computerId, channelId, requestId, expiresAt }
}

const invalid = () => new TeamError(400, 'invalid_input', '手机请求无效')
const protocol = () => new TeamError(502, 'protocol', '手机连接数据无效')
const version = 'SparkMobile/v1'

// No JSON canonicalization: both JCA and Node authenticate this exact UTF-8
// header. Direction and correlation also give each message its own AES key.
function cipher(local: ECDH, peer: string, host: boolean) {
  const own = mobilePublic(local)
  const secret = local.computeSecret(Buffer.from(peer, 'base64url'))
  const keys = host ? [own, peer] : [peer, own]
  function derive(header: MobileHeader, direction: 'request' | 'reply') {
    const { computerId, channelId, requestId, expiresAt } = header
    const aad = Buffer.from([version, direction, computerId, channelId, requestId, expiresAt, ...keys].join('\n'))
    return { aad, key: Buffer.from(hkdfSync('sha256', secret, version, aad, 32)) }
  }
  return {
    seal(header: MobileHeader, value: MobileAction | MobileResult): MobileEnvelope {
      const bytes = Buffer.from(JSON.stringify(value))
      if (bytes.length > MOBILE_BYTES) throw new TeamError(413, 'too_large', '手机消息过长')
      const { aad, key } = derive(header, host ? 'reply' : 'request')
      const iv = randomBytes(12)
      const aes = createCipheriv('aes-256-gcm', key, iv)
      aes.setAAD(aad)
      const data = Buffer.concat([aes.update(bytes), aes.final(), aes.getAuthTag()])
      return { ...correlation(header), iv: iv.toString('base64url'), data: data.toString('base64url') }
    },
    open(envelope: MobileEnvelope): unknown {
      const { aad, key } = derive(envelope, host ? 'request' : 'reply')
      const data = Buffer.from(envelope.data, 'base64url')
      const aes = createDecipheriv('aes-256-gcm', key, Buffer.from(envelope.iv, 'base64url'), { authTagLength: 16 })
      aes.setAAD(aad)
      aes.setAuthTag(data.subarray(-16))
      const bytes = Buffer.concat([aes.update(data.subarray(0, -16)), aes.final()])
      return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
    },
  }
}

export function phoneCipher(phone: ECDH, computerPublic: string) {
  const box = cipher(phone, computerPublic, false)
  return {
    request(header: MobileHeader, input: MobileAction) {
      const checked = mobileAction.safeParse(input)
      if (!checked.success) throw invalid()
      return box.seal(header, checked.data)
    },
    read(header: MobileHeader, input: MobileAction, envelope: MobileEnvelope): MobileResult {
      if (JSON.stringify(correlation(header)) !== JSON.stringify(correlation(envelope))) throw protocol()
      try {
        const result = mobileResult.parse(box.open(envelope))
        if (matchesMobileResult(input, result)) return result
      } catch { /* Do not propagate crypto, validation or JSON error details. */ }
      throw protocol()
    },
  }
}

export function computerCipher(computer: ECDH, phonePublic: string) {
  const box = cipher(computer, phonePublic, true)
  return {
    read(envelope: MobileEnvelope): MobileAction {
      try { return mobileAction.parse(box.open(envelope)) }
      catch { throw invalid() }
    },
    reply(header: MobileHeader, input: MobileAction, result: MobileResult) {
      return box.seal(header, mobileOutput(input, result))
    },
    reject(header: MobileHeader) {
      return box.seal(header, { action: 'error', code: 'invalid_input' })
    },
  }
}
