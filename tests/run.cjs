// Тести Mini App. Запуск: node tests/run.cjs [фільтр-назви]
// Відкриває index.html у Chromium з тестовою базою в localStorage.
// Прод-API та telegram.org заблоковані: тести НІКОЛИ не пишуть у справжню базу.
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const HTML = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const tests = [];
const test = (name, fn) => tests.push({ name, fn });

let browser;
async function withApp(db, fn, { dismissConfirm = false, api = null, init = null } = {}) {
  const page = await browser.newPage();
  await page.route('**/*', route => {
    const u = route.request().url();
    if (u.startsWith('http://app.test/')) return route.fulfill({ body: HTML, contentType: 'text/html' });
    // api: локальна підробка сервера (справжній сервер ніколи не викликається)
    if (api && u.includes('workers.dev')) return api(route);
    return route.abort();
  });
  await page.addInitScript(d => { localStorage.setItem('ramy_v5', JSON.stringify(d)); }, db);
  if (init) await init(page);
  page.on('dialog', d => {
    if (d.type() === 'confirm' && dismissConfirm) return d.dismiss();
    return d.type() === 'prompt' ? d.accept(d.defaultValue()) : d.accept();
  });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto('http://app.test/');
  await page.waitForFunction(() => typeof DB !== 'undefined' && DB && document.getElementById('app').style.display === 'flex');
  try { await fn(page); } finally { await page.close(); }
  if (errors.length) throw new Error('Page errors: ' + errors.join('; '));
}
const getDB = page => page.evaluate(() => DB);
const debts = page => page.evaluate(() => Object.fromEntries(DB.workers.map(w => [w.name, wStats(w).debt])));
function eq(a, b, msg) {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${msg || 'not equal'}: got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`);
}

// ── Фікстури ─────────────────────────────────────────────────────────────
const W = (id, name) => ({ id, name, color: '#007aff', prices: { dadan: 4.5, ruta: 3.5, magazynna: 3 } });
const frames = (id, workerId, dadan, ruta = 0, magazynna = 0) =>
  ({ id, date: '2026-12-01', type: 'frames', workerId, dadan, ruta, magazynna, pDadan: 4.5, pRuta: 3.5, pMag: 3 });
const pay = (id, workerId, amount) => ({ id, date: '2026-12-02', type: 'payment', workerId, amount, reason: '' });
const baseDB = (over = {}) => ({
  defaultPrices: { dadan: 4.5, ruta: 3.5, magazynna: 3 },
  workers: [], records: [], warehouse: { items: [], operations: [] }, archives: [], ...over,
});

// ── Task 1: каркас ───────────────────────────────────────────────────────
test('loads home', () => withApp(baseDB({ workers: [W('w1', 'Іван')], records: [frames('r1', 'w1', 10, 2, 3)] }), async page => {
  eq(await page.textContent('#h-frames'), '15', 'frames on home');
}));

// ── Task 2: коригування боргу ────────────────────────────────────────────
const debtDB = () => baseDB({
  workers: [W('w1', 'Іван'), W('w2', 'Петро')],
  records: [frames('r1', 'w1', 10), frames('r2', 'w2', 0, 0, 10), pay('p2', 'w2', 50)],
}); // Іван: борг 45; Петро: нараховано 30, виплачено 50 → переплата 20

async function adjustVia(page, wid) {
  await page.evaluate(() => openModal_adjust());
  await page.selectOption('#a-worker', wid);
  const amount = await page.inputValue('#a-amount');
  await page.click('#m-adjust .bpa');
  return amount;
}

test('adjust zeroes debt', () => withApp(debtDB(), async page => {
  eq(await adjustVia(page, 'w1'), '45', 'prefilled amount');
  eq((await debts(page))['Іван'], 0, 'debt after');
  const rec = (await getDB(page)).records.find(r => r.adj);
  eq([rec.type, rec.amount, rec.workerId], ['payment', 45, 'w1'], 'adj record');
}));

test('adjust overpaid', () => withApp(debtDB(), async page => {
  eq(await adjustVia(page, 'w2'), '-20', 'prefilled amount');
  eq((await debts(page))['Петро'], 0, 'debt after');
}));

test('paid excludes adj', () => withApp(debtDB(), async page => {
  const before = await page.textContent('#h-paid');
  await adjustVia(page, 'w1');
  await page.evaluate(() => renderHome());
  eq(await page.textContent('#h-paid'), before, 'paid on home');
}));

test('adj row label', () => withApp(debtDB(), async page => {
  await adjustVia(page, 'w1');
  await page.evaluate(() => openWDetail('w1'));
  const txt = await page.textContent('#wdetail-body');
  if (!txt.includes('Коригування')) throw new Error('no Коригування in worker detail');
}));

// ── Task 3: закрити всі борги ───────────────────────────────────────────
const closeDB = () => baseDB({
  workers: [W('w1', 'Іван'), W('w2', 'Петро'), W('w3', 'Олег')],
  records: [frames('r1', 'w1', 3), pay('p1', 'w1', 0.0), frames('r2', 'w2', 0, 0, 10), pay('p2', 'w2', 50),
            frames('r3', 'w3', 0, 0, 2), pay('p3', 'w3', 6)],
}); // Іван 13.5 (дробова ціна), Петро −20, Олег 0

test('close all', () => withApp(closeDB(), async page => {
  await page.evaluate(() => closeAllDebts());
  eq(await debts(page), { 'Іван': 0, 'Петро': 0, 'Олег': 0 }, 'debts');
  const adj = (await getDB(page)).records.filter(r => r.adj).map(r => [r.workerId, r.amount]);
  eq(adj, [['w1', 13.5], ['w2', -20]], 'adj records');
}));

test('close all cancel', () => withApp(closeDB(), async page => {
  await page.evaluate(() => closeAllDebts());
  eq((await getDB(page)).records.filter(r => r.adj).length, 0, 'no records');
}, { dismissConfirm: true }));

test('close all button in settings', () => withApp(closeDB(), async page => {
  await page.evaluate(() => goTab('settings'));
  if (!(await page.textContent('#s-settings')).includes('Закрити всі борги в 0')) throw new Error('no button');
}));

// ── Task 4: інвентаризація ──────────────────────────────────────────────
const whDB = () => baseDB({
  workers: [W('w1', 'Іван')],
  records: [frames('r1', 'w1', 660, 0, 1000)],
  warehouse: { items: [{ id: 'm1', name: 'Бочина 230', unit: 'шт' }], operations: [] },
});
const stock = page => page.evaluate(() => ({
  dadan: getFinishedQty('dadan'), ruta: getFinishedQty('ruta'), mag: getFinishedQty('magazynna'), m1: getWhItemQty('m1'),
}));

test('inventory adjusts', () => withApp(whDB(), async page => {
  await page.evaluate(() => openInventory());
  eq(await page.inputValue('input[data-inv-id="fp-dadan"]'), '660', 'prefilled');
  await page.fill('input[data-inv-id="fp-dadan"]', '600');
  await page.fill('input[data-inv-id="m1"]', '35');
  await page.click('#m-inventory .bpa');
  eq(await stock(page), { dadan: 600, ruta: 0, mag: 1000, m1: 35 }, 'stock');
  const ops = (await getDB(page)).warehouse.operations.map(o => [o.itemId, o.type, o.qty, !!o.adj, o.note]);
  eq(ops, [['fp-dadan', 'out', 60, true, 'Інвентаризація: було 660 → стало 600'],
           ['m1', 'in', 35, true, 'Інвентаризація: було 0 → стало 35']], 'ops');
}));

test('inventory no change', () => withApp(whDB(), async page => {
  await page.evaluate(() => openInventory());
  await page.click('#m-inventory .bpa');
  eq((await getDB(page)).warehouse.operations.length, 0, 'no ops');
}));

test('inventory button on warehouse', () => withApp(whDB(), async page => {
  await page.evaluate(() => goTab('warehouse'));
  if (!(await page.textContent('#s-warehouse .hdr')).includes('Інвентаризація')) throw new Error('no button');
}));

// ── Task 5: перенесення залишків ────────────────────────────────────────
test('new season carries stock', () => withApp(whDB(), async page => {
  await page.evaluate(() => { DB.warehouse.operations.push({ id: 'o1', itemId: 'm1', type: 'in', qty: 12, date: '2026-12-01', note: '' }); });
  await page.evaluate(() => newSeason());
  eq(await stock(page), { dadan: 660, ruta: 0, mag: 1000, m1: 12 }, 'stock after new season');
  const db = await getDB(page);
  eq(db.records.length, 0, 'records cleared');
  eq(db.archives.length, 1, 'archived');
  eq(db.archives[0].records.length, 1, 'archive keeps records');
  eq(db.warehouse.operations.every(o => o.carry && o.note === 'Залишок з попереднього сезону'), true, 'carry ops');
  eq((await debts(page))['Іван'], 0, 'debt reset');
}));

test('negative stock carried', () => withApp(whDB(), async page => {
  await page.evaluate(() => { DB.warehouse.operations.push({ id: 'o1', itemId: 'm1', type: 'out', qty: 5, date: '2026-12-01', note: '' }); });
  await page.evaluate(() => newSeason());
  eq((await stock(page)).m1, -5, 'negative carried');
}));

// ── Попередження про відсутність зв'язку ────────────────────────────────
const fakeServer = (db) => route => {
  const r = route.request();
  if (r.method() === 'GET') return route.fulfill({ body: JSON.stringify(db), contentType: 'application/json' });
  return route.fulfill({ body: '{"ok":true}', contentType: 'application/json' });
};
const warnText = page => page.evaluate(() => { const el = document.getElementById('net-warn'); return el && el.offsetParent !== null ? el.textContent : ''; });

test('offline open shows warning', () => withApp(debtDB(), async page => {
  await page.waitForTimeout(300);
  const t = await warnText(page);
  if (!t.includes('Немає зв')) throw new Error('no offline warning, got: ' + t);
}));

test('online open no warning', () => withApp(debtDB(), async page => {
  await page.waitForTimeout(300);
  eq(await warnText(page), '', 'warning');
}, { api: fakeServer(debtDB()) }));

test('offline save warns and keeps flag', () => withApp(debtDB(), async page => {
  await adjustVia(page, 'w1');
  await page.waitForTimeout(300);
  const t = await warnText(page);
  if (!t.includes('Не збережено на сервері')) throw new Error('no unsynced warning, got: ' + t);
  eq(await page.evaluate(() => localStorage.getItem('ramy_unsynced')), '1', 'flag');
}));

test('unsynced local not overwritten on open', () => withApp(debtDB(), async page => {
  // телефон має незбережений запис; сервер віддає стару базу — локальна копія має лишитись
  await page.waitForTimeout(300);
  eq((await getDB(page)).records.some(r => r.id === 'local1'), true, 'local record kept');
  const t = await warnText(page);
  if (!t.includes('Не збережено на сервері')) throw new Error('no unsynced warning, got: ' + t);
}, { api: fakeServer(baseDB()), init: page => page.addInitScript(() => {
  const d = JSON.parse(localStorage.getItem('ramy_v5')); d.records.push({ id: 'local1', date: '2026-12-20', type: 'payment', workerId: 'w1', amount: 5 });
  localStorage.setItem('ramy_v5', JSON.stringify(d)); localStorage.setItem('ramy_unsynced', '1');
}) }));

test('retry sends and clears warning', () => withApp(debtDB(), async page => {
  await page.waitForTimeout(300);
  await page.click('#net-warn button');
  await page.waitForTimeout(300);
  eq(await warnText(page), '', 'warning cleared');
  eq(await page.evaluate(() => localStorage.getItem('ramy_unsynced')), null, 'flag cleared');
}, { api: fakeServer(baseDB()), init: page => page.addInitScript(() => localStorage.setItem('ramy_unsynced', '1')) }));

// ── Редагування записів ────────────────────────────────────────────────
const editDB = () => baseDB({
  workers: [W('w1', 'Іван'), W('w2', 'Петро')],
  records: [{ ...frames('r1', 'w1', 10), pDadan: 5 }, pay('p1', 'w1', 20),
            { id: 'a1', date: '2026-12-03', type: 'payment', adj: true, workerId: 'w1', amount: 7, reason: 'Готівка' }],
});
const recById = async (page, id) => (await getDB(page)).records.find(r => r.id === id);
const visible = (page, sel) => page.evaluate(s => { const el = document.querySelector(s); return !!el && el.offsetParent !== null; }, sel);

test('edit frames record', () => withApp(editDB(), async page => {
  await page.evaluate(() => openEditRec('r1'));
  await page.waitForTimeout(400);
  eq(await page.inputValue('#f-d'), '10', 'prefilled qty');
  eq(await page.inputValue('#f-pd'), '5', 'record price, not worker price');
  await page.fill('#f-d', '20');
  await page.click('#m-frames .bpa');
  eq((await getDB(page)).records.length, 3, 'no new record');
  const r = await recById(page, 'r1');
  eq([r.dadan, r.pDadan, r.workerId, r.date], [20, 5, 'w1', '2026-12-01'], 'edited');
  // інший виконавець → його ціни
  await page.waitForTimeout(400);
  await page.evaluate(() => openEditRec('r1'));
  await page.waitForTimeout(400);
  await page.selectOption('#f-worker', 'w2');
  await page.click('#m-frames .bpa');
  const r2 = await recById(page, 'r1');
  eq([r2.workerId, r2.pDadan], ['w2', 4.5], 'moved to w2');
}));

test('edit payment record', () => withApp(editDB(), async page => {
  await page.evaluate(() => openEditRec('p1'));
  await page.waitForTimeout(400);
  eq(await page.inputValue('#p-amount'), '20', 'prefilled');
  await page.fill('#p-amount', '15');
  await page.click('#m-payment .bpa');
  eq((await getDB(page)).records.length, 3, 'no new record');
  eq((await recById(page, 'p1')).amount, 15, 'edited');
}));

test('edit adj record', () => withApp(editDB(), async page => {
  await page.evaluate(() => openEditRec('a1'));
  await page.waitForTimeout(400);
  eq(await page.inputValue('#a-amount'), '7', 'prefilled amount, not debt');
  eq(await page.inputValue('#a-reason'), 'Готівка', 'prefilled reason');
  await page.fill('#a-amount', '-3');
  await page.click('#m-adjust .bpa');
  eq((await getDB(page)).records.length, 3, 'no new record');
  const r = await recById(page, 'a1');
  eq([r.amount, r.adj], [-3, true], 'edited');
}));

test('new record after edit is fresh', () => withApp(editDB(), async page => {
  await page.evaluate(() => openEditRec('r1'));
  await page.waitForTimeout(400);
  await page.evaluate(() => { closeModal('m-frames'); openModal_frames(); });
  await page.fill('#f-d', '3');
  await page.click('#m-frames .bpa');
  eq((await getDB(page)).records.length, 4, 'added');
  eq((await recById(page, 'r1')).dadan, 10, 'old untouched');
}));

test('tap record in worker detail opens edit', () => withApp(editDB(), async page => {
  await page.evaluate(() => openWDetail('w1'));
  await page.click('#wdetail-body .rrow-body >> nth=0');
  await page.waitForTimeout(500);
  eq(await visible(page, '#m-frames .modal') || await visible(page, '#m-payment .modal') || await visible(page, '#m-adjust .modal'), true, 'edit modal open');
}));

// ── Простий режим ───────────────────────────────────────────────────────
const simpleOpts = { init: page => page.addInitScript(() => localStorage.setItem('ramy_mode', 'simple')) };
const simpleDB = () => baseDB({
  workers: [W('w1', 'Іван'), W('w2', 'Петро')],
  records: [frames('r1', 'w1', 10)],
  warehouse: { items: [{ id: 'm1', name: 'Бочина 230', unit: 'шт' }], operations: [] },
}); // Іван: борг 45

test('simple mode shows simple screen', () => withApp(simpleDB(), async page => {
  eq(await visible(page, '#s-simple'), true, 'simple screen');
  eq(await visible(page, '.tabbar'), false, 'tabbar hidden');
  const t = await page.textContent('#s-simple');
  for (const s of ['Забрати рамки', 'Віддати гроші', 'Привезти матеріали', '45']) if (!t.includes(s)) throw new Error('missing ' + s);
  await page.click('#to-full');
  eq(await visible(page, '#s-home'), true, 'home after full');
  eq(await page.evaluate(() => localStorage.getItem('ramy_mode')), null, 'mode cleared');
}, simpleOpts));

test('default is full mode', () => withApp(simpleDB(), async page => {
  eq(await visible(page, '#s-home'), true, 'home');
  eq(await visible(page, '#s-simple'), false, 'no simple');
}));

test('settings switches to simple', () => withApp(simpleDB(), async page => {
  await page.evaluate(() => goTab('settings'));
  await page.click('#to-simple');
  eq(await visible(page, '#s-simple'), true, 'simple screen');
  eq(await page.evaluate(() => localStorage.getItem('ramy_mode')), 'simple', 'mode saved');
}));

test('simple frames flow', () => withApp(simpleDB(), async page => {
  await page.click('[data-act="frames"]');
  await page.click('#wiz [data-wid="w1"]');
  await page.click('#wiz [data-add="dadan:10"]');
  await page.click('#wiz [data-add="dadan:10"]');
  await page.click('#wiz [data-add="magazynna:1"]');
  const body = await page.textContent('#wiz');
  if (!body.includes('4,5')) throw new Error('price not shown');
  if (!(await page.textContent('#wiz-total')).includes('93')) throw new Error('total wrong: ' + await page.textContent('#wiz-total'));
  await page.click('#wiz-save');
  const r = (await getDB(page)).records.at(-1);
  eq([r.type, r.workerId, r.dadan, r.ruta, r.magazynna, r.pDadan, r.pMag], ['frames', 'w1', 20, 0, 1, 4.5, 3], 'record');
  if (!(await page.textContent('#wiz')).includes('Записано')) throw new Error('no done screen');
}, simpleOpts));

test('simple frames needs count', () => withApp(simpleDB(), async page => {
  await page.click('[data-act="frames"]');
  await page.click('#wiz [data-wid="w1"]');
  await page.click('#wiz-save');
  eq((await getDB(page)).records.length, 1, 'nothing saved');
}, simpleOpts));

test('simple payment flow', () => withApp(simpleDB(), async page => {
  await page.click('[data-act="payment"]');
  if (!(await page.textContent('#wiz [data-wid="w1"]')).includes('45')) throw new Error('debt not on worker button');
  await page.click('#wiz [data-wid="w1"]');
  await page.click('#wiz-alldebt');
  eq(await page.inputValue('#wiz-amount'), '45', 'all debt');
  await page.click('#wiz-save');
  eq((await debts(page))['Іван'], 0, 'debt');
}, simpleOpts));

test('simple delivery flow', () => withApp(simpleDB(), async page => {
  await page.click('[data-act="delivery"]');
  await page.click('#wiz [data-wid="w2"]');
  await page.fill('#wiz input[data-mat="Бочина 230"]', '100');
  await page.fill('#wiz-other-name', 'Цвяхи');
  await page.fill('#wiz-other-qty', '2 кг');
  await page.click('#wiz-save');
  const r = (await getDB(page)).records.at(-1);
  eq([r.type, r.workerId, r.items], ['delivery', 'w2', [{ name: 'Бочина 230', qty: '100' }, { name: 'Цвяхи', qty: '2 кг' }]], 'record');
}, simpleOpts));

test('simple back returns to workers', () => withApp(simpleDB(), async page => {
  await page.click('[data-act="payment"]');
  await page.click('#wiz [data-wid="w1"]');
  await page.click('#wiz-back');
  eq(await visible(page, '#wiz [data-wid="w2"]'), true, 'worker step');
  await page.click('#wiz-close');
  eq(await visible(page, '#wiz'), false, 'closed');
}, simpleOpts));

test('simple edit recent record', () => withApp(simpleDB(), async page => {
  await page.click('#sm-recent [data-rec="r1"]');
  eq(await page.inputValue('#wiz input[data-cnt="dadan"]'), '10', 'prefilled');
  await page.fill('#wiz input[data-cnt="dadan"]', '12');
  await page.click('#wiz-save');
  const db = await getDB(page);
  eq(db.records.length, 1, 'no new record');
  eq(db.records[0].dadan, 12, 'edited');
}, simpleOpts));

// ── Без зуму на iPhone ───────────────────────────────────────────────────
// iPhone збільшує сторінку, якщо поле менше 16px або від подвійного дотику.
test('no zoom: viewport locked and inputs at least 16px', () => withApp(debtDB(), async page => {
  const vp = await page.getAttribute('meta[name=viewport]', 'content');
  if (!/maximum-scale=1/.test(vp) || !/user-scalable=no/.test(vp)) throw new Error('viewport not locked: ' + vp);
  await page.evaluate(() => { openModal_delivery(); addDItem(); openModal_frames(); openModal_payment(); openModal_adjust(); });
  const small = await page.evaluate(() => [...document.querySelectorAll('input:not([type=hidden]),select,textarea')]
    .filter(e => parseFloat(getComputedStyle(e).fontSize) < 16).map(e => e.id || e.className || e.outerHTML.slice(0, 60)));
  eq(small, [], 'inputs under 16px');
}));

// ── Список матеріалів у завезенні ────────────────────────────────────────
const MAT_ORDER = ['Верх 300', 'Верх 145', 'Низ', 'Бочина 300', 'Бочина 230', 'Бочина 145', 'Скоби', 'Цвяхи', 'Дріт', 'Скотч (бухти)', 'Втулки'];
const deliv = (id, items) => ({ id, date: '2026-12-03', type: 'delivery', workerId: 'w1', items, note: '' });
const matDB = () => baseDB({
  workers: [W('w1', 'Іван')],
  records: [deliv('d1', [{ name: 'Верх 300 (Дадан)', qty: '1500' }, { name: 'Бочина 300 (мішки)', qty: '6' }]),
    deliv('d2', [{ name: 'Низ 145', qty: '1000' }, { name: 'Бочини 300', qty: '500' }, { name: 'Клей', qty: '1' }])],
  warehouse: { items: [{ id: 'i1', name: 'Бочина 230', unit: 'шт' }], operations: [] },
});
const matNames = (page, sel) => page.$$eval(sel, els => els.map(e => e.dataset.mat || e.value));

test('simple delivery: fixed order, old names merged', () => withApp(matDB(), async page => {
  await page.click('[data-act="delivery"]');
  eq(await matNames(page, '#wiz [data-mat]'), [...MAT_ORDER, 'Клей'], 'order');
}, simpleOpts));

test('simple delivery: side boards under 25 are bags', () => withApp(matDB(), async page => {
  await page.click('[data-act="delivery"]');
  await page.fill('#wiz input[data-mat="Бочина 300"]', '6');
  if (!(await page.textContent('#wiz')).includes('мішків')) throw new Error('no bags hint');
  await page.fill('#wiz input[data-mat="Бочина 145"]', '300');
  if (!(await page.textContent('#wiz')).includes('300 шт = 12 пачок')) throw new Error('no packs hint');
  await page.fill('#wiz input[data-mat="Бочина 230"]', '51');
  if (!(await page.textContent('#wiz')).includes('51 шт = 2 пачки + 1 шт')) throw new Error('no packs remainder');
  await page.fill('#wiz input[data-mat="Бочина 230"]', '');
  await page.fill('#wiz input[data-mat="Низ"]', '10');
  await page.click('#wiz-save');
  eq((await getDB(page)).records.at(-1).items,
    [{ name: 'Низ', qty: '10' }, { name: 'Бочина 300', qty: '6 міш.' }, { name: 'Бочина 145', qty: '300' }], 'items');
}, simpleOpts));

test('full delivery: list filled in, empty rows skipped', () => withApp(matDB(), async page => {
  await page.evaluate(() => openModal_delivery());
  const names = await page.$$eval('#d-items .edit-row', rows => rows.map(r => r.querySelector('input').value));
  eq(names, [...MAT_ORDER, 'Клей'], 'prefilled');
  const qty = n => `#d-items .edit-row:nth-child(${MAT_ORDER.indexOf(n) + 1}) input:nth-of-type(2)`;
  await page.fill(qty('Верх 145'), '500');
  await page.fill(qty('Бочина 230'), '10');
  await page.evaluate(() => saveDelivery());
  eq((await getDB(page)).records.at(-1).items, [{ name: 'Верх 145', qty: '500' }, { name: 'Бочина 230', qty: '10 міш.' }], 'items');
}));

