// @ts-check
/*
 * Создание элементов без innerHTML. Текст пользователя всегда попадает в DOM
 * как текстовый узел, поэтому трата с названием «<img onerror=…>» не выполнит код (XSS).
 * Стили задаются через element.style — это разрешено политикой CSP (style-src 'self'),
 * в отличие от атрибута style="…" в разметке.
 */

/**
 * @template {keyof HTMLElementTagNameMap} K
 * @param {K} tag
 * @param {Record<string, unknown>} [props] class, style, dataset, on*, атрибуты и свойства
 * @param {...(Node | string | number | null | undefined | false)} children
 * @returns {HTMLElementTagNameMap[K]}
 */
export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value == null || value === false) continue;
    if (key === 'class') el.className = String(value);
    else if (key === 'style') Object.assign(el.style, value);
    else if (key.startsWith('--')) el.style.setProperty(key, String(value));
    else if (key.startsWith('on') && typeof value === 'function') {
      el.addEventListener(key.slice(2), /** @type {EventListener} */ (value));
    } else if (key in el) /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (el))[key] = value;
    else el.setAttribute(key, String(value));
  }
  for (const child of children) {
    if (child == null || child === false) continue;
    el.append(typeof child === 'number' ? String(child) : child);
  }
  return el;
}

/**
 * Типизированный querySelector, который падает с понятной ошибкой, если элемента нет.
 * @template {Element} [T=HTMLElement]
 * @param {string} selector
 * @returns {T}
 */
export function $(selector) {
  const el = document.querySelector(selector);
  if (!el) throw new Error(`Элемент не найден: ${selector}`);
  return /** @type {T} */ (el);
}
