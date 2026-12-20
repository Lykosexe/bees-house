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
