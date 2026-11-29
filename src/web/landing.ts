import { installTranslation, tr } from '../editor/i18n';
import { setSettings, settings, type Language } from '../editor/settings';

const SETTINGS_STORAGE = 'lumatic.settings';
const NEWS_URL = 'https://api.github.com/repos/Yougurton/Lumatic/releases?per_page=5';
const NEWS_CACHE_KEY = 'lumatic.landing.news';
const NEWS_CACHE_TTL = 60 * 60 * 1000;
const RELEASE_LINK_BASE = 'https://github.com/Yougurton/Lumatic/';

interface GitHubRelease {
  tag_name: string;
  body: string | null;
  published_at: string | null;
  html_url: string;
}

interface NewsCache {
  savedAt: number;
  releases: GitHubRelease[];
}

function hasStoredLanguage(): boolean {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(SETTINGS_STORAGE) ?? 'null');
    if (typeof stored !== 'object' || stored === null) return false;
    const language = (stored as { language?: unknown }).language;
    return language === 'ru' || language === 'en';
  } catch {
    return false;
  }
}

if (!hasStoredLanguage()) {
  const language: Language = /^ru/iu.test(navigator.language) ? 'ru' : 'en';
  setSettings({ language });
}

const toggle = document.querySelector<HTMLButtonElement>('[data-language-toggle]');
if (toggle !== null) {
  const nextLanguage: Language = settings().language === 'ru' ? 'en' : 'ru';
  const label = nextLanguage === 'ru' ? 'Switch to Russian' : 'Switch to English';
  toggle.textContent = nextLanguage.toUpperCase();
  toggle.dataset.targetLanguage = nextLanguage;
  toggle.title = label;
  toggle.setAttribute('aria-label', label);
}

installTranslation();
document.documentElement.lang = settings().language;

toggle?.addEventListener('click', () => {
  const nextLanguage: Language = settings().language === 'ru' ? 'en' : 'ru';
  setSettings({ language: nextLanguage });
  location.reload();
});

function installPageMotion() {
  const header = document.querySelector<HTMLElement>('[data-site-header]');
  if (header !== null) {
    const updateHeader = () => header.classList.toggle('is-scrolled', window.scrollY > 12);
    updateHeader();
    window.addEventListener('scroll', updateHeader, { passive: true });
  }

  const elements = Array.from(document.querySelectorAll<HTMLElement>('[data-reveal]'));
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reducedMotion || !('IntersectionObserver' in window)) {
    for (const element of elements) element.classList.add('is-visible');
    return;
  }

  document.documentElement.classList.add('reveal-ready');
  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      (entry.target as HTMLElement).classList.add('is-visible');
      observer.unobserve(entry.target);
    }
  }, { rootMargin: '0px 0px -8% 0px', threshold: 0.06 });

  for (const element of elements) observer.observe(element);
}

installPageMotion();

const lightsDemo = document.querySelector<HTMLElement>('[data-lights-demo]');
if (lightsDemo !== null) {
  let lightsDemoStarted = false;

  const startLightsDemo = async () => {
    if (lightsDemoStarted) return;
    lightsDemoStarted = true;

    try {
      const { mountLightsDemo } = await import('./lights-demo');
      await mountLightsDemo(lightsDemo);
    } catch {
      lightsDemo.setAttribute('aria-busy', 'false');
      const status = lightsDemo.querySelector<HTMLElement>('[data-demo-status]');
      if (status !== null) {
        status.hidden = false;
        status.textContent = tr(
          'The live preview needs WebGL and the Timbaland environment. Please try a browser with 3D acceleration.',
        );
      }
      const controls = lightsDemo.querySelectorAll<
        HTMLButtonElement | HTMLInputElement | HTMLSelectElement
      >('button, input, select');
      for (const control of controls) control.disabled = true;
    }
  };

  const lightsDemoSection = lightsDemo.closest('#preview');
  if (lightsDemoSection === null || !('IntersectionObserver' in window)) {
    void startLightsDemo();
  } else {
    const lightsDemoObserver = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        lightsDemoObserver.disconnect();
        void startLightsDemo();
        break;
      }
    }, { rootMargin: '240px 0px', threshold: 0.01 });
    lightsDemoObserver.observe(lightsDemoSection);
  }
}

function normalizeReleases(value: unknown): GitHubRelease[] {
  if (!Array.isArray(value)) return [];

  return value.slice(0, 5).flatMap((entry): GitHubRelease[] => {
    if (typeof entry !== 'object' || entry === null) return [];
    const release = entry as Record<string, unknown>;
    if (typeof release.tag_name !== 'string') return [];

    return [{
      tag_name: release.tag_name,
      body: typeof release.body === 'string' ? release.body : null,
      published_at: typeof release.published_at === 'string' ? release.published_at : null,
      html_url: typeof release.html_url === 'string' ? release.html_url : '',
    }];
  });
}

function readCachedReleases(): GitHubRelease[] | null {
  try {
    const raw = localStorage.getItem(NEWS_CACHE_KEY);
    if (raw === null) return null;
    const cached = JSON.parse(raw) as Partial<NewsCache>;
    if (typeof cached.savedAt !== 'number' || !Array.isArray(cached.releases)) return null;
    const age = Date.now() - cached.savedAt;
    if (age < 0 || age >= NEWS_CACHE_TTL) return null;
    return normalizeReleases(cached.releases);
  } catch {
    return null;
  }
}

