import java.util.Properties

plugins { id("com.android.application") }

// Приложение — оболочка Trusted Web Activity над сайтом: весь интерфейс живёт
// на сервере, поэтому всё, что выкатили на сайт, сразу есть и на телефоне.
// Адрес можно подменить для стенда: ./gradlew assembleDebug -PkizunaHost=…
val kizunaHost = (findProperty("kizunaHost") as String?) ?: "yourkizuna.com"

// Ключ подписи релиза не лежит в репозитории: keystore.properties рядом с
// этим проектом (storeFile, storePassword, keyAlias, keyPassword).
val keystoreFile = rootProject.file("keystore.properties")
val keystore = Properties().apply { if (keystoreFile.exists()) keystoreFile.inputStream().use { load(it) } }

android {
    namespace = "com.yourkizuna.app"
    compileSdk = 36
    buildFeatures { resValues = true }

    defaultConfig {
        applicationId = "com.yourkizuna.app"
        minSdk = 26
        targetSdk = 36
        versionCode = 1
        versionName = "1.0.0"
        manifestPlaceholders["hostName"] = kizunaHost
        manifestPlaceholders["launchUrl"] = "https://$kizunaHost/"
        resValue("string", "captureUrl", "https://$kizunaHost/#today?capture=")
        resValue(
            "string", "assetStatements",
            """[{"relation":["delegate_permission/common.handle_all_urls"],"target":{"namespace":"web","site":"https://$kizunaHost"}}]""",
        )
    }

    signingConfigs {
        if (keystore.containsKey("storeFile")) create("release") {
            storeFile = rootProject.file(keystore.getProperty("storeFile"))
            storePassword = keystore.getProperty("storePassword")
            keyAlias = keystore.getProperty("keyAlias")
            keyPassword = keystore.getProperty("keyPassword")
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.findByName("release")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

dependencies {
    implementation("com.google.androidbrowserhelper:androidbrowserhelper:2.8.0")
}
