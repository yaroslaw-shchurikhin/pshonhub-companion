import { ext, t } from '../browser/api';

export function localize(root: Document): void {
  root.documentElement.lang = ext.i18n.getUILanguage().split('-')[0] ?? 'en';
  for (const el of root.querySelectorAll<HTMLElement>('[data-i18n]')) {
    el.textContent = t(el.dataset.i18n!);
  }
  for (const el of root.querySelectorAll<HTMLElement>('[data-i18n-title]')) {
    const text = t(el.dataset.i18nTitle!);
    el.title = text;
    el.setAttribute('aria-label', text);
  }
  for (const el of root.querySelectorAll<HTMLInputElement>('[data-i18n-placeholder]')) {
    el.placeholder = t(el.dataset.i18nPlaceholder!);
  }
}
