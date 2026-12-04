import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import AdmZip from 'adm-zip';
import { v4 as uuidv4 } from 'uuid';
import { getPortablePaths } from './paths';
import { queryAll, queryOne, runQuery } from './db';
import { sanitizeProxy } from '../shared/proxyUtils';
import { syncProfileState } from './browserManager';
import {
  CookieItem,
  Profile,
  ProfileExportFormat,
  ProfileExportOptions,
  ProfileImportInspectResult,
  ProfileImportResult,
  ProxyItem,
  ProxyType,
} from '../renderer/types';

export interface ExportedProxyPayload {
  name: string;
  type: ProxyType;
  host: string;
  port: number;
  username: string | null;
  password: string | null;
  change_url: string | null;
}

export interface ExportedProfileItem {
  profile: Omit<Profile, 'status' | 'cdp_port' | 'ws_endpoint'>;
  proxy: ExportedProxyPayload | null;
  cookies: CookieItem[];
  openTabs: string[];
  dataDirInArchive?: string;
}

export interface ExportBundleManifest {
  app: 'AntyBrowser';
  schemaVersion: 1;
  exportedAt: string;
  format: ProfileExportFormat;
  items: ExportedProfileItem[];
}

export interface EncryptedEnvelope {
  app: 'AntyBrowser';
  encrypted: true;
  version: 1;
  innerFormat: ProfileExportFormat;
  alg: 'aes-256-gcm';
  kdf: 'pbkdf2-sha256';
  iterations: number;
  salt: string;
  iv: string;
  authTag: string;
  payload: string;
}

const KDF_ITERATIONS = 100000;

const LOCK_FILENAMES = new Set([
  'singletonlock',
  'singletoncookie',
  'singletonsocket',
  'parent.lock',
  '.parentlock',
  'lockfile',
  'lock',
]);

const CACHE_DIR_NAMES = new Set([
  'cache',
  'code cache',
  'gpucache',
  'grshadercache',
  'shadercache',
  'dawncache',
  'dawngraphitecache',
  'dawnwebgpucache',
  'graphitedawncache',
  'crashpad',
  'browsermetrics',
  'cachestorage',
  'scriptcache',
  'cache2',
  'startupcache',
  'shader-cache',
  'thumbnails',
]);

/**
 * Encrypt raw export buffer using AES-256-GCM + PBKDF2-SHA256
 */
export function encryptExportBuffer(
  plainBuffer: Buffer,
  innerFormat: ProfileExportFormat,
  password: string
): Buffer {
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const key = crypto.pbkdf2Sync(password, salt, KDF_ITERATIONS, 32, 'sha256');

  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plainBuffer), cipher.final()]);
  const authTag = cipher.getAuthTag();

  const envelope: EncryptedEnvelope = {
    app: 'AntyBrowser',
    encrypted: true,
    version: 1,
    innerFormat,
    alg: 'aes-256-gcm',
    kdf: 'pbkdf2-sha256',
    iterations: KDF_ITERATIONS,
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    authTag: authTag.toString('base64'),
    payload: encrypted.toString('base64'),
  };

  return Buffer.from(JSON.stringify(envelope, null, 2), 'utf-8');
}

/**
 * Decrypt an AntyBrowser encrypted envelope back to raw buffer
 */
