// SPDX-License-Identifier: GPL-2.0-only
// Shared Stage shell for secondary pages (manual / privacy / terms / licensing / supporters):
// language detection + toggle, header drawer, scroll auto-hide, and website translations.
import { setSettings, settings, type Language } from '../editor/ui/settings';
import { SUPPORTER_TIERS } from '../shared/supporters';
import { applyWebTranslations, webText } from './i18n';
import { installMobileEditorGate } from './mobile-gate';

const SETTINGS_KEY = 'lumatic.settings';

function hasStoredLanguage(): boolean {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? 'null');
    if (typeof stored !== 'object' || stored === null) return false;
    const language = (stored as { language?: unknown }).language;
    return language === 'ru' || language === 'en';
  } catch {
    return false;
  }
}

if (!hasStoredLanguage()) {
  setSettings({ language: /^ru/iu.test(navigator.language) ? 'ru' : 'en' });
}

const lang: Language = settings().language === 'en' ? 'en' : 'ru';
document.documentElement.lang = lang;
applyWebTranslations(lang);

const header = document.querySelector<HTMLElement>('[data-header]');
const menu = document.querySelector<HTMLButtonElement>('[data-menu-toggle]');
const drawer = document.querySelector<HTMLElement>('[data-drawer]');
const toggle = document.querySelector<HTMLButtonElement>('[data-language-toggle]');

if (toggle !== null) {
  const next: Language = lang === 'ru' ? 'en' : 'ru';
  const label = webText('toggle.label', lang);
  toggle.textContent = next.toUpperCase();
  toggle.title = label;
  toggle.setAttribute('aria-label', label);
  toggle.addEventListener('click', () => {
    setSettings({ language: next });
    location.reload();
  });
}

if (header !== null && menu !== null && drawer !== null) {
  const setDrawer = (open: boolean) => {
    drawer.hidden = !open;
    menu.setAttribute('aria-expanded', String(open));
    if (open) header.classList.remove('is-hidden');
  };
  menu.addEventListener('click', () => setDrawer(drawer.hidden));
  for (const link of drawer.querySelectorAll('a')) link.addEventListener('click', () => setDrawer(false));
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !drawer.hidden) {
      setDrawer(false);
      menu.focus();
    }
  });

  let lastY = window.scrollY;
  const update = () => {
    const y = window.scrollY;
    if (drawer.hidden) {
      if (y > 160 && y - lastY > 6) header.classList.add('is-hidden');
      else if (lastY - y > 6 || y < 120) header.classList.remove('is-hidden');
    }
    lastY = y;
  };
  window.addEventListener('scroll', update, { passive: true });
  header.addEventListener('focusin', () => header.classList.remove('is-hidden'));
}

installMobileEditorGate(lang, false);

const supportersHost = document.getElementById('st-supporters');
if (supportersHost !== null) {
  supportersHost.replaceChildren(
    ...SUPPORTER_TIERS.map((tier) => {
      const card = document.createElement('article');
      card.className = `st-tier-card${tier.highlighted ? ' is-sponsor' : ''}`;
      const head = document.createElement('div');
      head.className = 'st-tier-head';
      const title = document.createElement('h2');
      title.textContent = lang === 'ru' ? tier.nameRu : tier.name;
      const price = document.createElement('span');
      price.className = 'st-tier-price';
      price.textContent = tier.price;
      head.append(title, price);
      card.append(head);

      if (tier.names.length > 0) {
        const names = document.createElement('ul');
        names.className = 'st-tier-names';
        for (const name of tier.names) {
          const item = document.createElement('li');
          item.className = 'st-tier-name';
          item.textContent = name;
          names.append(item);
        }
        card.append(names);
      } else {
        const empty = document.createElement('p');
        empty.className = 'st-tier-empty';
        empty.textContent = webText('supporters.page.empty', lang);
        card.append(empty);
      }

      return card;
    }),
  );
}
