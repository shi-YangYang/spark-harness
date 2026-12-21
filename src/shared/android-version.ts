// Pure contract shared by the installer picker, relay and isolated release tooling.
export const ANDROID_PACKAGE = 'com.sparkharness.android'
export const MAX_ANDROID_CODE = 2_100_000_000

export function parseAndroidVersionCode(value: string): number | undefined {
  if (typeof value === 'string' && /^[1-9]\d{0,9}$/.test(value) && Number(value) <= MAX_ANDROID_CODE) return Number(value)
}

export function androidVersionCode(version: string): number | undefined {
  if (!/^(?:0|[1-9]\d{0,3})(?:\.(?:0|[1-9]\d{0,2})){2}$/.test(version)) return
  const [major, minor, patch] = version.split('.').map(Number)
  if (major <= 2099) return major * 1_000_000 + minor * 1000 + patch + 1
}
