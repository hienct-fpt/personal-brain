// UI language (vi | en | ja). The source text in the code is Vietnamese and is its own key: tr(vietnamese_text, { n }) returns
// the key for vi and the dict entry otherwise (a missing entry falls back to Vietnamese). {name} = placeholder.
import { loadConfig } from './lib.mjs';
import { EN, JA } from './dict.mjs';

export const LANGS = { vi: 'Tiếng Việt', en: 'English', ja: '日本語' };
const DICTS = { vi: {}, en: EN, ja: JA };

let lang = null;
export const getLang = () => (lang ??= (LANGS[loadConfig().uiLang] ? loadConfig().uiLang : 'vi'));
export const setLang = (l) => { lang = LANGS[l] ? l : 'vi'; };
export const dictFor = (l) => DICTS[l] ?? {};

export function tr(s, vars) {
  const out = dictFor(getLang())[s] ?? s;
  return vars ? out.replace(/\{(\w+)\}/g, (m, k) => (vars[k] ?? m)) : out;
}
