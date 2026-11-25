// @ts-check
/**
 * Генерирует манифест предкэша и вписывает его в sw.js.
 *
 *   node scripts/build-sw.mjs [папка=demo]           — обновить sw.js
 *   node scripts/build-sw.mjs [папка=demo] --check   — только проверить (для CI)
 *
 * Зачем: раньше версию кэша нужно было менять руками, и забыть это — частая
 * причина «пользователи застряли на старой версии». Теперь у каждого файла
 * оболочки есть ревизия — первые 16 символов SHA-256 его содержимого,
 * а версия приложения — хэш всех ревизий. Изменился любой файл → изменился
 * sw.js → браузер ставит новую версию. Тот же принцип у Workbox (injectManifest).
 *
 * Ревизии нужны и самому воркеру: при установке он сверяет хэш скачанного файла
 * с ревизией (защита от CDN, который ещё отдаёт старую копию) и не скачивает
 * повторно файлы, которые не изменились.
 */
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/** Оболочка приложения: всё, без чего интерфейс не откроется офлайн. */
export const SHELL_FILES = [
  'index.html',
  'offline.html',
  'manifest.webmanifest',
  'css/styles.css',
  'js/app.js',
  'js/db.js',
  'js/dom.js',
  'js/money.js',
  'js/pwa.js',
  'icons/favicon.svg',
  'icons/icon-192.png',
  'icons/icon-512.png',
];

const START = '// <precache>';
const END = '// </precache>';

/** @param {Buffer} data */
const sha256 = (data) => createHash('sha256').update(data).digest('hex');

/**
 * @param {string} root папка приложения
 * @returns {Promise<{ version: string, entries: { url: string, revision: string }[] }>}
 */
export async function buildManifest(root) {
  const entries = [];
  for (const file of SHELL_FILES) {
    const revision = sha256(await readFile(path.join(root, file))).slice(0, 16);
    entries.push({ url: `./${file}`, revision });
    // Корень «./» и «./index.html» — один файл, но для кэша это два разных URL.
    if (file === 'index.html') entries.unshift({ url: './', revision });
  }
  const version = sha256(Buffer.from(entries.map((e) => e.revision).join(''))).slice(0, 8);
  return { version, entries };
}

/** @param {{ version: string, entries: { url: string, revision: string }[] }} manifest */
export function renderBlock({ version, entries }) {
  const lines = entries.map((e) => `  { url: '${e.url}', revision: '${e.revision}' },`);
  return [
    START + ' — генерируется `npm run build`, не редактируйте вручную',
    `const VERSION = '${version}';`,
    '/** @type {{ url: string, revision: string }[]} */',
    'const PRECACHE = [',
    ...lines,
    '];',
    END,
  ].join('\n');
}

/**
 * @param {string} root
 * @param {{ check?: boolean }} [options]
 * @returns {Promise<{ changed: boolean, version: string }>}
 */
export async function injectManifest(root, { check = false } = {}) {
  const swPath = path.join(root, 'sw.js');
  const source = await readFile(swPath, 'utf8');
  const start = source.indexOf(START);
  const end = source.indexOf(END);
  if (start === -1 || end === -1) throw new Error(`В ${swPath} нет маркеров ${START} … ${END}`);

  const manifest = await buildManifest(root);
  const next = source.slice(0, start) + renderBlock(manifest) + source.slice(end + END.length);
  const changed = next !== source;
  if (changed && !check) await writeFile(swPath, next);
  return { changed, version: manifest.version };
}

// Запуск из командной строки
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const check = args.includes('--check');
  const root = path.resolve(args.find((a) => !a.startsWith('--')) || 'demo');
  const { changed, version } = await injectManifest(root, { check });

  if (check && changed) {
    console.error('✗ sw.js устарел: файлы оболочки изменились. Выполните `npm run build`.');
    process.exit(1);
  }
  console.log(changed ? `✓ sw.js обновлён, версия ${version}` : `✓ sw.js актуален, версия ${version}`);
}
