import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { unprocessable } from '../domain/errors.js';
import type { OutboxKind } from '../domain/types.js';

export const IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.gif', '.webp']);
export const VOICE_EXTENSIONS = new Set(['.silk', '.amr', '.mp3', '.wav', '.m4a', '.ogg']);
export const VIDEO_EXTENSIONS = new Set(['.mp4']);
export const BLOCKED_FILE_EXTENSIONS = new Set([
  '.exe', '.bat', '.cmd', '.com', '.msi', '.scr', '.pif', '.ps1', '.vbs', '.js', '.mjs', '.cjs',
  '.sh', '.bash', '.zsh', '.command', '.app', '.dmg', '.pkg', '.deb', '.rpm', '.apk', '.jar',
]);

export type MediaKind = Exclude<OutboxKind, 'text' | 'sticker'>;

export interface ResolvedMedia {
  kind: MediaKind;
  path: string;
  name: string;
  size: number;
  sha256: string;
}

/** 图片内容签名校验，避免把任意文件改扩展名当图片外发。 */
export function assertImageContent(bytes: Buffer, ext: string): void {
  const head = bytes.subarray(0, 16);
  let valid = false;
  if (ext === '.png') {
    valid = head.length >= 8 && head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  } else if (ext === '.jpg' || ext === '.jpeg') {
    valid = head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff;
  } else if (ext === '.gif') {
    valid = head.length >= 6 && ['GIF87a', 'GIF89a'].includes(head.subarray(0, 6).toString('ascii'));
  } else if (ext === '.webp') {
    valid = head.length >= 12 && head.subarray(0, 4).toString('ascii') === 'RIFF' && head.subarray(8, 12).toString('ascii') === 'WEBP';
  }
  if (!valid) throw unprocessable('invalid_image_content', `图片内容不是有效的 ${ext} 文件（内容与扩展名不匹配）`);
}

/** 文件附件拦截常见可执行二进制/脚本签名（即使改了扩展名）。 */
export function assertSafeFileContent(bytes: Buffer): void {
  const head = bytes.subarray(0, 8);
  const binarySignatures = [
    [0x4d, 0x5a], // Windows PE / MZ
    [0x7f, 0x45, 0x4c, 0x46], // ELF
    [0xfe, 0xed, 0xfa, 0xce], // Mach-O 32 BE
    [0xfe, 0xed, 0xfa, 0xcf], // Mach-O 64 BE
    [0xce, 0xfa, 0xed, 0xfe], // Mach-O 32 LE
    [0xcf, 0xfa, 0xed, 0xfe], // Mach-O 64 LE
    [0xca, 0xfe, 0xba, 0xbe], // Mach-O universal
    [0xbe, 0xba, 0xfe, 0xca], // Mach-O universal swapped
  ];
  if (binarySignatures.some((signature) => head.length >= signature.length && signature.every((byte, index) => head[index] === byte))) {
    throw unprocessable('dangerous_file_signature', '文件内容看起来是可执行二进制，已拦截');
  }
  if (head.length >= 2 && head[0] === 0x23 && head[1] === 0x21) {
    throw unprocessable('dangerous_file_signature', '文件内容看起来是脚本（#!），已拦截');
  }
}

function isInsideRoot(root: string, file: string): boolean {
  const relative = path.relative(root, file);
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
}

/**
 * 校验外发媒体路径：必须在允许的根目录内（解析 symlink 后），文件存在、非空、非可执行扩展名，
 * 图片只允许常见格式，同时返回 sha256 供媒体元数据记录。
 */