export function decryptExportEnvelope(envelope: EncryptedEnvelope, password: string): Buffer {
  if (!password) {
    throw new Error('PASSWORD_REQUIRED');
  }

  try {
    const salt = Buffer.from(envelope.salt, 'base64');
    const iv = Buffer.from(envelope.iv, 'base64');
    const authTag = Buffer.from(envelope.authTag, 'base64');
    const ciphertext = Buffer.from(envelope.payload, 'base64');
    const iterations = envelope.iterations || KDF_ITERATIONS;

    const key = crypto.pbkdf2Sync(password, salt, iterations, 32, 'sha256');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(authTag);

    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch (err) {
    throw new Error('Неверный пароль или повреждённый файл экспорта.');
  }
}

/**
 * Determine whether a file inside a profile directory should be included in ZIP export
 */
export function shouldIncludeProfilePath(relPath: string, includeCache: boolean): boolean {
  const normalized = relPath.replace(/\\/g, '/');
  const segments = normalized.split('/').filter(Boolean).map((s) => s.toLowerCase());
  if (segments.length === 0) return false;

  const fileName = segments[segments.length - 1];
  if (LOCK_FILENAMES.has(fileName)) return false;

  // Generated automatically on Chromium launch
  if (segments[0] === 'anty_stealth_extension') return false;

  if (!includeCache) {
    for (const seg of segments) {
      if (CACHE_DIR_NAMES.has(seg)) return false;
    }
  }

  return true;
}

function collectProfileFiles(
  baseDir: string,
  currentDir: string,
  includeCache: boolean,
  out: { absPath: string; relPath: string }[]
): void {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(currentDir, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    const absPath = path.join(currentDir, entry.name);
    const relPath = path.relative(baseDir, absPath).replace(/\\/g, '/');

    if (!shouldIncludeProfilePath(relPath, includeCache)) {
      continue;
    }

    if (entry.isDirectory()) {
      collectProfileFiles(baseDir, absPath, includeCache, out);
    } else if (entry.isFile()) {
      out.push({ absPath, relPath });
    }
  }
}

function readJsonArraySafe<T>(filePath: string): T[] {
  if (!fs.existsSync(filePath)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function buildExportedItem(profileRow: Profile, format: ProfileExportFormat): ExportedProfileItem {
  const paths = getPortablePaths();
  const profileDir = path.join(paths.profilesDir, profileRow.id);

  const tags: string[] = Array.isArray(profileRow.tags)
    ? profileRow.tags
    : typeof profileRow.tags === 'string'
    ? (() => {
        try {
          return JSON.parse(profileRow.tags);
        } catch {
          return [];
        }
      })()
    : [];

  let proxyPayload: ExportedProxyPayload | null = null;
  if (profileRow.proxy_id) {
    const proxyRow = queryOne<ProxyItem>('SELECT * FROM proxies WHERE id = ?', [profileRow.proxy_id]);
    if (proxyRow) {
      const clean = sanitizeProxy(proxyRow);
      proxyPayload = {
        name: proxyRow.name || `${clean.host}:${clean.port}`,
        type: clean.type,
        host: clean.host,
        port: clean.port,
        username: clean.username ?? null,
        password: clean.password ?? null,
        change_url: proxyRow.change_url ?? null,
      };
    }
  }

  const cookies = readJsonArraySafe<CookieItem>(path.join(profileDir, 'cookies.json'));
  const openTabs = readJsonArraySafe<string>(path.join(profileDir, 'open_tabs.json'));

  const cleanProfile: Omit<Profile, 'status' | 'cdp_port' | 'ws_endpoint'> = {
    id: profileRow.id,
    name: profileRow.name,
    group_name: profileRow.group_name || '',
    tags,
    os: profileRow.os || 'windows',
    browser_type: profileRow.browser_type || 'chromium',
    proxy_id: profileRow.proxy_id || null,
    user_agent: profileRow.user_agent || '',
    screen_width: profileRow.screen_width || 1920,
    screen_height: profileRow.screen_height || 1080,
    screen_color_depth: profileRow.screen_color_depth || 24,
    device_pixel_ratio: profileRow.device_pixel_ratio || 1.0,
    canvas_mode: profileRow.canvas_mode || 'noise',
    canvas_noise_seed: profileRow.canvas_noise_seed || 12345,
    webgl_mode: profileRow.webgl_mode || 'noise',
    webgl_vendor: profileRow.webgl_vendor || 'Google Inc. (NVIDIA)',
    webgl_renderer: profileRow.webgl_renderer || '',
    audio_mode: profileRow.audio_mode || 'noise',
    audio_noise_seed: profileRow.audio_noise_seed || 54321,
    webrtc_mode: profileRow.webrtc_mode || 'proxy',
    webrtc_public_ip: profileRow.webrtc_public_ip ?? null,
    timezone_mode: profileRow.timezone_mode || 'auto',
    timezone_id: profileRow.timezone_id || 'Europe/Moscow',
    geolocation_mode: profileRow.geolocation_mode || 'auto',
    latitude: profileRow.latitude ?? null,
    longitude: profileRow.longitude ?? null,
    accuracy: profileRow.accuracy ?? 50,
    language: profileRow.language || 'ru-RU,ru;q=0.9,en-US;q=0.8,en;q=0.7',
    cpu_cores: profileRow.cpu_cores || 8,
    memory_gb: profileRow.memory_gb || 16,
    notes: profileRow.notes || '',
    custom_flags: profileRow.custom_flags || '',
    mozilla_vpn: Boolean(profileRow.mozilla_vpn),
    created_at: profileRow.created_at,
    updated_at: profileRow.updated_at,
  };

  return {
    profile: cleanProfile,
    proxy: proxyPayload,
    cookies,
    openTabs,
    dataDirInArchive: format === 'zip' ? `profiles/${profileRow.id}` : undefined,
  };
}

/**
 * Build export buffer (JSON or ZIP, optionally encrypted) for selected profiles
 */
export async function buildProfilesExportBuffer(options: ProfileExportOptions): Promise<{
  buffer: Buffer;
  exportedCount: number;
  encrypted: boolean;
}> {
  if (!options.profileIds || options.profileIds.length === 0) {
    throw new Error('Не выбрано ни одного профиля для экспорта.');
  }

  const paths = getPortablePaths();
  const format: ProfileExportFormat = options.format === 'zip' ? 'zip' : 'json';
  const includeCache = Boolean(options.includeCache);
  const items: ExportedProfileItem[] = [];

  for (const id of options.profileIds) {
    const profileRow = queryOne<Profile>('SELECT * FROM profiles WHERE id = ?', [id]);
    if (!profileRow) continue;

    // Flush live cookies & tabs if profile is currently running
    await syncProfileState(id).catch(() => {});

    items.push(buildExportedItem(profileRow, format));
  }

  if (items.length === 0) {
    throw new Error('Указанные профили не найдены в базе данных.');
  }

  const manifest: ExportBundleManifest = {
    app: 'AntyBrowser',
    schemaVersion: 1,
    exportedAt: new Date().toISOString(),
    format,
    items,
  };

  let plainBuffer: Buffer;
  if (format === 'json') {
    plainBuffer = Buffer.from(JSON.stringify(manifest, null, 2), 'utf-8');
  } else {
    const zip = new AdmZip();
    zip.addFile('manifest.json', Buffer.from(JSON.stringify(manifest, null, 2), 'utf-8'));

    for (const item of items) {
      const srcDir = path.join(paths.profilesDir, item.profile.id);
      const archiveBase = item.dataDirInArchive || `profiles/${item.profile.id}`;
      if (fs.existsSync(srcDir)) {
        const files: { absPath: string; relPath: string }[] = [];
        collectProfileFiles(srcDir, srcDir, includeCache, files);

        for (const f of files) {
          try {
            const content = fs.readFileSync(f.absPath);
            zip.addFile(`${archiveBase}/${f.relPath}`, content);
          } catch {
            // Skip files temporarily locked by OS/browser
          }
        }
      }
    }

    plainBuffer = zip.toBuffer();
  }

  const trimmedPassword = options.password?.trim() || '';
  if (trimmedPassword.length > 0) {
    return {
      buffer: encryptExportBuffer(plainBuffer, format, trimmedPassword),
      exportedCount: items.length,
      encrypted: true,
    };
  }

  return {
    buffer: plainBuffer,
    exportedCount: items.length,
    encrypted: false,
  };
}

/**
 * Export selected profiles directly to a file on disk
 */
export async function exportProfilesToFile(
  filePath: string,
  options: ProfileExportOptions
): Promise<{ exportedCount: number; encrypted: boolean; sizeBytes: number }> {
  const { buffer, exportedCount, encrypted } = await buildProfilesExportBuffer(options);
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(filePath, buffer);
  return {
    exportedCount,
    encrypted,
    sizeBytes: buffer.length,
  };
}

function isZipBuffer(buf: Buffer): boolean {
  return buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04;
}

function extractManifestFromPlainZip(buf: Buffer): { manifest: ExportBundleManifest; zip: AdmZip } {
  const zip = new AdmZip(buf);
  const manifestEntry = zip.getEntry('manifest.json');
  if (!manifestEntry) {
    throw new Error('В ZIP-архиве отсутствует файл manifest.json.');
  }
  const raw = manifestEntry.getData().toString('utf-8');
  const parsed = JSON.parse(raw);
  if (parsed?.app !== 'AntyBrowser' || !Array.isArray(parsed.items)) {
    throw new Error('Некорректный формат manifest.json внутри архива.');
  }
  return { manifest: parsed as ExportBundleManifest, zip };
}

function parsePlainJsonManifest(rawText: string): ExportBundleManifest {
  const parsed = JSON.parse(rawText);
  if (parsed?.app === 'AntyBrowser' && Array.isArray(parsed.items)) {
    return parsed as ExportBundleManifest;
  }
  // Support single-item raw export fallback
  if (parsed && parsed.profile && parsed.profile.name) {
    return {
      app: 'AntyBrowser',
      schemaVersion: 1,
      exportedAt: new Date().toISOString(),
      format: 'json',
      items: [parsed],
    };
  }
  throw new Error('Файл не является корректным экспортом профилей AntyBrowser.');
}

/**
 * Inspect an export file/buffer before importing (detects format, encryption, profile count & names)
 */
export function inspectImportBuffer(buffer: Buffer, filePath?: string): ProfileImportInspectResult {
  const baseInfo = {
    filePath,
    fileName: filePath ? path.basename(filePath) : undefined,
  };

  try {
    if (isZipBuffer(buffer)) {
      const { manifest } = extractManifestFromPlainZip(buffer);
      return {
        ...baseInfo,
        valid: true,
        encrypted: false,
        innerFormat: 'zip',
        profileCount: manifest.items.length,
        profileNames: manifest.items.map((it) => it.profile?.name || 'Без названия'),
      };
    }

    const text = buffer.toString('utf-8');
    const parsed = JSON.parse(text);

    if (parsed?.app === 'AntyBrowser' && parsed?.encrypted === true) {
      return {
        ...baseInfo,
        valid: true,
        encrypted: true,
        innerFormat: parsed.innerFormat || 'json',
      };
    }

    const manifest = parsePlainJsonManifest(text);
    return {
      ...baseInfo,
      valid: true,
      encrypted: false,
      innerFormat: 'json',
      profileCount: manifest.items.length,
      profileNames: manifest.items.map((it) => it.profile?.name || 'Без названия'),
    };
  } catch (err: any) {
    return {
      ...baseInfo,
      valid: false,
      encrypted: false,
      error: err.message || 'Не удалось прочитать файл импорта.',
    };
  }
}

export function inspectImportFile(filePath: string): ProfileImportInspectResult {
  if (!fs.existsSync(filePath)) {
    return {
      valid: false,
      encrypted: false,
      filePath,
      fileName: path.basename(filePath),
      error: 'Файл не найден.',
    };
  }
  const buffer = fs.readFileSync(filePath);
  return inspectImportBuffer(buffer, filePath);
}

/**
 * Resolve existing proxy or insert a new one cleanly
 */
function resolveOrCreateProxy(proxyData: ExportedProxyPayload | null): {
  proxyId: string | null;
  created: boolean;
  reused: boolean;
} {
  if (!proxyData || !proxyData.host || !proxyData.port) {
    return { proxyId: null, created: false, reused: false };
  }

  const clean = sanitizeProxy({
    type: proxyData.type || 'http',
    host: proxyData.host,
    port: proxyData.port,
    username: proxyData.username ?? null,
    password: proxyData.password ?? null,
    change_url: proxyData.change_url ?? null,
  });

  const existingAll = queryAll<ProxyItem>(
    'SELECT * FROM proxies WHERE type = ? AND host = ? AND port = ?',
    [clean.type, clean.host, clean.port]
  );

  const match = existingAll.find(
    (p) =>
      (p.username || '') === (clean.username || '') &&
      (p.password || '') === (clean.password || '')
  );

  if (match) {
    return { proxyId: match.id, created: false, reused: true };
  }

  const newProxyId = uuidv4();
  const now = new Date().toISOString();
  runQuery(
    `INSERT INTO proxies (
      id, name, type, host, port, username, password, change_url, status, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'untested', ?)`,
    [
      newProxyId,
      proxyData.name || `${clean.host}:${clean.port}`,
      clean.type,
      clean.host,
      clean.port,
      clean.username ?? null,
      clean.password ?? null,
      proxyData.change_url ?? null,
      now,
    ]
  );

  return { proxyId: newProxyId, created: true, reused: false };
}

/**
 * Pick a non-conflicting profile name when importing as a new profile
 */
function resolveUniqueProfileName(desiredName: string): string {
  const existingRows = queryAll<{ name: string }>('SELECT name FROM profiles');
  const existingNames = new Set(existingRows.map((r) => r.name));

  if (!existingNames.has(desiredName)) {
    return desiredName;
  }

  const baseImport = `${desiredName} (Импорт)`;
  if (!existingNames.has(baseImport)) {
    return baseImport;
  }

  let idx = 2;
  while (existingNames.has(`${desiredName} (Импорт ${idx})`)) {
    idx++;
  }
  return `${desiredName} (Импорт ${idx})`;
}

/**
 * Safely extract profile directory entries from ZIP (prevents Zip Slip traversal)
 */
function extractArchiveProfileDir(zip: AdmZip, archivePrefix: string, destDir: string): void {
  const normalizedPrefix = archivePrefix.replace(/\\/g, '/').replace(/\/+$/, '') + '/';
  const resolvedBase = path.resolve(destDir);

  if (!fs.existsSync(resolvedBase)) {
    fs.mkdirSync(resolvedBase, { recursive: true });
  }

  for (const entry of zip.getEntries()) {
    if (entry.isDirectory) continue;
    const entryName = entry.entryName.replace(/\\/g, '/');
    if (!entryName.startsWith(normalizedPrefix)) continue;

    const relPath = entryName.slice(normalizedPrefix.length);
    if (!relPath) continue;

    const targetPath = path.resolve(resolvedBase, relPath);
    if (!targetPath.startsWith(resolvedBase + path.sep)) {
      // Zip Slip protection: ignore escaping paths
      continue;
    }

    const parentDir = path.dirname(targetPath);
    if (!fs.existsSync(parentDir)) {
      fs.mkdirSync(parentDir, { recursive: true });
    }
    fs.writeFileSync(targetPath, entry.getData());
  }
}

/**
 * Import profiles from an export buffer (JSON or ZIP, plain or encrypted)
 */
export function importProfilesFromBuffer(buffer: Buffer, password?: string): ProfileImportResult {
  let plainBuffer = buffer;
  let detectedFormat: ProfileExportFormat = isZipBuffer(buffer) ? 'zip' : 'json';

  if (detectedFormat === 'json') {
    const rawText = buffer.toString('utf-8');
    let parsed: any;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      throw new Error('Файл повреждён или имеет неподдерживаемый формат.');
    }

    if (parsed?.app === 'AntyBrowser' && parsed?.encrypted === true) {
      const trimmedPass = password?.trim() || '';
      plainBuffer = decryptExportEnvelope(parsed as EncryptedEnvelope, trimmedPass);
      detectedFormat = isZipBuffer(plainBuffer) ? 'zip' : (parsed.innerFormat || 'json');
    }
  }

  let manifest: ExportBundleManifest;
  let zipInstance: AdmZip | null = null;

  if (detectedFormat === 'zip' || isZipBuffer(plainBuffer)) {
    const extracted = extractManifestFromPlainZip(plainBuffer);
    manifest = extracted.manifest;
    zipInstance = extracted.zip;
  } else {
    manifest = parsePlainJsonManifest(plainBuffer.toString('utf-8'));
  }

  const paths = getPortablePaths();
  const importedProfiles: Profile[] = [];
  const errors: string[] = [];
  let createdProxiesCount = 0;
  let reusedProxiesCount = 0;

  for (const item of manifest.items) {
    try {
      if (!item?.profile) {
        errors.push('Пропущена запись профиля без метаданных.');
        continue;
      }

      const srcProfile = item.profile;
      const newId = uuidv4();
      const now = new Date().toISOString();
      const finalName = resolveUniqueProfileName(srcProfile.name || 'Импортированный профиль');

      const proxyResult = resolveOrCreateProxy(item.proxy || null);
      if (proxyResult.created) createdProxiesCount++;
      if (proxyResult.reused) reusedProxiesCount++;

      const tagsArr = Array.isArray(srcProfile.tags) ? srcProfile.tags : [];
      const tagsJson = JSON.stringify(tagsArr);
      const mozillaVpnInt = srcProfile.mozilla_vpn ? 1 : 0;

      runQuery(
        `INSERT INTO profiles (
          id, name, group_name, tags, os, browser_type, proxy_id,
          user_agent, screen_width, screen_height, screen_color_depth, device_pixel_ratio,
          canvas_mode, canvas_noise_seed, webgl_mode, webgl_vendor, webgl_renderer,
          audio_mode, audio_noise_seed, webrtc_mode, webrtc_public_ip,
          timezone_mode, timezone_id, geolocation_mode, latitude, longitude, accuracy,
          language, cpu_cores, memory_gb, notes, custom_flags, mozilla_vpn, created_at, updated_at
        ) VALUES (
          ?, ?, ?, ?, ?, ?, ?,
          ?, ?, ?, ?, ?,
          ?, ?, ?, ?, ?,
          ?, ?, ?, ?,
          ?, ?, ?, ?, ?, ?,
          ?, ?, ?, ?, ?, ?, ?, ?
        )`,
        [
          newId,
          finalName,
          srcProfile.group_name || '',
          tagsJson,
          srcProfile.os || 'windows',
          srcProfile.browser_type || 'chromium',
          proxyResult.proxyId,
          srcProfile.user_agent || '',
          srcProfile.screen_width || 1920,
          srcProfile.screen_height || 1080,
          srcProfile.screen_color_depth || 24,
          srcProfile.device_pixel_ratio || 1.0,
          srcProfile.canvas_mode || 'noise',
          srcProfile.canvas_noise_seed || 12345,
          srcProfile.webgl_mode || 'noise',
          srcProfile.webgl_vendor || 'Google Inc. (NVIDIA)',
          srcProfile.webgl_renderer || 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3070 Direct3D11 vs_5_0 ps_5_0, D3D11)',
          srcProfile.audio_mode || 'noise',
          srcProfile.audio_noise_seed || 54321,
          srcProfile.webrtc_mode || 'proxy',
          srcProfile.webrtc_public_ip ?? null,
          srcProfile.timezone_mode || 'auto',
          srcProfile.timezone_id || 'Europe/Moscow',
          srcProfile.geolocation_mode || 'auto',
          srcProfile.latitude ?? null,
          srcProfile.longitude ?? null,
          srcProfile.accuracy ?? 50,
          srcProfile.language || 'ru-RU,ru;q=0.9,en-US;q=0.8,en;q=0.7',
          srcProfile.cpu_cores || 8,
          srcProfile.memory_gb || 16,
          srcProfile.notes || '',
          srcProfile.custom_flags || '',
          mozillaVpnInt,
          now,
          now,
        ]
      );

      const destDir = path.join(paths.profilesDir, newId);
      if (!fs.existsSync(destDir)) {
        fs.mkdirSync(destDir, { recursive: true });
      }

      if (zipInstance && item.dataDirInArchive) {
        extractArchiveProfileDir(zipInstance, item.dataDirInArchive, destDir);
      }

      if (Array.isArray(item.cookies) && item.cookies.length > 0) {
        fs.writeFileSync(path.join(destDir, 'cookies.json'), JSON.stringify(item.cookies, null, 2), 'utf-8');
      }

      if (Array.isArray(item.openTabs) && item.openTabs.length > 0) {
        fs.writeFileSync(path.join(destDir, 'open_tabs.json'), JSON.stringify(item.openTabs, null, 2), 'utf-8');
      }

      const saved = queryOne<Profile>('SELECT * FROM profiles WHERE id = ?', [newId]);
      if (saved) {
        importedProfiles.push({
          ...saved,
          mozilla_vpn: Boolean(saved.mozilla_vpn),
          tags: tagsArr,
          status: 'stopped',
        });
      }
    } catch (err: any) {
      errors.push(`Ошибка импорта профиля "${item?.profile?.name || '?'}": ${err.message}`);
    }
  }

  return {
    success: importedProfiles.length > 0,
    importedCount: importedProfiles.length,
    createdProxiesCount,
    reusedProxiesCount,
    profiles: importedProfiles,
    errors,
  };
}

/**
 * Import profiles from a file on disk
 */
export function importProfilesFromFile(filePath: string, password?: string): ProfileImportResult {
  if (!fs.existsSync(filePath)) {
    throw new Error('Файл импорта не найден.');
  }
  const buffer = fs.readFileSync(filePath);
  return importProfilesFromBuffer(buffer, password);
}
