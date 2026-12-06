// SPDX-License-Identifier: GPL-2.0-only
import { RU } from './ru';
import { settings, type Language } from '../ui/settings';

/**
 * The editor's text is written in English (`./en.ts` holds the reference keys). Other languages
 * live beside it (`./ru.ts`, etc.) and are registered in `LOCALES` below. At runtime, text shown
 * on screen (DOM text/tooltips/placeholders via MutationObserver, canvas fillText/measureText,
 * confirm/alert/prompt) is passed through the active locale overlay; missing keys fall back to
 * English automatically.
 */

const LOCALES: Partial<Record<Language, Record<string, string>>> = {
  ru: RU,
};

export const language = (): Language => settings().language;

let ruToEnMap: Map<string, string> | null = null;
/** The English key a Russian catalog value was translated from (stored-name normalization:
 *  effects placed before the English migration carry Russian names that have no EN->RU pair). */
export function ruToEn(text: string): string | undefined {
  ruToEnMap ??= (() => {
    const map = new Map<string, string>();
    for (const [en, ru] of Object.entries(RU)) if (!map.has(ru)) map.set(ru, en);
    return map;
  })();
  return ruToEnMap.get(text);
}

const LATIN_WORD = /[A-Za-z]{2,}/u;

interface Pattern {
  regex: RegExp;
  russian: string;
  /** Its fixed text's length: the longer ones are tried first. */
  weight: number;
}

let loadedLanguage: Language | null = null;
let exact: Map<string, string> | null = null;
/** The same without the marks around the words (◆, ·, …, ▾, ✳…): "· by rings" found for "by rings". */
let bare: Map<string, string> | null = null;
let patterns: Pattern[] = [];

/** Marks around the words: the words themselves, and what's before and after them. */
// (any symbol or emoji — ● ≋ ∞ ⟲ ⇋ 🗑… — and the usual punctuation round them)
const MARKS = /^([\s\p{So}\p{Sm}\p{Sk}\uFE0F\u200D·•…:;,.—–-]*)([\s\S]*?)([\s\p{So}\p{Sm}\p{Sk}\uFE0F·•…:;,.—–-]*)$/u;