export function resolveSendableMedia(
  rawPath: string,
  kind: MediaKind,
  allowedRoots: string[],
  maxBytes: number,
): ResolvedMedia {
  const raw = String(rawPath ?? '').trim();
  if (!raw) throw unprocessable('missing_media_path', '媒体消息必须提供 mediaPath');
  let realFile: string;
  try {
    realFile = fs.realpathSync(path.resolve(raw));
  } catch {
    throw unprocessable('media_not_found', '媒体文件不存在');
  }
  let stat: fs.Stats;
  try {
    stat = fs.statSync(realFile);
  } catch {
    throw unprocessable('media_not_found', '媒体文件不存在');
  }
  if (!stat.isFile()) throw unprocessable('media_not_file', '媒体路径必须是普通文件');
  const roots = allowedRoots.map((root) => {
    try {
      return fs.realpathSync(path.resolve(root));
    } catch {
      return path.resolve(root);
    }
  });
  if (!roots.some((root) => isInsideRoot(root, realFile))) {
    throw unprocessable('media_path_not_allowed', '媒体路径不在允许的目录内（仅限 Agent 工作目录与媒体目录）');
  }
  if (stat.size <= 0) throw unprocessable('empty_media', '媒体文件不能为空');
  if (stat.size > maxBytes) {
    throw unprocessable('media_too_large', `媒体文件超过上限 ${maxBytes} 字节`, { maxBytes, size: stat.size });
  }
  const ext = path.extname(realFile).toLowerCase();
  const name = path.basename(realFile);
  if (kind === 'image' && !IMAGE_EXTENSIONS.has(ext)) {
    throw unprocessable('unsupported_image_type', '图片仅支持 jpg/jpeg/png/gif/webp', { extension: ext });
  }
  if (kind === 'file' && BLOCKED_FILE_EXTENSIONS.has(ext)) {
    throw unprocessable('unsupported_file_type', `出于安全考虑不支持外发 ${ext || '无扩展名'} 文件`, { extension: ext });
  }
  if (kind === 'voice' && !VOICE_EXTENSIONS.has(ext)) {
    throw unprocessable('unsupported_voice_type', '语音仅支持 silk/amr/mp3/wav/m4a/ogg', { extension: ext });
  }
  if (kind === 'video' && !VIDEO_EXTENSIONS.has(ext)) {
    throw unprocessable('unsupported_video_type', '视频仅支持 mp4', { extension: ext });
  }
  const bytes = fs.readFileSync(realFile);
  if (kind === 'image') assertImageContent(bytes, ext);
  else if (kind === 'file') assertSafeFileContent(bytes);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  return { kind, path: realFile, name, size: stat.size, sha256 };
}

export interface MediaUploadInput {
  fileName: string;
  kind: MediaKind;
  contentBase64: string;
}

export interface StoredMediaUpload {
  kind: MediaKind;
  mediaPath: string;
  name: string;
  size: number;
  sha256: string;
}

/** 校验上传文件名与媒体类型，返回去掉路径后的安全 basename 与扩展名。 */
export function sanitizeMediaFileName(fileName: string, kind: MediaKind): { base: string; ext: string } {
  const raw = String(fileName ?? '').replace(/\\/g, '/');
  const base = path.posix.basename(raw).replace(/[\x00-\x1f\x7f]/g, '').trim();
  if (!base || base === '.' || base === '..') throw unprocessable('invalid_file_name', 'fileName 不能为空');
  const ext = path.extname(base).toLowerCase();
  if (kind === 'image' && !IMAGE_EXTENSIONS.has(ext)) {
    throw unprocessable('unsupported_image_type', '图片仅支持 jpg/jpeg/png/gif/webp', { extension: ext });
  }
  if (kind === 'file' && BLOCKED_FILE_EXTENSIONS.has(ext)) {
    throw unprocessable('unsupported_file_type', `出于安全考虑不支持外发 ${ext || '无扩展名'} 文件`, { extension: ext });
  }
  if (kind === 'voice' && !VOICE_EXTENSIONS.has(ext)) {
    throw unprocessable('unsupported_voice_type', '语音仅支持 silk/amr/mp3/wav/m4a/ogg', { extension: ext });
  }
  if (kind === 'video' && !VIDEO_EXTENSIONS.has(ext)) {
    throw unprocessable('unsupported_video_type', '视频仅支持 mp4', { extension: ext });
  }
  return { base, ext };
}

/**
 * 管理 API 的媒体上传：接收 Base64（可带 data: URL 前缀），写入私有媒体目录 `uploads/`，
 * 供不支持访问服务端本地路径的远程调用方随后以 mediaPath 入队。仍然执行同样的类型/大小校验。
 */
