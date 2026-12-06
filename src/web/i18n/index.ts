// SPDX-License-Identifier: GPL-2.0-only
import { EN } from './en';
import { RU } from './ru';

export type WebLanguage = 'en' | 'ru';

export function webText(key: string, language: WebLanguage): string {
  const dictionary = language === 'ru' ? RU : EN;
  return dictionary[key] ?? (language === 'ru' ? EN[key] : undefined) ?? key;
}

/** Apply only website-owned strings; the editor's overlay is not used for site chrome or documents. */
export function applyWebTranslations(language: WebLanguage): void {
  const dictionary = language === 'ru' ? RU : EN;
  const page = document.body.dataset.page ?? 'home';
  const title = dictionary[`page.title.${page}`];
  if (title !== undefined) document.title = title;

  for (const element of document.querySelectorAll<HTMLElement>('[data-i18n]')) {
    const value = dictionary[element.dataset.i18n ?? ''];
    if (value !== undefined) element.textContent = value;
  }
  for (const element of document.querySelectorAll<HTMLElement>('[data-i18n-html]')) {
    const value = dictionary[element.dataset.i18nHtml ?? ''];
    if (value !== undefined) element.innerHTML = value;
  }
  for (const element of document.querySelectorAll<HTMLElement>('[data-i18n-aria]')) {
    const value = dictionary[element.dataset.i18nAria ?? ''];
    if (value !== undefined) element.setAttribute('aria-label', value);
  }
}
