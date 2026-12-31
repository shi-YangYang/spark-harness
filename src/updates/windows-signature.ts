import { execFile } from 'node:child_process'
import { X509Certificate } from 'node:crypto'
import { isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'

const execute = promisify(execFile)

export function windowsCertificatePin(value: unknown) {
  if (typeof value !== 'string' || !/^[A-F0-9]{64}$/.test(value)) {
    throw new Error('SPARK_WINDOWS_CERT_SHA256 必须是 Windows 签名证书的 SHA-256 指纹')
  }
  return value
}

export function windowsPowerShell() {
  const { SystemRoot, LOCALAPPDATA, APPDATA, USERPROFILE, TEMP, TMP } = process.env
  if (!SystemRoot || !isAbsolute(SystemRoot)) throw new Error('无法定位系统 PowerShell')
  const PATH = join(SystemRoot, 'System32')
  return {
    executable: join(PATH, 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    env: { SystemRoot, LOCALAPPDATA, APPDATA, USERPROFILE, TEMP, TMP, PATH },
  }
}

export const checkWindowsProduct = `
$ErrorActionPreference = 'Stop'
$v = [Diagnostics.FileVersionInfo]::GetVersionInfo($env:SPARK_SIGN_FILE)
if ($v.ProductName -cne 'Spark Harness' -or $v.ProductVersion -cne $env:SPARK_SIGN_VERSION -or
    $v.FileDescription -cne $env:SPARK_SIGN_DESCRIPTION) { exit 1 }
`

// Windows PowerShell 5.1 maps multiple trust failures to the same coarse
// SignatureStatus. Ask WinVerifyTrust for its exact result and leaf from
// that SAME verification state, without installing a certificate anywhere.
const inspect = checkWindowsProduct + `
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Security.Cryptography.X509Certificates;

public static class SparkAuthenticode {
    [StructLayout(LayoutKind.Sequential)]
    struct FileInfo {
        public uint Size;
        public IntPtr Path, File, Subject;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct TrustData {
        public uint Size;
        public IntPtr Policy, SIP;
        public uint UI, Revocation, Choice;
        public IntPtr File;
        public uint Action;
        public IntPtr State, URL;
        public uint Flags, Context;
        public IntPtr Settings;
    }
    // Leading fields of CRYPT_PROVIDER_CERT.
    [StructLayout(LayoutKind.Sequential)]
    struct ProviderCert { public uint Size; public IntPtr Certificate; }

    [DllImport("wintrust.dll", ExactSpelling=true)]
    static extern uint WinVerifyTrust(IntPtr window, ref Guid action, ref TrustData data);
    [DllImport("wintrust.dll", ExactSpelling=true)]
    static extern IntPtr WTHelperProvDataFromStateData(IntPtr state);
    [DllImport("wintrust.dll", ExactSpelling=true)]
    static extern IntPtr WTHelperGetProvSignerFromChain(IntPtr data, uint index, bool counterSigner, uint counterIndex);
    [DllImport("wintrust.dll", ExactSpelling=true)]
    static extern IntPtr WTHelperGetProvCertFromChain(IntPtr signer, uint index);

    public static string Inspect(string path) {
        var action = new Guid("00AAC56B-CD44-11D0-8CC2-00C04FC295EE"); // GENERIC_VERIFY_V2
        var window = new IntPtr(-1);
        var file = new FileInfo { Size = (uint)Marshal.SizeOf(typeof(FileInfo)) };
        var data = new TrustData {
            Size = (uint)Marshal.SizeOf(typeof(TrustData)), UI = 2, Choice = 1, Action = 1,
            Flags = 0x1000 // WTD_CACHE_ONLY_URL_RETRIEVAL
        };
        try {
            file.Path = Marshal.StringToCoTaskMemUni(path);
            data.File = Marshal.AllocHGlobal((int)file.Size);
            Marshal.StructureToPtr(file, data.File, false);
            uint result = WinVerifyTrust(window, ref action, ref data);
            string status = result.ToString("X8");
            if (result != 0 && result != 0x800B0109u) return status;
            if (data.State == IntPtr.Zero) throw new InvalidOperationException();
            var provider = WTHelperProvDataFromStateData(data.State);
            if (provider == IntPtr.Zero) throw new InvalidOperationException();
            var signer = WTHelperGetProvSignerFromChain(provider, 0, false, 0);
            if (signer == IntPtr.Zero) throw new InvalidOperationException();
            var leaf = WTHelperGetProvCertFromChain(signer, 0);
            if (leaf == IntPtr.Zero) throw new InvalidOperationException();
            var entry = (ProviderCert)Marshal.PtrToStructure(leaf, typeof(ProviderCert));
            using (var cert = new X509Certificate2(entry.Certificate)) {
                var usage = cert.Extensions["2.5.29.15"] as X509KeyUsageExtension;
                if (usage == null || (usage.KeyUsages & X509KeyUsageFlags.DigitalSignature) == 0)
                    throw new InvalidOperationException();
                return status + ":" + Convert.ToBase64String(cert.RawData);
            }
        } finally {
            if (data.State != IntPtr.Zero) {
                data.Action = 2; // WTD_STATEACTION_CLOSE
                WinVerifyTrust(window, ref action, ref data);
            }
            Marshal.FreeHGlobal(data.File);
            Marshal.FreeCoTaskMem(file.Path);
        }
    }
}
'@
[Console]::Out.Write([SparkAuthenticode]::Inspect($env:SPARK_SIGN_FILE))
`

// A private publisher can lack a trusted root (CERT_E_UNTRUSTEDROOT).
// Even a publicly trusted signature must match the installed DER pin.
export function assertWindowsSignature(report: string, pin: string) {
  windowsCertificatePin(pin)
  const result = /^(?:00000000|800B0109):([A-Za-z0-9+/]+=*)$/.exec(report)
  if (!result) throw new Error('Windows Authenticode 文件签名验证失败')
  const cert = new X509Certificate(Buffer.from(result[1], 'base64'))
  const key = cert.publicKey
  const now = Date.now()
  if (cert.fingerprint256.replaceAll(':', '') !== pin || cert.ca || cert.subject !== 'CN=Spark Harness' ||
      cert.issuer !== cert.subject || !cert.verify(key) || key.asymmetricKeyType !== 'rsa' ||
      key.asymmetricKeyDetails?.modulusLength !== 3072 || !cert.keyUsage?.includes('1.3.6.1.5.5.7.3.3') ||
      !(cert.validFromDate.getTime() <= now && now < cert.validToDate.getTime())) {
    throw new Error('Windows 签名证书、用途、有效期或指纹不匹配')
  }
}

export function windowsFileInfo(file: string, version: string, installer: boolean) {
  return {
    SPARK_SIGN_FILE: file, SPARK_SIGN_VERSION: version,
    SPARK_SIGN_DESCRIPTION: installer ? 'Spark Harness Setup (x64)' : 'Spark Harness',
  }
}

export async function windowsSignatureReport(file: string, version: string, installer: boolean) {
  const { executable, env } = windowsPowerShell()
  const { stdout } = await execute(executable, ['-NoProfile', '-NonInteractive', '-Command', inspect], {
    env: { ...env, ...windowsFileInfo(file, version, installer) }, windowsHide: true,
    // The post-install app check shares NSIS's 120s receipt window with
    // up to 100s of native startup. The installer is checked before that.
    timeout: installer ? 60_000 : 15_000,
  })
  return stdout.trim()
}

export async function verifyWindowsFile(file: string, version: string, installer: boolean, pin: string) {
  assertWindowsSignature(await windowsSignatureReport(file, version, installer), pin)
}
