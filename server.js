/*
 * Минимальный статический сервер без зависимостей (нужен только Node.js 18+).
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

const root = path.resolve(process.argv[2] || 'demo');
const port = Number(process.argv[3] || process.env.PORT || 8080);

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

const server = http.createServer(async (req, res) => {
  try {
    const urlPath = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    let filePath = path.join(root, urlPath);
    // Защита от выхода за пределы папки: /../../etc/passwd
    if (!filePath.startsWith(root)) throw Object.assign(new Error(), { code: 'ENOENT' });
    if ((await stat(filePath)).isDirectory()) filePath = path.join(filePath, 'index.html');

    const body = await readFile(filePath);
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream',
      // no-cache: браузер каждый раз сверяется с сервером. Так изменения в sw.js
      // и остальных файлах видны сразу — удобно при разработке и на защите.
      'Cache-Control': 'no-cache',
    });
    res.end(body);
    console.log(200, req.url);
  } catch (err) {
    const notFound = err.code === 'ENOENT' || err.code === 'ENOTDIR';
    res.writeHead(notFound ? 404 : 500, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(notFound ? 'Не найдено' : 'Ошибка сервера');
    console.log(notFound ? 404 : 500, req.url);
  }
});

server.listen(port, 'localhost', () => {
  console.log(`\nОтдаю папку ${path.relative(process.cwd(), root) || '.'}`);
  console.log(`Откройте http://localhost:${port}\n`);
});
