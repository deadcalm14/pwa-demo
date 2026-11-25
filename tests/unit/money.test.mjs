import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatConverted, formatRub, MAX_KOPECKS, parseKopecks, sumKopecks } from '../../demo/js/money.js';

// Intl ставит неразрывные пробелы; для сравнения приводим к обычным.
const plain = (/** @type {string} */ s) => s.replace(/[  ]/g, ' ');

test('parseKopecks принимает разные форматы ввода', () => {
  assert.equal(parseKopecks('1500'), 150000);
  assert.equal(parseKopecks('1 500'), 150000);
  assert.equal(parseKopecks('99,90'), 9990);
  assert.equal(parseKopecks('99.9'), 9990);
  assert.equal(parseKopecks('0,01'), 1);
  assert.equal(parseKopecks('  42 '), 4200);
});

test('parseKopecks отклоняет некорректный ввод', () => {
  for (const bad of ['', '0', '0,00', '-5', 'abc', '1,999', '1.2.3', '1e3', String(MAX_KOPECKS)]) {
    assert.equal(parseKopecks(bad), null, `ввод «${bad}» должен быть отклонён`);
  }
});

test('копейки складываются без ошибок плавающей точки', () => {
  // Во float: 0.1 + 0.2 = 0.30000000000000004
  const items = [{ amountKopecks: parseKopecks('0,1') ?? 0 }, { amountKopecks: parseKopecks('0,2') ?? 0 }];
  assert.equal(sumKopecks(items), 30);
  assert.equal(plain(formatRub(sumKopecks(items))), '0,30 ₽');
});

test('formatRub и formatConverted', () => {
  assert.equal(plain(formatRub(723000)), '7 230,00 ₽');
  assert.equal(plain(formatConverted(723000, 'USD', 0.0125)), '90 $');
});
