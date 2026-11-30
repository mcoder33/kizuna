# Кизуна для Android

Приложение — оболочка [Trusted Web Activity](https://developer.chrome.com/docs/android/trusted-web-activity) над https://yourkizuna.com. Весь интерфейс приходит с сайта: всё, что выкатили на сайт, сразу есть и на телефоне. Само приложение добавляет:

- значок на рабочем столе и окно без адресной строки;
- ярлык «Записать» по долгому нажатию на значок;
- пункт «Кизуна» в меню «Поделиться»: текст или ссылка попадает в поле записи (`/share` на сайте);
- уведомления сайта как уведомления приложения.

Пакет — `com.yourkizuna.app`. После первой публикации в Google Play его нельзя поменять.

## Сборка

Понадобятся JDK 17+ и Android SDK (platform 36, build-tools 36).

```sh
cd android
export JAVA_HOME=/opt/homebrew/opt/openjdk@21 ANDROID_HOME=$HOME/Library/Android/sdk
./gradlew assembleDebug        # app/build/outputs/apk/debug/app-debug.apk
./gradlew assembleDebug -PkizunaHost=stage.example.com   # другой адрес сайта
```

## Релиз

1. Создать ключ загрузки и сохранить его вне репозитория:
   `keytool -genkeypair -v -keystore kizuna-upload.jks -alias kizuna -keyalg RSA -keysize 4096 -validity 10000`
2. Рядом с этим файлом создать `keystore.properties` (он в `.gitignore`):
   ```
   storeFile=../kizuna-upload.jks
   storePassword=…
   keyAlias=kizuna
   keyPassword=…
   ```
3. `./gradlew bundleRelease` соберёт `app/build/outputs/bundle/release/app-release.aab` для Google Play.
4. Сайт должен подтвердить приложение, иначе Chrome покажет адресную строку. В `.env` на сервере укажите отпечатки SHA-256 ключа загрузки и ключа подписи Google Play (Play Console → «Целостность приложения»), через запятую:
   `PAGENT_ANDROID_CERT_SHA256=AA:BB:…`
   Проверить можно на https://yourkizuna.com/.well-known/assetlinks.json.
   Отпечаток ключа загрузки: `keytool -list -v -keystore kizuna-upload.jks -alias kizuna`.
5. Для каждой новой версии увеличивать `versionCode` в `app/build.gradle.kts`.