test('full delivery: edit old record keeps quantities', () => withApp(matDB(), async page => {
  await page.evaluate(() => openEditDelivery('d1'));
  await page.waitForTimeout(450);
  await page.evaluate(() => saveDelivery());
  eq((await getDB(page)).records.find(r => r.id === 'd1').items,
    [{ name: 'Верх 300', qty: '1500' }, { name: 'Бочина 300', qty: '6 міш.' }], 'items');
}));

test('simple edit delivery shows plain number for bags', () => withApp(baseDB({
  workers: [W('w1', 'Іван')], records: [deliv('d1', [{ name: 'Бочина 300', qty: '6 міш.' }])],
}), async page => {
  await page.click('#sm-recent [data-rec="d1"]');
  eq(await page.inputValue('#wiz input[data-mat="Бочина 300"]'), '6', 'prefill');
}, simpleOpts));

// ── Остання ціна запам'ятовується ────────────────────────────────────────
const newFrames = async (page, wid, price, date) => {
  await page.evaluate(() => openModal_frames());
  await page.waitForTimeout(350);
  await page.selectOption('#f-worker', wid);
  await page.fill('#f-d', '10');
  await page.fill('#f-pd', price);
  if (date) await page.fill('#f-date', date);
  await page.click('#m-frames .bpa');
  await page.waitForTimeout(350);
};
test('last frame price is remembered', () => withApp(debtDB(), async page => {
  await newFrames(page, 'w1', '5.2');
  await page.evaluate(() => openModal_frames());
  await page.waitForTimeout(350);
  await page.selectOption('#f-worker', 'w2');
  await page.selectOption('#f-worker', 'w1');
  eq(await page.inputValue('#f-pd'), '5.2', 'full mode prefill');
  eq(await page.evaluate(() => wp(DB.workers.find(w => w.id === 'w1')).d), 5.2, 'worker price');
  eq(await page.evaluate(() => wp(DB.workers.find(w => w.id === 'w2')).d), 4.5, 'other worker untouched');
}));

test('backdated frames record keeps current price', () => withApp(debtDB(), async page => {
  await newFrames(page, 'w1', '5.2');
  await newFrames(page, 'w1', '3.9', '2026-11-01');
  eq(await page.evaluate(() => wp(DB.workers.find(w => w.id === 'w1')).d), 5.2, 'price from newest record');
}));

// @@TESTS@@

(async () => {
  const filter = process.argv[2] || '';
  browser = await chromium.launch();
  let pass = 0, fail = 0;
  for (const t of tests.filter(t => t.name.includes(filter))) {
    try { await t.fn(); pass++; console.log('PASS', t.name); }
    catch (e) { fail++; console.log('FAIL', t.name, '\n   ', e.message.split('\n')[0]); }
  }
  await browser.close();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
