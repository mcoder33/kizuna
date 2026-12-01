# Кизуна для Android

Приложение — оболочка [Trusted Web Activity](https://developer.chrome.com/docs/android/trusted-web-activity) над https://yourkizuna.com. Весь интерфейс приходит с сайта: всё, что выкатили на сайт, сразу есть и на телефоне. Само приложение добавляет:

- значок на рабочем столе и окно без адресной строки;
- ярлык «Записать» по долгому нажатию на значок;
- пункт «Кизуна» в меню «Поделиться»: текст или ссылка попадает в поле записи (`/share` на сайте);
- уведомления сайта как уведомления приложения.

Пакет — `com.yourkizuna.app`, его нельзя поменять: установленные копии обновляются только тем же пакетом и тем же ключом.

Раздаётся APK с сайта: `public/downloads/Kizuna-android.apk`, страница https://yourkizuna.com/public/android-download.html.

## Сборка

Понадобятся JDK 17+ и Android SDK (platform 36, build-tools 36).

```sh
cd android
export JAVA_HOME=/opt/homebrew/opt/openjdk@21 ANDROID_HOME=$HOME/Library/Android/sdk
./gradlew assembleDebug        # app/build/outputs/apk/debug/app-debug.apk
./gradlew assembleDebug -PkizunaHost=stage.example.com   # другой адрес сайта
```

## Ключ подписи

Ключ релиза лежит на Mac владельца: `~/.kizuna-android/release.jks`, алиас `kizuna`. Пароль хранится в Связке ключей macOS: запись `kizuna-android-release`, учётная запись `kizuna-android`. В репозитории ключа нет.

**Сделайте резервную копию папки `~/.kizuna-android` и пароля.** Без этого ключа новые версии не встанут поверх уже установленного приложения: людям придётся удалять его и ставить заново.

Отпечаток SHA-256 ключа записан в `server/android.js` (`RELEASE_CERT_SHA256`). Сайт отдаёт его в https://yourkizuna.com/.well-known/assetlinks.json, и по нему Chrome убирает адресную строку. Переменная `PAGENT_ANDROID_CERT_SHA256` нужна, только если ключей несколько, например при переходе в Google Play с его ключом подписи.

## Новая версия

1. Увеличить `versionCode` и `versionName` в `app/build.gradle.kts`. Интерфейс приходит с сайта, поэтому новая версия APK нужна только при изменениях самой оболочки: значка, ярлыков, «Поделиться».
2. Собрать подписанный APK. `keystore.properties` создаётся на время сборки и сразу удаляется:
   ```sh
   cd android
   export JAVA_HOME=/opt/homebrew/opt/openjdk@21 ANDROID_HOME=$HOME/Library/Android/sdk
   PW=$(security find-generic-password -a kizuna-android -s kizuna-android-release -w)
   (umask 077; printf 'storeFile=%s\nstorePassword=%s\nkeyAlias=kizuna\nkeyPassword=%s\n' "$HOME/.kizuna-android/release.jks" "$PW" "$PW" > keystore.properties)
   ./gradlew assembleRelease; rm -f keystore.properties
   $ANDROID_HOME/build-tools/36.0.0/apksigner verify --print-certs app/build/outputs/apk/release/app-release.apk
   ```
3. Скопировать `app/build/outputs/apk/release/app-release.apk` в `public/downloads/Kizuna-android.apk` и обновить его строку в `public/downloads/SHA256SUMS` (`shasum -a 256`). Тест `tests/android.test.js` проверяет, что сумма совпадает.
4. Для Google Play: `./gradlew bundleRelease` соберёт `.aab`. В `PAGENT_ANDROID_CERT_SHA256` нужно перечислить через запятую отпечаток этого ключа и ключа подписи Google Play (Play Console → «Целостность приложения»).
