// Кизуна для Android: сайт подтверждает приложение для Chrome
// (assetlinks.json) и принимает «Поделиться» с телефона в поле записи.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from './helpers/http.js';
import { createApp } from '../server/index.js';
import { fakeModelService } from './helpers/fake-model.js';
import crypto from 'node:crypto';
import { parseFingerprints, sharedText, RELEASE_CERT_SHA256 } from '../server/android.js';

for (const name of ['PAGENT_TELEGRAM_BOT_TOKEN', 'PAGENT_TELEGRAM_API_BASE', 'PAGENT_PUBLIC_URL', 'PAGENT_ANDROID_PACKAGE', 'PAGENT_ANDROID_CERT_SHA256']) delete process.env[name];
const FINGERPRINT = Array.from({ length: 32 }, (_, index) => index.toString(16).padStart(2, '0').toUpperCase()).join(':');

function fixture(t, options = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pagent-android-'));
  const app = createApp({ databasePath: path.join(directory, 'test.sqlite'), aiService: fakeModelService(), ...options });
  t.after(async () => { await app.notificationsDelivered?.(); app.accounts.stop(); await app.telegram?.stop?.(); app.database.close(); fs.rmSync(directory, { recursive: true, force: true }); });
  return app;
}

test('assetlinks.json подтверждает приложение по отпечаткам ключей подписи', async t => {
  const app = fixture(t, { androidCertFingerprints: `${FINGERPRINT.toLowerCase()}, ${FINGERPRINT}` });
  const [statement] = (await request(app).get('/.well-known/assetlinks.json').expect(200)).body;
  assert.deepEqual(statement.relation, ['delegate_permission/common.handle_all_urls']);
  assert.deepEqual(statement.target, { namespace: 'android_app', package_name: 'com.yourkizuna.app', sha256_cert_fingerprints: [FINGERPRINT, FINGERPRINT] });
});

test('по умолчанию сайт подтверждает APK со своей страницы загрузки', async t => {
  const [statement] = (await request(fixture(t)).get('/.well-known/assetlinks.json').expect(200)).body;
  assert.deepEqual(statement.target.sha256_cert_fingerprints, [RELEASE_CERT_SHA256]);
});

test('APK лежит на сайте, и его сумма записана в SHA256SUMS', async t => {
  const apk = fs.readFileSync(new URL('../public/downloads/Kizuna-android.apk', import.meta.url));
  const sums = fs.readFileSync(new URL('../public/downloads/SHA256SUMS', import.meta.url), 'utf8');
  assert.match(sums, new RegExp(`^${crypto.createHash('sha256').update(apk).digest('hex')}  Kizuna-android\\.apk$`, 'm'));
  const page = await request(fixture(t)).get('/public/android-download.html').expect(200);
  assert.match(page.text, /href="\/public\/downloads\/Kizuna-android\.apk"/);
});

test('пустой список отпечатков выключает assetlinks.json, а кривой отпечаток не даёт запуститься', async t => {
  await request(fixture(t, { androidCertFingerprints: '' })).get('/.well-known/assetlinks.json').expect(404);
  assert.throws(() => parseFingerprints('AA:BB'), /PAGENT_ANDROID_CERT_SHA256/);
});

test('«Поделиться» открывает «Сегодня» с текстом в поле записи', async t => {
  const app = fixture(t);
  const response = await request(app).get('/share').query({ title: 'Статья', text: 'Прочитать про TWA', url: 'https://example.com/twa' }).expect(302);
  assert.equal(response.headers.location, `/#today?capture=${encodeURIComponent('Прочитать про TWA https://example.com/twa')}`);
  assert.equal((await request(app).get('/share').expect(302)).headers.location, '/');
});

test('ссылка из «Поделиться» не повторяется, а без текста берётся заголовок', () => {
  assert.equal(sharedText({ text: 'Глянь https://example.com/a', url: 'https://example.com/a' }), 'Глянь https://example.com/a');
  assert.equal(sharedText({ title: 'Заголовок', url: 'https://example.com/b' }), 'Заголовок https://example.com/b');
  assert.equal(sharedText({ url: 'https://example.com/c' }), 'https://example.com/c');
  assert.equal(sharedText({ text: ['массив'] }), '');
});

// LauncherActivity из androidbrowserhelper при каждом запуске включает
// ManageDataLauncherActivity. Без объявления в манифесте приложение падало
// сразу при запуске (1.0.0 на Samsung Fold и Pixel Fold с Android 16).
test('манифест объявляет экраны, без которых TWA падает при запуске', () => {
  const manifest = fs.readFileSync(new URL('../android/app/src/main/AndroidManifest.xml', import.meta.url), 'utf8');
  for (const activity of ['LauncherActivity', 'ManageDataLauncherActivity', 'FocusActivity', 'WebViewFallbackActivity'])
    assert.match(manifest, new RegExp(`<activity[^>]+android:name="com\\.google\\.androidbrowserhelper\\.trusted\\.${activity}"`), activity);
  assert.match(manifest, /android:manageSpaceActivity="com\.google\.androidbrowserhelper\.trusted\.ManageDataLauncherActivity"/);
});
