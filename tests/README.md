# Тести Mini App

```bash
node tests/run.cjs            # усі тести
node tests/run.cjs adjust     # лише тести з "adjust" у назві
```

Потрібен Node і Playwright з Chromium. Тести відкривають `index.html` з тестовою базою;
справжнє API (Cloudflare Worker) заблоковане, тож прод-дані не змінюються.
