import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildManifest, injectManifest, SHELL_FILES } from '../../scripts/build-sw.mjs';

const DEMO = fileURLToPath(new URL('../../demo', import.meta.url));

test('sw.js в репозитории соответствует файлам (npm run build выполнен)', async () => {
  const { changed } = await injectManifest(DEMO, { check: true });
  assert.equal(changed, false, 'Файлы оболочки изменились, а sw.js нет — выполните npm run build');
});

test('манифест содержит все файлы оболочки и корень «./»', async () => {
  const { entries, version } = await buildManifest(DEMO);
  assert.match(version, /^[0-9a-f]{8}$/);
  assert.equal(entries.length, SHELL_FILES.length + 1);
  assert.equal(entries[0].url, './');
  assert.equal(entries[0].revision, entries.find((e) => e.url === './index.html')?.revision);
});

test('изменение одного файла меняет только его ревизию и общую версию', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'pwa-build-'));
  try {
    await cp(DEMO, dir, { recursive: true });
    const before = await buildManifest(dir);
    await writeFile(path.join(dir, 'css/styles.css'), '\n/* правка */', { flag: 'a' });
    const after = await buildManifest(dir);

    const changed = after.entries.filter((e, i) => e.revision !== before.entries[i].revision).map((e) => e.url);
    assert.deepEqual(changed, ['./css/styles.css']);
    assert.notEqual(after.version, before.version);

    await injectManifest(dir);
    assert.match(await readFile(path.join(dir, 'sw.js'), 'utf8'), new RegExp(`const VERSION = '${after.version}'`));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