function cacheReleases(releases: GitHubRelease[]) {
  try {
    const cache: NewsCache = { savedAt: Date.now(), releases };
    localStorage.setItem(NEWS_CACHE_KEY, JSON.stringify(cache));
  } catch {
    // Rendering still works when storage is full or unavailable.
  }
}

function safeHref(value: string): string | null {
  try {
    const url = new URL(value, RELEASE_LINK_BASE);
    return url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}

function appendInlineText(parent: HTMLElement, text: string) {
  const linkPattern = /\[([^\]]+)\]\(([^)]+)\)/gu;
  let cursor = 0;

  for (const match of text.matchAll(linkPattern)) {
    const index = match.index ?? 0;
    parent.append(document.createTextNode(text.slice(cursor, index)));

    const href = safeHref(match[2]!.trim());
    if (href === null) {
      parent.append(document.createTextNode(match[0]));
    } else {
      const link = document.createElement('a');
      link.href = href;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = match[1]!;
      parent.append(link);
    }
    cursor = index + match[0].length;
  }

  parent.append(document.createTextNode(text.slice(cursor)));
}

function appendReleaseBody(article: HTMLElement, body: string) {
  const content = document.createElement('div');
  content.className = 'news-content';
  let list: HTMLUListElement | null = null;

  for (const rawLine of body.replace(/\r/gu, '').split('\n')) {
    const line = rawLine.trim();
    if (line === '') {
      list = null;
      continue;
    }

    if (line.startsWith('#')) {
      const heading = document.createElement('h3');
      appendInlineText(heading, line.replace(/^#+\s*/u, ''));
      content.append(heading);
      list = null;
      continue;
    }

    if (line.startsWith('- ')) {
      if (list === null) {
        list = document.createElement('ul');
        content.append(list);
      }
      const item = document.createElement('li');
      appendInlineText(item, line.slice(2));
      list.append(item);
      continue;
    }

    const paragraph = document.createElement('p');
    appendInlineText(paragraph, line);
    content.append(paragraph);
    list = null;
  }

  article.append(content);
}

function formatReleaseDate(value: string): { datetime: string; label: string } | null {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return {
    datetime: date.toISOString(),
    label: new Intl.DateTimeFormat(settings().language, { dateStyle: 'medium' }).format(date),
  };
}

function renderRelease(release: GitHubRelease): HTMLElement {
  const article = document.createElement('article');
  article.className = 'news-entry';

  const meta = document.createElement('div');
  meta.className = 'news-meta';

  const href = safeHref(release.html_url);
  const version = document.createElement(href === null ? 'span' : 'a');
  version.className = 'news-version';
  version.textContent = release.tag_name;
  if (version instanceof HTMLAnchorElement && href !== null) {
    version.href = href;
    version.target = '_blank';
    version.rel = 'noopener noreferrer';
  }
  meta.append(version);

  if (release.published_at !== null) {
    const formatted = formatReleaseDate(release.published_at);
    if (formatted !== null) {
      const date = document.createElement('time');
      date.className = 'news-date';
      date.dateTime = formatted.datetime;
      date.textContent = formatted.label;
      meta.append(date);
    }
  }

  article.append(meta);
  appendReleaseBody(article, release.body ?? '');

  if (!release.body?.trim()) {
    const more = document.createElement('p');
    more.className = 'news-content';
    const fallbackHref = safeHref(release.html_url || 'releases');
    const label = tr('See the changes on GitHub');
    if (fallbackHref !== null) {
      const link = document.createElement('a');
      link.href = fallbackHref;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = label;
      more.append(link);
    } else {
      more.textContent = label;
    }
    article.append(more);
  }

  return article;
}

function showNewsFallback(list: HTMLElement, fallback: HTMLElement) {
  list.replaceChildren();
  list.setAttribute('aria-busy', 'false');
  fallback.hidden = false;
}

function renderReleases(list: HTMLElement, fallback: HTMLElement, releases: GitHubRelease[]) {
  list.setAttribute('aria-busy', 'false');
  if (releases.length === 0) {
    showNewsFallback(list, fallback);
    return;
  }

  fallback.hidden = true;
  list.replaceChildren(...releases.map(renderRelease));
}

async function loadNews() {
  const list = document.querySelector<HTMLElement>('#news-list');
  const fallback = document.querySelector<HTMLElement>('#news-fallback');
  if (list === null || fallback === null) return;

  const cached = readCachedReleases();
  if (cached !== null) {
    renderReleases(list, fallback, cached);
    return;
  }

  try {
    const response = await fetch(NEWS_URL, {
      headers: { Accept: 'application/vnd.github+json' },
    });
    if (!response.ok) throw new Error(`GitHub releases request failed: ${response.status}`);

    const releases = normalizeReleases(await response.json());
    cacheReleases(releases);
    renderReleases(list, fallback, releases);
  } catch {
    showNewsFallback(list, fallback);
  }
}

void loadNews();