export function storeUploadedMedia(
  config: { mediaDir: string; mediaMaxBytes: number },
  input: MediaUploadInput,
): StoredMediaUpload {
  const { base } = sanitizeMediaFileName(input.fileName, input.kind);
  let payload = String(input.contentBase64 ?? '').trim();
  if (payload.startsWith('data:')) {
    const comma = payload.indexOf(',');
    if (comma <= 0) throw unprocessable('invalid_media_upload', 'contentBase64 的 data URL 不合法');
    payload = payload.slice(comma + 1);
  }
  payload = payload.replace(/\s+/g, '');
  if (!payload || !/^[A-Za-z0-9+/]+={0,2}$/.test(payload)) {
    throw unprocessable('invalid_media_upload', 'contentBase64 不是合法 Base64');
  }
  if (payload.length > Math.ceil((config.mediaMaxBytes * 4) / 3) + 8) {
    throw unprocessable('media_too_large', `媒体文件超过上限 ${config.mediaMaxBytes} 字节`, { maxBytes: config.mediaMaxBytes });
  }
  const bytes = Buffer.from(payload, 'base64');
  if (bytes.length === 0) throw unprocessable('empty_media', '媒体文件不能为空');
  if (bytes.length > config.mediaMaxBytes) {
    throw unprocessable('media_too_large', `媒体文件超过上限 ${config.mediaMaxBytes} 字节`, { maxBytes: config.mediaMaxBytes, size: bytes.length });
  }
  const ext = path.extname(base).toLowerCase();
  if (input.kind === 'image') assertImageContent(bytes, ext);
  else if (input.kind === 'file') assertSafeFileContent(bytes);
  const uploadsDir = path.join(config.mediaDir, 'uploads');
  fs.mkdirSync(uploadsDir, { recursive: true, mode: 0o700 });
  const safeBase = base.replace(/[^\w.\-\u4e00-\u9fff ]/gu, '_').slice(0, 80) || 'upload';
  const storedName = `upl_${Date.now()}_${randomBytes(6).toString('hex')}_${safeBase}`;
  const mediaPath = path.join(uploadsDir, storedName);
  fs.writeFileSync(mediaPath, bytes, { mode: 0o600, flag: 'wx' });
  return {
    kind: input.kind,
    mediaPath: fs.realpathSync(mediaPath),
    name: base,
    size: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  };
}

// ---------- 入站消息附件本地归档 ----------
// 微信/原生 daemon 会在消息撤回或过期后回收附件；入站即在项目数据目录留一份副本，
// 使消息时间线不再依赖远端仍可访问。归档目录位于 dataDir/media/inbound（随数据目录备份）。
const ARCHIVE_IMAGE_MIME: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.mp4': 'video/mp4',
  '.silk': 'audio/silk',
  '.amr': 'audio/amr',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.ogg': 'audio/ogg',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain',
};

const MIME_TO_ARCHIVE_EXT: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/png': '.png',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'video/mp4': '.mp4',
  'audio/silk': '.silk',
  'audio/amr': '.amr',
  'audio/mpeg': '.mp3',
  'audio/mp3': '.mp3',
  'audio/wav': '.wav',
  'audio/x-wav': '.wav',
  'audio/mp4': '.m4a',
  'audio/ogg': '.ogg',
  'application/pdf': '.pdf',
  'text/plain': '.txt',
};

function sniffImage(bytes: Buffer): { ext: string; contentType: string } | null {
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return { ext: '.png', contentType: 'image/png' };
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { ext: '.jpg', contentType: 'image/jpeg' };
  }
  if (bytes.length >= 6 && ['GIF87a', 'GIF89a'].includes(bytes.subarray(0, 6).toString('ascii'))) {
    return { ext: '.gif', contentType: 'image/gif' };
  }
  if (bytes.length >= 12 && bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP') {
    return { ext: '.webp', contentType: 'image/webp' };
  }
  return null;
}

