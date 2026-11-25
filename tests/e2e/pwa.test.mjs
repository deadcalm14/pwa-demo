/*
 * E2E-тесты PWA в настоящем Chromium (Playwright).
 * Каждый тест — новый контекст браузера (чистые кэши, IndexedDB, Service Worker)
 * и, где нужно, своя копия приложения во временной папке.
 *
 * Запуск: npm run test:e2e
 * Нужен браузер: npx playwright install chromium (или переменная CHROME_PATH).
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFile, cp, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createStaticServer } from '../../server.js';
import { injectManifest } from '../../scripts/build-sw.mjs';

const DEMO = fileURLToPath(new URL('../../demo', import.meta.url));

/** @type {import('playwright').Browser} */
let browser;
before(async () => {
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined });
});
after(() => browser?.close());

/**
 * Копия демо во временной папке + сервер на свободном порту.
 * @returns {Promise<{ dir: string, url: string, requests: string[], close: () => Promise<void> }>}
 */
async function serveCopy() {
  const dir = await mkdtemp(path.join(tmpdir(), 'pwa-e2e-'));
  await cp(DEMO, dir, { recursive: true });
  /** @type {string[]} */
  const requests = [];
  const server = createStaticServer(dir, { onRequest: (p) => requests.push(p) });
  await new Promise((resolve) => server.listen(0, 'localhost', () => resolve(undefined)));
  const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
  return {
    dir,
    url: `http://localhost:${port}/`,
    requests,
    close: async () => {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      await rm(dir, { recursive: true, force: true });
    },
  };
}

/**
 * Новая вкладка в чистом контексте; собирает ошибки консоли (включая нарушения CSP).
 * @param {import('playwright').BrowserContextOptions} [options]
 */
async function openApp(url, options = {}) {
  const context = await browser.newContext({ locale: 'ru-RU', ...options });
  const page = await context.newPage();
  /** @type {string[]} */
  const errors = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(url);
  await waitForController(page);
  return { context, page, errors };
}

/** @param {import('playwright').Page} page */
const waitForController = (page) =>
  page.waitForFunction(() => navigator.serviceWorker.controller !== null, undefined, { timeout: 10_000 });

/** @param {import('playwright').Page} page */
async function addExpense(page, title, amount, category = 'food') {
  await page.fill('#title', title);
  await page.fill('#amount', amount);
  await page.locator(`.chip:has(input[value="${category}"])`).click();
  await page.click('button[type=submit]');
  await page.locator('.line-title', { hasText: title }).first().waitFor();
}

/** Ждёт, пока курсы окажутся в кэше данных. @param {import('playwright').Page} page */
const waitForDataCache = (page) =>
  page.waitForFunction(async () => {
    const cache = await caches.open('moi-rashody-data');
    return Boolean(await cache.match('data/rates.json')) && Boolean(await cache.match('data/tips.json'));
  });

const plain = (/** @type {string | null} */ s) => (s ?? '').replace(/[  ]/g, ' ');

describe('PWA «Мои расходы»', () => {
  /** @type {Awaited<ReturnType<typeof serveCopy>>} */
  let app;
  before(async () => { app = await serveCopy(); });
  after(() => app.close());

  test('первый визит: воркер берёт страницу под контроль без перезагрузки', async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    let navigations = 0;
    page.on('framenavigated', (f) => { if (f === page.mainFrame()) navigations++; });
    await page.goto(app.url);
    await waitForController(page);
    await page.waitForTimeout(500);
    assert.equal(navigations, 1, 'страница перезагрузилась после clients.claim()');
    assert.equal(await page.locator('#toast').isHidden(), true, 'при первом визите не должно быть плашки');
    await context.close();
  });

  test('манифест без ошибок, приложение можно установить', async () => {
    const { context, page, errors } = await openApp(app.url);
    const cdp = await context.newCDPSession(page);
    const manifest = await cdp.send('Page.getAppManifest');
    assert.deepEqual(manifest.errors, []);
    const { installabilityErrors } = await cdp.send('Page.getInstallabilityErrors');
    // Тестовый контекст — инкогнито, а в нём установка запрещена. Других причин быть не должно.
    assert.deepEqual(installabilityErrors.map((e) => e.errorId).filter((id) => id !== 'in-incognito'), []);
    assert.deepEqual(errors, []);
    await context.close();
  });

  test('суммы считаются в копейках: 0,1 + 0,2 = 0,30 ₽', async () => {
    const { context, page, errors } = await openApp(app.url);
    await addExpense(page, 'Жвачка', '0,1');
    await addExpense(page, 'Спички', '0,2');
    assert.equal(plain(await page.textContent('#total')), '0,30 ₽');
    assert.deepEqual(errors, []);
    await context.close();
  });

  test('название траты выводится как текст (защита от XSS)', async () => {
    const { context, page, errors } = await openApp(app.url);
    const payload = '<img src=x onerror="window.__xss=1">';
    await addExpense(page, payload, '10');
    assert.equal(await page.locator('.line-title').first().textContent(), payload);
    assert.equal(await page.locator('#expense-list img').count(), 0);
    assert.equal(await page.evaluate(() => /** @type {any} */ (window).__xss), undefined);
    assert.deepEqual(errors, []);
    await context.close();
  });

  test('без сети: траты, курсы и совет из кэша, на чеке штамп', async () => {
    const { context, page, errors } = await openApp(app.url);
    await addExpense(page, 'Кофе', '290');
    await waitForDataCache(page);

    await context.setOffline(true);
    await page.reload();
    await page.locator('.line-title', { hasText: 'Кофе' }).waitFor();
    await page.waitForFunction(() => document.body.classList.contains('offline'));
    assert.match(await page.textContent('#fx') ?? '', /Курсы от/);
    assert.doesNotMatch(await page.textContent('#tip-text') ?? '', /появится/);
    assert.equal(await page.textContent('#net-status'), 'Без сети');
    // Ошибки загрузки ресурсов без сети ожидаемы, ошибок скриптов быть не должно.
    assert.deepEqual(errors.filter((e) => !e.includes('ERR_INTERNET_DISCONNECTED')), []);
    await context.close();
  });

  test('без сети: незнакомая страница → offline.html, посещённая — из кэша', async () => {
    const { context, page } = await openApp(app.url);
    await context.setOffline(true);
    await page.goto(app.url + 'about.html');
    assert.equal(await page.textContent('h1'), 'Эта страница недоступна без сети');

    await context.setOffline(false);
    await page.goto(app.url + 'about.html');
    await context.setOffline(true);
    await page.goto(app.url + 'about.html');
    assert.equal(await page.textContent('h1'), 'О приложении');
    await context.close();
  });

  test('вкладки синхронизируются через BroadcastChannel', async () => {
    const { context, page } = await openApp(app.url);
    const second = await context.newPage();
    await second.goto(app.url);
    await addExpense(page, 'Такси', '450');
    await second.locator('.line-title', { hasText: 'Такси' }).waitFor({ timeout: 3000 });
    await context.close();
  });

  test('у кнопок и полей есть доступные имена', async () => {
    const { context, page } = await openApp(app.url);
    await addExpense(page, 'Хлеб', '60');
    const problems = await page.evaluate(() => {
      const bad = [];
      // Проверяем то, что доступно пользователю: скрытые элементы скринридер не видит.
      const visible = (/** @type {Element} */ el) => !el.closest('[hidden], dialog:not([open])');
      for (const b of [...document.querySelectorAll('button')].filter(visible)) {
        if (!(b.textContent?.trim() || b.getAttribute('aria-label'))) bad.push(b.outerHTML);
      }
      for (const i of [...document.querySelectorAll('input')].filter(visible)) {
        if (!i.labels?.length) bad.push(i.outerHTML);
      }
      if (!document.documentElement.lang) bad.push('<html> без lang');
      return bad;
    });
    assert.deepEqual(problems, []);
    await context.close();
  });
});

