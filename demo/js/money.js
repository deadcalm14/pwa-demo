// @ts-check

// Суммы храним в копейках (целые числа): во float 0.1 + 0.2 !== 0.3

export const MAX_KOPECKS = 100_000_000_00;

/**
 * @param {string} input
 * @returns {number | null}
 */
export function parseKopecks(input) {
  const normalized = String(input).trim().replace(/[\s\u00a0]/g, '').replace(',', '.');
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(normalized);
  if (!match) return null;
  const kopecks = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
  return kopecks > 0 && kopecks <= MAX_KOPECKS ? kopecks : null;
}

const rubFormat = new Intl.NumberFormat('ru-RU', { style: 'currency', currency: 'RUB' });

/** @param {number} kopecks */
export const formatRub = (kopecks) => rubFormat.format(kopecks / 100);

/**
 * @param {number} kopecks
 * @param {string} currency код ISO 4217
 * @param {number} perRub
 */
export function formatConverted(kopecks, currency, perRub) {
  return new Intl.NumberFormat('ru-RU', { style: 'currency', currency, maximumFractionDigits: 0 })
    .format((kopecks / 100) * perRub);
}

/** @param {{ amountKopecks: number }[]} items */
export const sumKopecks = (items) => items.reduce((sum, i) => sum + i.amountKopecks, 0);