function safeArchiveName(raw: string, fallback: string): string {
  const base = path.posix.basename(String(raw || '').replace(/\\/g, '/')).replace(/[\x00-\x1f\x7f]/g, '').trim();
  if (!base || base === '.' || base === '..') return fallback;
  return [...base].slice(0, 120).join('');
}

function safeArchiveExt(rawName: string): string {
  const ext = path.extname(rawName).toLowerCase();
  return /^\.[a-z0-9]{1,8}$/.test(ext) ? ext : '';
}

export interface InboundArchiveInput {
  bytes: Buffer;
  contentType?: string;
  filename?: string;
}

export interface StoredInboundArchive {
  mediaPath: string;
  name: string;
  contentType: string;
  extension: string;
  size: number;
  sha256: string;
  savedAt: number;
}

/**
 * 把一条入站媒体写入项目私有媒体目录的 inbound/ 子目录，返回可直接存入 messages.media_path 的绝对路径。
 * 图片/表情要求内容确为可识别图片；视频按 mp4 归档；文件/语音保留安全扩展名。
 */
export function storeInboundArchiveMedia(
  config: { mediaDir: string; mediaMaxBytes: number },
  messageId: string,
  kind: string,
  media: InboundArchiveInput,
  fallbackName = '',
  now = Date.now(),
): StoredInboundArchive {
  const bytes = media.bytes;
  if (!Buffer.isBuffer(bytes) || bytes.length === 0) throw new Error('入站媒体内容为空');
  if (bytes.length > config.mediaMaxBytes) throw new Error(`入站媒体超过上限 ${config.mediaMaxBytes} 字节`);
  const rawName = safeArchiveName(String(media.filename || fallbackName || ''), `${messageId}.bin`);
  const reportedType = String(media.contentType || '').split(';')[0].trim().toLowerCase();
  let extension = '';
  let contentType = reportedType || 'application/octet-stream';

  if (kind === 'image' || kind === 'sticker' || kind === 'other') {
    const sniffed = sniffImage(bytes);
    if (sniffed) {
      extension = sniffed.ext;
      contentType = sniffed.contentType;
    } else if (kind === 'image' && reportedType.startsWith('image/') && MIME_TO_ARCHIVE_EXT[reportedType]) {
      extension = MIME_TO_ARCHIVE_EXT[reportedType];
      contentType = reportedType;
    } else {
      throw new Error('入站表情/图片不是可归档的图片或 MP4 以外的媒体');
    }
  } else if (kind === 'video') {
    extension = '.mp4';
    contentType = reportedType.startsWith('video/') ? reportedType : 'video/mp4';
  } else if (kind === 'voice') {
    const candidate = safeArchiveExt(rawName);
    extension = candidate && VOICE_EXTENSIONS.has(candidate) ? candidate : (MIME_TO_ARCHIVE_EXT[reportedType] || '.silk');
    if (!VOICE_EXTENSIONS.has(extension)) extension = '.silk';
  } else if (kind === 'file') {
    const candidate = safeArchiveExt(rawName);
    extension = candidate || MIME_TO_ARCHIVE_EXT[reportedType] || '.bin';
  } else {
    throw new Error(`消息类型 ${kind} 无需归档媒体`);
  }

  const name = rawName === `${messageId}.bin` && extension !== '.bin'
    ? `${messageId}${extension}`
    : rawName;
  if (!contentType || contentType === 'application/octet-stream') {
    contentType = ARCHIVE_IMAGE_MIME[extension] || 'application/octet-stream';
  }
  const inboundDir = path.join(config.mediaDir, 'inbound');
  fs.mkdirSync(inboundDir, { recursive: true, mode: 0o700 });
  const safeId = String(messageId).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 80) || 'message';
  const mediaPath = path.join(inboundDir, `${safeId}${extension}`);
  try {
    fs.writeFileSync(mediaPath, bytes, { mode: 0o600, flag: 'wx' });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  return {
    mediaPath: fs.realpathSync(mediaPath),
    name,
    contentType,
    extension,
    size: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    savedAt: now,
  };
}
