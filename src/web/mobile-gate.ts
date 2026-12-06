// SPDX-License-Identifier: GPL-2.0-only
import type { Language } from '../editor/ui/settings';

/** Detects phones and compact touch-only mobile devices where the desktop editor is unsupported. */
export function isPhoneDevice(): boolean {
  const ua = navigator.userAgent;
  if (/Android|iPhone|iPod|Mobi|Mobile/iu.test(ua)) return true;
  // Never classify desktop OS browsers (including touchscreen laptops / 2-in-1s) as phones.
  if (/Windows NT|Macintosh|X11|CrOS/iu.test(ua)) return false;
  if (window.matchMedia('(any-pointer: fine)').matches) return false;
  const touchOnly =
    window.matchMedia('(pointer: coarse)').matches &&
    window.matchMedia('(hover: none)').matches;
  const w = window.innerWidth;
  const h = window.innerHeight;
  const phoneSize = w < 768 || (Math.max(w, h) < 920 && Math.min(w, h) < 520);
  return touchOnly && phoneSize;
}

/**
 * Intercepts clicks on links to `./editor.html` when opened on a phone,
 * showing a clear warning dialog and offering to return to the homepage.
 */
export function installMobileEditorGate(lang: Language, isHome: boolean) {
  let dialog: HTMLDialogElement | null = null;

  const ensureDialog = () => {
    if (dialog !== null) return dialog;
    const ru = lang === 'ru';
    dialog = document.createElement('dialog');
    dialog.className = 'st-mobile-dialog';
    dialog.setAttribute('aria-labelledby', 'st-mobile-dialog-title');

    const title = document.createElement('h2');
    title.id = 'st-mobile-dialog-title';
    title.textContent = ru ? 'Редактор не поддерживается на телефонах' : 'The editor isn’t supported on phones';

    const p1 = document.createElement('p');
    p1.textContent = ru
      ? 'Lumatic рассчитан на экран компьютера и прямой доступ к папкам карт. Откройте редактор в десктопном Chromium-браузере или скачайте приложение для Windows.'
      : 'Lumatic is built for desktop screens and direct map folder access. Open the editor in a desktop Chromium browser or download the Windows app.';

    const p2 = document.createElement('p');
    p2.className = 'st-mobile-dialog-note';
    p2.textContent = ru
      ? 'На телефоне вы можете вернуться на главную страницу, чтобы ознакомиться с возможностями редактора.'
      : 'On a phone, you can return to the home page to explore the editor’s features.';

    const actions = document.createElement('div');
    actions.className = 'st-mobile-dialog-actions';

    if (isHome) {
      const homeBtn = document.createElement('button');
      homeBtn.type = 'button';
      homeBtn.className = 'st-btn st-btn-primary';
      homeBtn.textContent = ru ? '← Вернуться на главную' : '← Return to home';
      homeBtn.addEventListener('click', () => {
        dialog?.close();
        window.scrollTo({ top: 0, behavior: 'smooth' });
      });
      actions.append(homeBtn);
    } else {
      const homeLink = document.createElement('a');
      homeLink.href = './index.html';
      homeLink.className = 'st-btn st-btn-primary';
      homeLink.textContent = ru ? '← Вернуться на главную' : '← Return to home';
      actions.append(homeLink);
    }

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'st-btn st-btn-ghost';
    closeBtn.textContent = ru ? 'Закрыть' : 'Close';
    closeBtn.addEventListener('click', () => dialog?.close());
    actions.append(closeBtn);

    dialog.append(title, p1, p2, actions);
    dialog.addEventListener('click', (event) => {
      if (event.target === dialog) dialog?.close();
    });
    document.body.append(dialog);
    return dialog;
  };

  document.addEventListener('click', (event) => {
    if (!isPhoneDevice()) return;
    const target = event.target as HTMLElement | null;
    const link = target?.closest<HTMLAnchorElement>('a[href]');
    if (link === null || link === undefined) return;
    const href = link.getAttribute('href') ?? '';
    if (!/(^|\/)editor\.html([?#]|$)/u.test(href)) return;
    event.preventDefault();
    const dlg = ensureDialog();
    if (!dlg.open) dlg.showModal();
  });
}
