# Установка и автопродление на Apple TV

Комплект подписывает IPA сертификатом Apple Development и устанавливает приложение на спаренную Apple TV. LaunchAgent проверяет профиль раз в час, а после ошибок повторяет попытки через 1, 2, 4 и затем каждые 8 часов. Для защиты просмотра он ждёт, пока процесс приложения закроется, если до окончания профиля больше 12 часов. В последние 12 часов продление продолжается, чтобы приложение не истекло. Автоматизация не будит Apple TV.

## Что нужно

- Mac с Xcode и tvOS SDK. Для скриптов также нужен Python 3.
- Apple Account, добавленный в Xcode → Settings → Accounts. Для бесплатной Personal Team создайте сертификат Apple Development в Xcode. Выберите аккаунт и Team, затем откройте Signing & Capabilities у tvOS target и нажмите **Try Again**. Установщик проверит инструменты, но не создаёт сертификат без вашего участия.
- Apple TV, добавленная в Xcode → Window → Devices and Simulators и подтверждённая на экране телевизора. Автоопределение работает, если подключена ровно одна Apple TV. Setup разрешает Xcode зарегистрировать устройство через ваш аккаунт. Если это не сработает, откройте Devices and Simulators и нажмите **Use for Development**.
- Bundle ID, который принадлежит вашей Personal Team. Выберите уникальный reverse-DNS ID. Например, замените `com.example.reacttube` на собственный домен в обратном порядке. Top Shelf получает `${bundle-id}.topshelf`.

Исходный пакет не содержит Apple Account, Team ID, ID приставки, pairing-файлов или секретов. Xcode использует учётную запись, уже выбранную вами в системе. Setup хранит Bundle ID, Team ID и ID приставки в `~/Library/Application Support/ReactTubeCommunityRenewal/config.json` с правами `0600`. Каталог имеет права `0700`. Данные не требуют root.

## Установить из полного пакета

Если у вас архив `ReactTube-4K-rus-Mac.zip`, перейдите в папку `dist` и проверьте файл:

```sh
cd dist && shasum -a 256 -c SHA256SUMS
```

Используйте `dist/ReactTube-4K-rus-unsigned.ipa` только после успешной проверки. Пересобирать приложение не нужно.

## Получить исходники

Скачайте архив исходников релиза или клонируйте репозиторий:

```sh
git clone https://github.com/Ruslan-mad/ReactTube-4K-rus.git
cd ReactTube-4K-rus
```

## Собрать IPA из исходников

Откройте репозиторий в Codex и попросите:

> Собери локально tvOS IPA без подписи командой `scripts/build-community.sh`. Не добавляй подпись и не устанавливай приложение. Проверь структуру IPA и сообщи точный путь и SHA-256.

Либо выполните самостоятельно из корня репозитория:

```sh
scripts/build-community.sh
shasum -a 256 dist/ReactTube-4K-rus-unsigned.ipa
```

Скрипт собирает нейтральные Bundle ID `com.reacttube.community` и `com.reacttube.community.topshelf`. Setup перепишет оба ID перед подписью на ваши.

## Проверить и установить

1. В Xcode выберите свой Apple Account. Спарьте Apple TV через Devices and Simulators. Возьмите Team ID из Xcode → Settings → Accounts → Team. Не вставляйте пароль или код подтверждения в команду.
2. Сначала выполните безопасную проверку. `--device-udid auto` разрешён только при одной доступной спаренной Apple TV:

```sh
python3 installer/setup.py setup \
  --bundle-id com.example.reacttube \
  --team-id YOUR_TEAM_ID \
  --device-udid auto \
  --ipa dist/ReactTube-4K-rus-unsigned.ipa \
  --dry-run
```

Если устройств несколько, замените `auto` на ID из Devices and Simulators. Поддерживаются 40 шестнадцатеричных знаков и современный формат `8hex-16hex`.

3. После успешной проверки повторите команду без `--dry-run`. Установщик проверит IPA и Top Shelf, сохранит файлы с правами пользователя, установит приложение без открытия и добавит LaunchAgent. Перед подписью он задаст общую Keychain access group и service в Info.plist приложения и Top Shelf. Собственная группа каждого target остаётся первой в entitlements. Пароли в Keychain не записываются.

Если Xcode не создал профиль, проверьте аккаунт, Team и регистрацию Apple TV. Первичная установка не открывает приложение. При ошибке чистого setup LaunchAgent не появится. Исправьте причину и повторите setup. При ошибке повторного setup прежние настройки и LaunchAgent восстанавливаются. Если приставка спит, попытка завершится без пробуждения. LaunchAgent повторит её позже.

## Управление

Отключить и удалить только LaunchAgent:

```sh
python3 installer/setup.py remove
```

Удалить LaunchAgent, конфигурацию, состояние, логи и staged IPA:

```sh
python3 installer/setup.py remove --purge
```

Проверить агент и журнал можно так:

```sh
launchctl print gui/$(id -u)/org.reacttube.community.renewal
tail -n 50 "$HOME/Library/Application Support/ReactTubeCommunityRenewal/logs/renewal.log"
```

Временно выключить агент, сохранив настройки:

```sh
launchctl bootout gui/$(id -u) "$HOME/Library/LaunchAgents/org.reacttube.community.renewal.plist"
```

Повторите полную команду setup с теми же параметрами, чтобы включить агент снова. Mac должен быть включён, а пользователь должен войти в систему. LaunchAgent работает в пользовательской сессии, без root.

## Проверка без Apple TV

```sh
python3 -m unittest discover -s installer -v
python3 installer/reacttube_renewal.py self-test
```

Тесты проверяют безопасные правила, валидацию и задержки повторов. Они не подписывают, не устанавливают приложения и не связываются с Apple TV.
