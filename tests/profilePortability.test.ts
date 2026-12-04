import assert from 'assert';
import fs from 'fs';
import path from 'path';
import { v4 as uuidv4 } from 'uuid';

const TEST_DIR = path.resolve(__dirname, '../../test_run_export_import');

async function runProfilePortabilityTests() {
  console.log('====================================================');
  console.log('  TEST SUITE 7: Profile Export & Import Test');
  console.log('====================================================');

  if (fs.existsSync(TEST_DIR)) {
    fs.rmSync(TEST_DIR, { recursive: true, force: true });
  }
  fs.mkdirSync(TEST_DIR, { recursive: true });

  process.env.PORTABLE_EXECUTABLE_DIR = TEST_DIR;

  const { initDatabase, queryAll, queryOne, runQuery } = require('../../dist-electron/main/db');
  const { getPortablePaths } = require('../../dist-electron/main/paths');
  const {
    exportProfilesToFile,
    inspectImportFile,
    importProfilesFromFile,
  } = require('../../dist-electron/main/profilePortability');

  const paths = getPortablePaths();
  await initDatabase();

  // 1. Seed a proxy and 2 profiles (Chromium + Firefox Mozilla VPN)
  const proxyId = uuidv4();
  const now = new Date().toISOString();
  runQuery(
    `INSERT INTO proxies (id, name, type, host, port, username, password, change_url, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)`,
    [proxyId, 'Export Test Proxy', 'socks5', '185.10.20.30', 1080, 'puser', 'ppass', null, now]
  );

  const prof1Id = uuidv4();
  const prof2Id = uuidv4();

  runQuery(
    `INSERT INTO profiles (
      id, name, group_name, tags, os, browser_type, proxy_id,
      user_agent, screen_width, screen_height, screen_color_depth, device_pixel_ratio,
      canvas_mode, canvas_noise_seed, webgl_mode, webgl_vendor, webgl_renderer,
      audio_mode, audio_noise_seed, webrtc_mode, webrtc_public_ip,
      timezone_mode, timezone_id, geolocation_mode, latitude, longitude, accuracy,
      language, cpu_cores, memory_gb, notes, custom_flags, mozilla_vpn, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      prof1Id, 'Work Chrome', 'Ads', JSON.stringify(['fb', 'top']), 'windows', 'chromium', proxyId,
      'Mozilla/5.0 Chrome/131', 1920, 1080, 24, 1.0,
      'noise', 77777, 'noise', 'Google Inc.', 'RTX 4070',
      'noise', 88888, 'proxy', null,
      'auto', 'Europe/Moscow', 'auto', null, null, 50,
      'ru-RU', 8, 16, 'Main ad account', '', 0, now, now,
    ]
  );

  runQuery(
    `INSERT INTO profiles (
      id, name, group_name, tags, os, browser_type, proxy_id,
      user_agent, screen_width, screen_height, screen_color_depth, device_pixel_ratio,
      canvas_mode, canvas_noise_seed, webgl_mode, webgl_vendor, webgl_renderer,
      audio_mode, audio_noise_seed, webrtc_mode, webrtc_public_ip,
      timezone_mode, timezone_id, geolocation_mode, latitude, longitude, accuracy,
      language, cpu_cores, memory_gb, notes, custom_flags, mozilla_vpn, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      prof2Id, 'Firefox VPN', 'Privacy', JSON.stringify(['vpn']), 'windows', 'firefox', null,
      'Mozilla/5.0 Firefox/150.0', 2560, 1440, 24, 1.0,
      'noise', 99999, 'real', 'Google Inc.', 'RTX 3070',
      'noise', 44444, 'disable', null,
      'manual', 'Europe/Berlin', 'auto', null, null, 50,
      'en-US', 12, 32, 'Mozilla VPN profile', '', 1, now, now,
    ]
  );

  // Write cookies, open tabs, session files, and cache/lock files to profile dirs
  const p1Dir = path.join(paths.profilesDir, prof1Id);
  const p1Storage = path.join(p1Dir, 'Default', 'Local Storage');
  const p1Cache = path.join(p1Dir, 'Default', 'Cache');
  fs.mkdirSync(p1Storage, { recursive: true });
  fs.mkdirSync(p1Cache, { recursive: true });
  fs.writeFileSync(
    path.join(p1Dir, 'cookies.json'),
    JSON.stringify([{ name: 'sid', value: 'secret_cookie_123', domain: '.example.com', path: '/' }])
  );
  fs.writeFileSync(
    path.join(p1Dir, 'open_tabs.json'),
    JSON.stringify(['https://example.com/dashboard', 'https://whoer.net/'])
  );
  fs.writeFileSync(path.join(p1Storage, 'leveldb.dat'), 'LOCAL_STORAGE_DATA');
  fs.writeFileSync(path.join(p1Cache, 'heavy_cache.bin'), 'SHOULD_BE_EXCLUDED_WHEN_NO_CACHE');
  fs.writeFileSync(path.join(p1Dir, 'SingletonLock'), 'LOCK');

  const p2Dir = path.join(paths.profilesDir, prof2Id);
  fs.mkdirSync(p2Dir, { recursive: true });
  fs.writeFileSync(path.join(p2Dir, 'user.js'), 'user_pref("browser.ipProtection.enable", true);\n');

  // 2. Test JSON Export & Import (reusing existing proxy + creating new profile ID & conflict name)
  const jsonExportPath = path.join(TEST_DIR, 'export_light.json');
  const jsonRes = await exportProfilesToFile(jsonExportPath, {
    profileIds: [prof1Id],
    format: 'json',
  });
  assert.strictEqual(jsonRes.exportedCount, 1);
  assert.strictEqual(jsonRes.encrypted, false);
  assert.ok(fs.existsSync(jsonExportPath));

  const inspectJson = inspectImportFile(jsonExportPath);
  assert.strictEqual(inspectJson.valid, true);
  assert.strictEqual(inspectJson.encrypted, false);
  assert.strictEqual(inspectJson.innerFormat, 'json');
  assert.strictEqual(inspectJson.profileCount, 1);
  assert.deepStrictEqual(inspectJson.profileNames, ['Work Chrome']);

  const importJsonRes = importProfilesFromFile(jsonExportPath);
  assert.strictEqual(importJsonRes.importedCount, 1);
  assert.strictEqual(importJsonRes.reusedProxiesCount, 1, 'Should reuse matching proxy');
  assert.strictEqual(importJsonRes.createdProxiesCount, 0);
  const importedFromJson = importJsonRes.profiles[0];
  assert.notStrictEqual(importedFromJson.id, prof1Id, 'Must generate a new UUID');
  assert.strictEqual(importedFromJson.name, 'Work Chrome (Импорт)', 'Must resolve name collision cleanly');
  assert.strictEqual(importedFromJson.proxy_id, proxyId);
  assert.strictEqual(importedFromJson.canvas_noise_seed, 77777);

  const importedCookies = JSON.parse(
    fs.readFileSync(path.join(paths.profilesDir, importedFromJson.id, 'cookies.json'), 'utf-8')
  );
  assert.strictEqual(importedCookies[0].value, 'secret_cookie_123');
  console.log('[OK] Lightweight JSON export & import verified (proxy reused, new ID & name conflict handled)');

  // 3. Test ZIP Export & Import + Auto-creation of deleted proxy + Cache exclusion
  const zipExportPath = path.join(TEST_DIR, 'export_full.zip');
  const zipRes = await exportProfilesToFile(zipExportPath, {
    profileIds: [prof1Id, prof2Id],
    format: 'zip',
    includeCache: false,
  });
  assert.strictEqual(zipRes.exportedCount, 2);
  assert.strictEqual(zipRes.encrypted, false);

  // Remove original proxy to verify import recreates it cleanly!
  runQuery('DELETE FROM proxies WHERE id = ?', [proxyId]);

  const inspectZip = inspectImportFile(zipExportPath);
  assert.strictEqual(inspectZip.valid, true);
  assert.strictEqual(inspectZip.innerFormat, 'zip');
  assert.strictEqual(inspectZip.profileCount, 2);

  const importZipRes = importProfilesFromFile(zipExportPath);
  assert.strictEqual(importZipRes.importedCount, 2);
  assert.strictEqual(importZipRes.createdProxiesCount, 1, 'Should recreate missing proxy on import');

  const impChrome = importZipRes.profiles.find((p: any) => p.browser_type === 'chromium')!;
  const impFirefox = importZipRes.profiles.find((p: any) => p.browser_type === 'firefox')!;
  assert.ok(impChrome && impFirefox);
  assert.strictEqual(impFirefox.mozilla_vpn, true);
  assert.ok(impChrome.proxy_id && impChrome.proxy_id !== proxyId);

  const recreatedProxy = queryOne('SELECT * FROM proxies WHERE id = ?', [impChrome.proxy_id]);
  assert.strictEqual(recreatedProxy.host, '185.10.20.30');
  assert.strictEqual(recreatedProxy.username, 'puser');

  // Verify LocalStorage & user.js extracted, while Cache & SingletonLock excluded
  const impChromeDir = path.join(paths.profilesDir, impChrome.id);
  assert.strictEqual(
    fs.readFileSync(path.join(impChromeDir, 'Default', 'Local Storage', 'leveldb.dat'), 'utf-8'),
    'LOCAL_STORAGE_DATA'
  );
  assert.strictEqual(
    fs.existsSync(path.join(impChromeDir, 'Default', 'Cache', 'heavy_cache.bin')),
    false,
    'Heavy cache must be excluded when includeCache=false'
  );
  assert.strictEqual(
    fs.existsSync(path.join(impChromeDir, 'SingletonLock')),
    false,
    'Lock files must be excluded from ZIP'
  );
  assert.ok(
    fs.readFileSync(path.join(paths.profilesDir, impFirefox.id, 'user.js'), 'utf-8').includes('browser.ipProtection.enable')
  );
  console.log('[OK] Full ZIP export & import verified (browser data preserved, cache/locks excluded, proxy recreated)');

  // 4. Test Encrypted Export & Import (.anty container with AES-256-GCM)
  const encExportPath = path.join(TEST_DIR, 'export_secret.anty');
  const encRes = await exportProfilesToFile(encExportPath, {
    profileIds: [prof1Id, prof2Id],
    format: 'zip',
    password: 'MyStrongPassword!2026',
    includeCache: false,
  });
  assert.strictEqual(encRes.encrypted, true);

  const inspectEnc = inspectImportFile(encExportPath);
  assert.strictEqual(inspectEnc.valid, true);
  assert.strictEqual(inspectEnc.encrypted, true);
  assert.strictEqual(inspectEnc.innerFormat, 'zip');

  // Missing password must throw PASSWORD_REQUIRED
  assert.throws(() => importProfilesFromFile(encExportPath), /PASSWORD_REQUIRED/);

  // Wrong password must fail
  assert.throws(() => importProfilesFromFile(encExportPath, 'WrongPassword'), /Неверный пароль/);

  // Correct password must succeed
  const importEncRes = importProfilesFromFile(encExportPath, 'MyStrongPassword!2026');
  assert.strictEqual(importEncRes.importedCount, 2);
  console.log('[OK] Password-protected AES-256-GCM (.anty) export & import verified');

  // Cleanup
  fs.rmSync(TEST_DIR, { recursive: true, force: true });
  console.log('[OK] Cleaned up temporary export/import test directory');
  console.log('\n>>> ALL PROFILE EXPORT & IMPORT TESTS PASSED!\n');
}

runProfilePortabilityTests().catch((err) => {
  console.error('Profile Export & Import test failed:', err);
  process.exit(1);
});
