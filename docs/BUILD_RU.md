# Сборка tvOS из исходников

Нужен Mac с Xcode и tvOS SDK, Node.js версии из `.nvmrc`, npm и CocoaPods.

Из корня комплекта выполните:

```sh
scripts/build-community.sh
```

Скрипт установит зависимости по `package-lock.json` командой `npm ci --legacy-peer-deps`, запустит Expo prebuild и CocoaPods, соберёт tvOS приложение и Top Shelf без подписи. IPA появится в `dist/ReactTube-4K-rus-unsigned.ipa`.

Можно задать другой путь:

```sh
scripts/build-community.sh /полный/путь/к/ReactTube-4K-rus-unsigned.ipa
```

По умолчанию в `app.json` задан нейтральный ID `com.reacttube.community`. Top Shelf использует ID `<app bundle ID>.topshelf`, Keychain service с тем же значением и общий Keychain access group `$(AppIdentifierPrefix)<app bundle ID>.topshelf.shared`. Установщик может заменить только `expo.ios.bundleIdentifier`; производные ID строятся из него.

IPA без подписи нельзя установить на Apple TV. Для установки через Apple ID нужен отдельный этап персональной подписи и provisioning. Этот скрипт не входит в аккаунт, не хранит секреты и не устанавливает приложение на устройство.

Проверки `test/apple-build.test.mjs` для GitHub Actions пропущены с явной пометкой: файлы workflow намеренно не входят в этот комплект. Остальные проверки Apple build запускаются.
