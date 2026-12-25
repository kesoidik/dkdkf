# Cloudflare WAF и защита origin Berserk Market

## Почему нельзя просто включить WAF на текущем адресе

Сейчас сайт доступен только на Railway-домене dkdkf-production-3190a98f.up.railway.app. Для подключения Cloudflare в качестве DNS-прокси нужен собственный домен, который можно добавить в Cloudflare и привязать к Railway как Custom Domain. Railway выдаёт для этого CNAME и TXT записи; обе должны быть созданы в DNS-зоне, чтобы Railway проверил домен. См. [Railway: Working with Domains](https://docs.railway.com/networking/domains/working-with-domains).

## Когда будет собственный домен

1. Добавить домен в Cloudflare и делегировать DNS на nameservers Cloudflare.
2. В Railway открыть dkdkf → Settings → Networking → Custom Domain, добавить выбранный hostname.
3. Скопировать из Railway обе записи CNAME и TXT в Cloudflare DNS. На этапе проверки сертификата следовать статусу Railway; после подтверждения включить Cloudflare proxy (orange cloud).
4. Проверить TLS между клиентом, Cloudflare и Railway. Не включать кэширование для /api/*, страниц аккаунта, чатов и других ответов с персональными данными.
5. В Cloudflare включить доступные на выбранном тарифе WAF Managed Rules и настроить rate limiting для входа, регистрации, сброса пароля, API заказов и загрузок. Начинать с challenge/logging и переводить в block после проверки ложных срабатываний.
6. Добавить Cloudflare Request Header Transform Rule: на каждом запросе к origin устанавливать заголовок X-BM-Cloudflare-Origin со случайным секретом. Тот же секрет сохранить в Railway как CLOUDFLARE_ORIGIN_SECRET. Секрет должен быть случайным, длинным, не попадать в код и логи.
7. Проверить custom domain, авторизацию, письма, оплату, загрузки и health-check. После этого прямые запросы к Railway-домену, кроме read-only /api/health, будут отклоняться сервером без origin-заголовка.

## Поддержка origin lock в коде

В сервер добавлен необязательный origin lock. Пока переменная CLOUDFLARE_ORIGIN_SECRET отсутствует, он не меняет работу сайта. После настройки Cloudflare сервер будет сравнивать секрет в X-BM-Cloudflare-Origin через constant-time comparison. Это позволит закрыть прямой доступ к origin и не дать обходить WAF через известный Railway URL.

Не включать origin lock до того, как Cloudflare Transform Rule создана и проверена: неправильный секрет блокирует все обычные обращения к сайту. Исключение для Railway health-check оставлено намеренно.
