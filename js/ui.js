// 各畫面共用的小元件。
import { escapeHtml as esc } from './core.js';

export const link = (url, label, cls) =>
  `<a class="${cls}" href="${esc(url)}" target="_blank" rel="noopener">${esc(label)}</a>`;

export const topbar = (href, label) => `<nav class="topbar"><a href="${href}">‹ ${esc(label)}</a></nav>`;

export const field = (name, label, attrs = '') =>
  `<label class="field"><span>${label}</span><input name="${name}" ${attrs}></label>`;

export const option = (value, label, selected = false) =>
  `<option value="${esc(value)}"${selected ? ' selected' : ''}>${esc(label)}</option>`;
