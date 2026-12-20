# Коригування боргів, інвентаризація, перенесення залишків — план

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Дати змогу вирівняти поточний сезон до реальності: коригування боргів (по одному і «всі в 0»), інвентаризація складу, і щоб новий сезон не обнуляв склад.

**Architecture:** Усе в `index.html` (Mini App, vanilla JS). Коригування боргу — запис `type:'payment', adj:true` (сума зі знаком), тож боти (`bot.py`, `worker/`) не змінюються. Коригування складу — операції `in`/`out` з `adj:true`; перенесені залишки — `carry:true`.

**Tech Stack:** HTML/vanilla JS; тести — Node + вбудований Playwright (`require('playwright')`), без package.json.

**Spec:** `docs/superpowers/specs/2026-12-20-corrections-design.md`

## Global Constraints
- Не змінювати `bot.py`, `worker/`, архівні дані.
- Тести НІКОЛИ не звертаються до `https://bees-house.bees-house.workers.dev` (прод-база!): route → abort. `telegram.org` теж abort.
- Борг = нараховано − Σ(payment.amount), включно з `adj` — та сама формула, що в ботах.
- |борг| < 0.5 ₴ вважається нулем.
- Тексти українською, як у спеці: «⚖️ Коригування», «⚖️ Закрити всі борги в 0», «📋 Інвентаризація», «Інвентаризація: було X → стало Y», «Залишок з попереднього сезону».

## Review Focus
- Виконавець із переплатою (борг < 0): коригування має бути від'ємним і давати 0 — тест у Task 2/3.
- Дробові ціни (4.5 ₴): «всі в 0» має дати рівно 0, без копійчаних хвостів — тест у Task 3.
- Інвентаризація без змін нічого не записує — тест у Task 4.
- Від'ємний залишок матеріалу при новому сезоні переноситься як `out` — тест у Task 5.
- «Виплачено» на головній/в картці не включає коригування — тест у Task 2.

---

### Task 1: Тестовий каркас

**Files:** Create `tests/run.mjs`, `tests/README.md` (як запускати).

**Interfaces — Produces:** `withApp(db, fn)` — відкриває `index.html` через `http://app.test/` (route fulfill з файлу), сідить `localStorage['ramy_v5']=db` через `addInitScript`, abort для API і telegram.org, авто-accept діалогів (`prompt` → defaultValue); `fn(page)`; `test(name, fn)` + підсумок, exit code 1 при падінні. Хелпер `getDB(page)` → `page.evaluate(()=>DB)`.

- [ ] Step 1: смоук-тест `loads home`: сід з 1 виконавцем, 1 записом рамок → `#h-frames` показує суму рамок.
- [ ] Step 2: `node tests/run.mjs` → PASS.
- [ ] Step 3: commit.

### Task 2: Коригування боргу (один виконавець)

**Files:** Modify `index.html`. Test: `tests/run.mjs`.

**Interfaces — Produces:** `wStats(w)` → додає `adj` (Σ adj-сум); `paid` = лише не-adj; `debt = earned − paid − adj`. `openModal_adjust()`, `updateAdjDebt()`, `saveAdjustment()`; модалка `#m-adjust` з полями `#a-worker`, `#a-amount` (передзаповнене поточним боргом), `#a-date`, `#a-reason`. Запис: `{type:'payment',adj:true,amount,workerId,date,reason}`.

- [ ] Step 1: тести: `adjust zeroes debt` (борг 45 → зберегти з дефолтом → `wStats().debt===0`, запис має `adj:true`); `adjust overpaid` (переплата 20 → amount −20 → 0); `paid excludes adj` (`#h-paid` не змінюється після коригування); `adj row label` (рядок у картці виконавця містить «Коригування»).
- [ ] Step 2: run → FAIL.
- [ ] Step 3: реалізація: пункт «⚖️ Коригування боргу» в `renderAdd`; `recIcon/recTitle/recAmt` для adj (заголовок «⚖️ Коригування», сума зі знаком: додатна → «−X ₴», від'ємна → «+X ₴»); денний підсумок у звіті (`dP`) і в архіві (`archSummary`, `viewArchive`) рахують adj окремо від виплат; `updateDebt` у модалці виплати бере борг із `wStats`.
- [ ] Step 4: run → PASS. Step 5: commit.

### Task 3: «Закрити всі борги в 0»

**Files:** Modify `index.html`. Test: `tests/run.mjs`.

**Interfaces — Consumes:** `wStats`. **Produces:** `closeAllDebts()` — кнопка в Налаштуваннях над «Почати новий сезон»; `confirm` зі списком «Ім'я: борг X ₴ / переплата X ₴»; на кожного з |борг| ≥ 0.5 — adj-запис на точну суму, reason «Закриття боргу в 0»; якщо таких нема — `alert('Усі борги вже 0')`.

- [ ] Step 1: тести: `close all` (3 виконавці: борг 13.5 (дробові ціни), переплата 20, нуль → після: усі `debt` рівно 0, створено 2 записи); `close all cancel` (dismiss confirm → записів не додано).
- [ ] Step 2–5: FAIL → реалізація → PASS → commit.

### Task 4: Інвентаризація складу

**Files:** Modify `index.html`. Test: `tests/run.mjs`.

**Interfaces — Consumes:** `getFinishedQty`, `getWhItemQty`, `FINISHED_PRODUCTS`. **Produces:** `openInventory()`, `saveInventory()`; кнопка «📋 Інвентаризація» в `.hdr` складу; модалка `#m-inventory` з полем `input[data-inv-id="<itemId>"]` на позицію (значення = поточний залишок). Для готової продукції itemId = `fp.id`.

- [ ] Step 1: тести: `inventory adjusts` (Дадан 660 → факт 600; матеріал 0 → 35: створено `out 60` і `in 35` з `adj:true` і note «Інвентаризація: було 660 → стало 600»; `getFinishedQty('dadan')===600`); `inventory no change` (зберегти без змін → операцій не додано).
- [ ] Step 2: FAIL. Step 3: реалізація; в історії складу (`renderWarehouse`) операції з `adj` показуються як «⚖️ Інвентаризація», з `carry` — «📦 Залишок з попереднього сезону». Step 4: PASS. Step 5: commit.

### Task 5: Перенесення залишків при новому сезоні

**Files:** Modify `index.html` (`newSeason`). Test: `tests/run.mjs`.

**Interfaces — Produces:** у `newSeason`, ПЕРЕД обнуленням: зняти залишки всіх позицій (`FINISHED_PRODUCTS` + `DB.warehouse.items`); після `DB.records=[];DB.warehouse.operations=[]` — для кожного залишку ≠ 0 операція `{type: q>0?'in':'out', qty:|q|, carry:true, note:'Залишок з попереднього сезону', date:todayStr()}`. Текст confirm: «залишки складу перенесуться в новий сезон».

- [ ] Step 1: тести: `new season carries stock` (Дадан 660, Маг 1000, матеріал 12 → після нового сезону ті самі числа, борги 0, архів має 1 сезон зі старими записами); `negative stock carried` (матеріал −5 → після −5).
- [ ] Step 2–5: FAIL → реалізація → PASS → commit.

### Task 6: Візуальна перевірка й пуш

- [ ] Скріншоти (iPhone, темна тема як у Telegram) складу з кнопкою, модалки інвентаризації, модалки коригування, налаштувань з «Закрити всі борги в 0».
- [ ] Пуш гілки `claude/debt-corrections`; у `main` — лише після згоди користувача.