describe('обновление приложения', () => {
  test('плашка → одна перезагрузка → новая версия; чужие кэши и данные целы; неизменённые файлы не скачиваются', async () => {
    const app = await serveCopy();
    try {
      const { context, page, errors } = await openApp(app.url);
      await waitForDataCache(page);
      await page.evaluate(() => caches.open('other-project-cache')); // кэш «соседнего» проекта на том же origin
      const oldVersion = await page.evaluate(() => caches.keys()).then((k) => k.find((n) => n.startsWith('moi-rashody-shell-')));

      // Выпускаем новую версию: правим CSS и пересобираем манифест.
      await appendFile(path.join(app.dir, 'css/styles.css'), '\n.brand { letter-spacing: .01em; }\n');
      const { version } = await injectManifest(app.dir);
      app.requests.length = 0;

      await page.reload();
      await page.locator('#toast:not([hidden])').waitFor({ timeout: 10_000 });
      assert.equal(await page.textContent('#toast-text'), 'Доступна новая версия приложения.');

      // Инкрементальное обновление: скачаны только изменённый CSS и сам sw.js.
      assert.ok(app.requests.includes('/css/styles.css'));
      assert.ok(!app.requests.includes('/js/app.js'), 'неизменённый app.js скачан повторно');

      await Promise.all([page.waitForEvent('load'), page.click('#toast-action')]);
      await waitForController(page);
      await page.click('#debug summary');
      await page.waitForFunction((v) => document.querySelector('#sw-version')?.textContent === v, version);

      const keys = await page.evaluate(() => caches.keys());
      assert.ok(keys.includes(`moi-rashody-shell-${version}`));
      assert.ok(!keys.includes(oldVersion), 'кэш старой версии не удалён');
      assert.ok(keys.includes('other-project-cache'), 'удалён чужой кэш');
      assert.ok(keys.includes('moi-rashody-data'), 'данные потеряны при обновлении');
      assert.deepEqual(errors, []);
      await context.close();
    } finally {
      await app.close();
    }
  });

  test('целостность: файл не совпал с ревизией — новая версия не устанавливается', async () => {
    const app = await serveCopy();
    try {
      const { context, page } = await openApp(app.url);
      // Имитируем рассинхрон (как CDN со старой копией): CSS изменился, а манифест — нет.
      await appendFile(path.join(app.dir, 'css/styles.css'), '\n/* не та версия */\n');
      await appendFile(path.join(app.dir, 'sw.js'), '\n// изменение, чтобы браузер увидел новый sw.js\n');

      const result = await page.evaluate(async () => {
        const reg = await navigator.serviceWorker.getRegistration();
        if (!reg) return 'нет регистрации';
        const done = new Promise((resolve) => {
          reg.addEventListener('updatefound', () => {
            const w = reg.installing;
            w?.addEventListener('statechange', () => {
              if (w.state === 'redundant' || w.state === 'installed') resolve(w.state);
            });
          });
        });
        await reg.update().catch(() => undefined);
        return done;
      });
      assert.equal(result, 'redundant', 'установка с повреждённым файлом должна провалиться');
      assert.equal(await page.locator('#toast').isHidden(), true);
      await context.close();
    } finally {
      await app.close();
    }
  });
});