function load() {
  const lang = language();
  if (exact !== null && loadedLanguage === lang) return;
  loadedLanguage = lang;
  exact = new Map();
  bare = new Map();
  patterns = [];
  cache.clear();
  const table = LOCALES[lang];
  if (table === undefined) return;
  for (const [english, translated] of Object.entries(table)) {
    if (!/\{\d+\}/u.test(english)) {
      exact.set(english, translated);
      const words = MARKS.exec(english)![2]!;
      if (words !== english && !bare.has(words)) bare.set(words, MARKS.exec(translated)![2]!);
      continue;
    }
    const parts = english.split(/\{\d+\}/u);
    const source = parts.map((part) => part.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')).join('([\\s\\S]*?)');
    patterns.push({ regex: new RegExp(`^${source}$`, 'u'), russian: translated, weight: parts.join('').length });
  }
  patterns = patterns.sort((a, b) => b.weight - a.weight);
}

const cache = new Map<string, string>();

/** Separators text is often put together with: a whole that isn't in the overlay is tried part
 *  by part. */
const JOINS = [' · ', ' — ', '\n', '. ', ': ', ', ', ' ('];

/** A pattern's match with what's put in translated; `strict`: only if every part put in has a
 *  Russian translation (so "Метка {0}" doesn't take "Метка у курсора"). */
function byPattern(text: string, depth: number, strict: boolean): string | null {
  for (const pattern of patterns) {
    const match = pattern.regex.exec(text);
    if (match === null) continue;
    const parts = match.slice(1).map((part) => (depth < 3 ? translateText(part, depth + 1) : part));
    if (strict && parts.some((part) => LATIN_WORD.test(part))) continue;
    return pattern.russian.replace(/\{(\d+)\}/gu, (_, index: string) => parts[Number(index)] ?? '');
  }
  return null;
}

function lookup(text: string, depth: number): string | null {
  load();
  const found = exact!.get(text);
  if (found !== undefined) return found;
  const [, before, words, after] = MARKS.exec(text)!;
  if (words !== text && words !== '') {
    const inner = exact!.get(words) ?? bare!.get(words);
    if (inner !== undefined) return before! + inner + after!;
  } else {
    const inner = bare!.get(text);
    if (inner !== undefined) return inner;
  }
  const strict = byPattern(text, depth, true);
  if (strict !== null) return strict;
  if (words !== text && words !== '') {
    const inner = byPattern(words, depth, true);
    if (inner !== null) return before! + inner + after!;
  }
  if (depth < 3) {
    for (const join of JOINS) {
      if (!text.includes(join)) continue;
      const parts = text.split(join);
      const done = parts.map((part) => translateText(part, depth + 1));
      if (done.some((part, index) => part !== parts[index])) return done.join(join);
    }
  }
  return byPattern(text, depth, false);
}

function translateText(text: string, depth = 0): string {
  if (language() === 'en') return text;
  const start = /^\s*/u.exec(text)![0];
  const end = /\s*$/u.exec(text)![0];
  const core = text.slice(start.length, text.length - end.length).replace(/\s+/gu, ' ');
  const found = lookup(core, depth);
  return found === null ? text : start + found + end;
}

/** Text in the language picked (the editor's English text as it is in English). */
export function translate(text: string): string {
  if (language() === 'en') return text;
  const known = cache.get(text);
  if (known !== undefined) return known;
  const done = translateText(text);
  if (cache.size > 20000) cache.clear();
  cache.set(text, done);
  return done;
}

/** English text with its {0}, {1}… filled in, in the language picked. */
export function tr(text: string, ...values: (string | number)[]): string {
  const filled = (template: string) => template.replace(/\{(\d+)\}/gu, (_, index: string) => String(values[Number(index)] ?? ''));
  if (language() === 'en') return filled(text);
  // (what's put in translated too, when it's the editor's own text — names of groups, of effects…)
  values = values.map((value) => (typeof value === 'string' ? translate(value) : value));
  load();
  const russian = exact!.get(text);
  return russian !== undefined ? filled(russian) : translate(filled(text));
}

// ----- the page in Russian ------------------------------------------------------------------------

const ATTRIBUTES = ['title', 'placeholder', 'aria-label'];
const SKIP = new Set(['SCRIPT', 'STYLE', 'TEXTAREA']);

function translateNode(node: Node) {
  if (node.nodeType === Node.TEXT_NODE) {
    const parent = node.parentElement;
    if (parent === null || SKIP.has(parent.tagName)) return;
    const text = node.nodeValue ?? '';
    const done = translate(text);
    if (done === text) return;
    // (an option without a value of its own is worth its text: keep that)
    if (parent instanceof HTMLOptionElement && !parent.hasAttribute('value')) parent.value = text;
    node.nodeValue = done;
    return;
  }
  if (!(node instanceof Element)) return;
  for (const name of ATTRIBUTES) {
    const value = node.getAttribute(name);
    if (value === null) continue;
    const done = translate(value);
    if (done !== value) node.setAttribute(name, done);
  }
  if (SKIP.has(node.tagName)) return;
  for (let child = node.firstChild; child !== null; child = child.nextSibling) translateNode(child);
}

/** In the language picked (nothing to do in English: the page is already English): the page, the
 *  canvases and the browser's questions from now on. Safe to call again (a detached window's page
 *  calls it on its own). */
export function installTranslation() {
  if (language() === 'en') return;
  const again = installed;
  installed = true;
  document.documentElement.lang = 'ru';
  translateNode(document.body);
  if (again) return;
  new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === 'characterData') translateNode(record.target);
      else if (record.type === 'attributes') translateNode(record.target);
      else for (const node of record.addedNodes) translateNode(node);
    }
  }).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRIBUTES });

  const context = CanvasRenderingContext2D.prototype;
  const fillText = context.fillText;
  const strokeText = context.strokeText;
  const measureText = context.measureText;
  context.fillText = function (text: string, x: number, y: number, maxWidth?: number) {
    if (maxWidth === undefined) fillText.call(this, translate(text), x, y);
    else fillText.call(this, translate(text), x, y, maxWidth);
  };
  context.strokeText = function (text: string, x: number, y: number, maxWidth?: number) {
    if (maxWidth === undefined) strokeText.call(this, translate(text), x, y);
    else strokeText.call(this, translate(text), x, y, maxWidth);
  };
  context.measureText = function (text: string) {
    return measureText.call(this, translate(text));
  };

  const confirm = window.confirm.bind(window);
  const alert = window.alert.bind(window);
  const prompt = window.prompt.bind(window);
  window.confirm = (message?: string) => confirm(message === undefined ? undefined : translate(message));
  window.alert = (message?: unknown) => alert(typeof message === 'string' ? translate(message) : message);
  window.prompt = (message?: string, value?: string) => prompt(message === undefined ? undefined : translate(message), value === undefined ? undefined : translate(value));
}

let installed = false;
