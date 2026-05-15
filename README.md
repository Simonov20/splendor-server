# Splendor multiplayer relay server

Лёгкий Node.js + WebSocket сервер. Не содержит игровой логики — только
ретранслирует состояние от активного игрока к остальным и проверяет
очередь ходов. ~200 строк, без БД.

## Запуск локально (для проверки)

```bash
cd server
npm install
npm start
```

Сервер слушает `ws://localhost:8080`. Откройте `splendor.html` в браузере,
в онлайн-меню введите URL `ws://localhost:8080` — друзья в той же сети
могут подключаться по `ws://ВАШ-IP:8080`.

Для доступа из интернета без деплоя — пробросьте через `ngrok`:

```bash
ngrok http 8080
# скопируйте URL https://abc123.ngrok-free.app и используйте wss://abc123.ngrok-free.app
```

## Деплой на Render (бесплатно, постоянный URL)

1. Залейте папку `server/` в публичный или приватный репозиторий GitHub
2. На https://render.com → **New** → **Web Service**
3. Подключите репо, выберите ветку
4. **Root Directory:** `server` (если репо больше чем сервер)
5. **Runtime:** Node
6. **Build Command:** `npm install`
7. **Start Command:** `npm start`
8. **Instance Type:** Free
9. Создайте — через 2–3 минуты получите URL `https://splendor-xxxx.onrender.com`
10. В игре в поле «URL сервера» введите `wss://splendor-xxxx.onrender.com` (с `wss`, не `https`)

**Минусы free tier:** засыпает после 15 минут простоя, первый запрос потом
~30 секунд просыпается. Для игры с друзьями это терпимо.

## Деплой на Fly.io (без засыпания, бесплатные 3 машины)

```bash
brew install flyctl
fly auth signup
cd server
fly launch          # отвечайте default на всё, регион поближе
fly deploy
```

Получите URL `https://splendor-xxxx.fly.dev` → подключайтесь по `wss://splendor-xxxx.fly.dev`.

## Деплой на Railway

1. https://railway.app → New Project → Deploy from GitHub
2. Выберите репозиторий, **Root Directory:** `server`
3. Variables: ничего добавлять не нужно
4. Settings → Networking → Generate Domain
5. Подключайтесь по `wss://splendor-xxxx.up.railway.app`

## Проверка работы

`https://ВАШ-СЕРВЕР/` отдаёт текстовый статус (число активных комнат, аптайм).
`https://ВАШ-СЕРВЕР/health` отдаёт `ok` — для healthcheck'ов хостинга.

## Безопасность

- Сервер доверяет клиентам по части содержания состояния (это relay, не валидатор).
  Это нормально для друзей; для соревновательной среды нужно делать
  серверную валидацию ходов.
- Сервер проверяет очередь ходов (`updateState` принимается только от
  активного игрока в этом ходе).
- Имена санитизируются (обрезка до 24 символов, удаление контрол-символов).
- Heartbeat ping каждые 30 секунд — мёртвые соединения дропаются.
- Пустые комнаты подчищаются через 30 минут.
