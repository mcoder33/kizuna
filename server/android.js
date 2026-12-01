// Кизуна для Android — оболочка Trusted Web Activity (android/). Сайту здесь
// нужно две вещи: подтвердить приложение и принять «Поделиться».
//
// assetlinks.json говорит Chrome, что приложение с этим пакетом и отпечатком
// ключа подписи — наше: тогда сайт открывается без адресной строки. Отпечатков
// бывает несколько (ключ загрузки и ключ подписи Google Play), поэтому список.
const FINGERPRINT = /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/;
// Отпечаток ключа, которым подписан APK на сайте (public/downloads). Не
// секрет: его видно в любом установленном APK. Сам ключ лежит у владельца.
export const RELEASE_CERT_SHA256 = '49:C7:AC:8D:5C:24:30:B5:6F:03:EE:8C:FE:0D:41:6F:B3:47:94:48:61:99:7A:45:5D:6C:F1:AA:54:88:40:33';

export function parseFingerprints(value = '') {
  return String(value).split(',').map(item => item.trim().toUpperCase()).filter(Boolean).map(item => {
    if (!FINGERPRINT.test(item)) throw new Error('PAGENT_ANDROID_CERT_SHA256: ожидается SHA-256 вида AA:BB:…');
    return item;
  });
}

export function assetLinks({ packageName, fingerprints }) {
  return [{ relation: ['delegate_permission/common.handle_all_urls'], target: { namespace: 'android_app', package_name: packageName, sha256_cert_fingerprints: fingerprints } }];
}

// «Поделиться» присылает заголовок, текст и ссылку порознь; в запись идёт
// одна строка, и ссылка не повторяется, если уже есть в тексте.
export function sharedText({ title, text, url } = {}) {
  const pick = value => typeof value === 'string' ? value.trim() : '';
  const body = pick(text) || pick(title), link = pick(url);
  return (link && !body.includes(link) ? [body, link].filter(Boolean).join(' ') : body).slice(0, 10000);
}
