# SilentMCP v1.1.0 — План развития и улучшения (`fpdeenjmgchnobcpoohechbapncigjid`)

> **Принципы (незыблемо):** 0 `eval()` / `new Function()`, 0 `chrome.debugger`, 0 удалённого кода, 100% локально (`127.0.0.1` + `0600` токен), строгая изоляция доменов/Privacy Policy от `gadalka.tv`, `lichnyrazbor.ru` и `sanadesk.kz`.

## Что уже есть в v1.0.0
- 11 инструментов (`ping`, `list_tabs`, `open_tab`, `navigate_tab`, `reload_tab`, `activate_tab`, `close_tab`, `read_page`, `extract`, `click`, `fill`, `scroll`, `wait_for`, `capture_tab`).
- Native Messaging Host (`companion/silentmcp-host.mjs`, порты `9355`/`9356`), MCP-сервер (`companion/silentmcp-mcp.mjs`).

## План v1.1.0 (Free — рост органики и стабильности)
1. **Единые порты и автообнаружение:** совместимость `--port` с `9345`/`9346` и `9355`/`9356` (без конфликта с `gadalka-browser` на Air/Pro/Mac 3!).
2. **Новые декларативные действия (0 `eval`):**
   - `select_option` (выбор значения в `<select>` по `value` или видимому тексту),
   - `hover` / `focus` / `press_key` (`Enter`, `Escape`, `Tab`, стрелки),
   - `batch_actions` (цепочка до 10 шагов с паузами и остановкой при первой ошибке),
   - `get_meta` (заголовок, `canonical`, `hreflang`, `JSON-LD` без полного текста страницы — легче в 10× по токенам!),
   - `list_frames` (метаданные `iframe` на странице).
3. **Усиление надёжности:** защита `wait_for` от `MutationObserver`/повторной инъекции, нормализация URL-протоколов (запрет `javascript:`/`chrome://`), расширенный журнал последних 50 команд с фильтром.
4. **Автотесты без браузера:** `tests/companion.test.mjs` (`node --test` на протокол Native Messaging 4-byte LE framing, авторизацию токена, блокировку доменов, лимиты `batch_actions`, все MCP JSON-RPC ответы).

## План Pro (ТОЛЬКО после согласования Вадима и @ag-lawyer до KYC!)
- Кросс-машинная маршрутизация по LAN / Thunderbolt 4.
- Сохранённые макросы и экспорт журнала аудита.
- **Важно (`@ag-lawyer` `#7627`):** не подавать KYC в `Paddle` / `Lemon Squeezy` на РФ-физлицо — вешать на январское **ТОО «SanaDesk» (РК)** или **ИП Грузия (1%)**.
