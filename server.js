// @ts-check
/*
 * Минимальный статический сервер без зависимостей (нужен только Node.js).
 *
 *   node server.js [папка] [порт]
 *   node server.js demo 8080
 *
 * Почему не открыть index.html двойным щелчком: Service Worker работает только
 * в «безопасном контексте» — по HTTPS или на http://localhost. Протокол file:// не подходит.
 */
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/** @type {Record<string, string>} */
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

/**
 * Создаёт сервер, который отдаёт файлы из папки root. Экспортируется для e2e-тестов.
 * @param {string} root
 * @param {{ onRequest?: (urlPath: string) => void }} [options] onRequest — журнал запросов для тестов
 */
export function createStaticServer(root, { onRequest } = {}) {
  const base = path.resolve(root);
  return http.createServer(async (req, res) => {
    onRequest?.(new URL(req.url ?? '/', 'http://localhost').pathname);
    try {
      const urlPath = decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname);
      let filePath = path.join(base, urlPath);
      // Защита от выхода за пределы папки: /../../etc/passwd
      if (filePath !== base && !filePath.startsWith(base + path.sep)) throw Object.assign(new Error(), { code: 'ENOENT' });
      if ((await stat(filePath)).isDirectory()) filePath = path.join(filePath, 'index.html');

      const body = await readFile(filePath);
      res.writeHead(200, {
        'Content-Type': MIME[path.extname(filePath)] ?? 'application/octet-stream',
        // no-cache: браузер каждый раз сверяется с сервером, изменения видны сразу.
        'Cache-Control': 'no-cache',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(body);
    } catch (error) {
      const code = /** @type {{ code?: string }} */ (error).code;
      const notFound = code === 'ENOENT' || code === 'ENOTDIR';
      res.writeHead(notFound ? 404 : 500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(notFound ? 'Не найдено' : 'Ошибка сервера');
    }
  });
}

// Запуск из командной строки
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = process.argv[2] || 'demo';
  const port = Number(process.argv[3] || process.env.PORT || 8080);
  createStaticServer(root).listen(port, 'localhost', () => {
    console.log(`\nОтдаю папку ${root}\nОткройте http://localhost:${port}\n`);
  });
}
