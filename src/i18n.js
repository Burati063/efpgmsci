'use strict';
/**
 * English / Amharic localisation for the whole system.
 *
 * UI pages are written in English. When the active language is Amharic the
 * rendered HTML is passed through translateHtml(), which translates text nodes
 * and the small set of translatable attributes using the dictionary in
 * i18n-am.json. Records, names, plate numbers and amounts are left untouched.
 */
const DICT = require('./i18n-am.json');

const COOKIE = 'epf_lang';
const LANGS = [
  { code: 'en', label: 'English', short: 'EN' },
  { code: 'am', label: 'አማርኛ', short: 'አማ' },
];
const LANG_CODES = LANGS.map((l) => l.code);

function pickLang(cookies = {}, query = {}) {
  const q = String(query.lang || '').toLowerCase();
  if (LANG_CODES.includes(q)) return q;
  const c = String(cookies[COOKIE] || '').toLowerCase();
  return LANG_CODES.includes(c) ? c : 'en';
}

const norm = (s) => String(s).replace(/\s+/g, ' ').trim();
const decode = (s) =>
  s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ');

/* ------------------------------------------------------------------ */
/* lookup                                                              */
/* ------------------------------------------------------------------ */
function lookup(text) {
  const key = norm(decode(text));
  if (!key) return null;
  if (Object.prototype.hasOwnProperty.call(DICT, key)) return DICT[key];
  const lower = key.toLowerCase();
  if (Object.prototype.hasOwnProperty.call(DICT, lower)) return DICT[lower];
  return null;
}

/** Translate one segment, keeping a leading number / percent prefix. */
function translateSegment(segment) {
  const direct = lookup(segment);
  if (direct) return direct;
  const m = /^([\d.,%]+\s*)(.+)$/.exec(segment);
  if (m) {
    const rest = lookup(m[2]);
    if (rest) return m[1] + rest;
  }
  return null;
}

const inner = (s) => translateSegment(s) || s;

/** Ethiopian month names, used for every date rendered in the interface. */
const MONTHS = {
  Jan: 'ጃንዩወሪ', Feb: 'ፌብሩወሪ', Mar: 'ማርች', Apr: 'ኤፕሪል', May: 'ሜይ', Jun: 'ጁን',
  Jul: 'ጁላይ', Aug: 'ኦገስት', Sep: 'ሴፕቴምበር', Oct: 'ኦክቶበር', Nov: 'ኖቬምበር', Dec: 'ዲሴምበር',
};

/** Dynamic references that only differ by an identifier, amount or timestamp. */
const PATTERNS = [
  [/^(\d{1,2}) ([A-Z][a-z]{2}) (\d{4}), (\d{2}:\d{2})$/, (m) => `${m[1]} ${MONTHS[m[2]] || m[2]} ${m[3]}፣ ${m[4]}`],
  [/^(\d{1,2}) ([A-Z][a-z]{2}) (\d{4})$/, (m) => `${m[1]} ${MONTHS[m[2]] || m[2]} ${m[3]}`],
  [/^· (\d{1,2}) ([A-Z][a-z]{2}) (\d{4}), (\d{2}:\d{2})$/, (m) => `· ${m[1]} ${MONTHS[m[2]] || m[2]} ${m[3]}፣ ${m[4]}`],
  [/^([\d,.]+)\s*ETB\/h$/, (m) => `${m[1]} ብር/ሰዓት`],
  [/^([\d,.]+)\s*ETB$/, (m) => `${m[1]} ብር`],
  [/^(\d+) h$/, (m) => `${m[1]} ሰዓት`],
  [/^([\d,.]+) ETB reported cost$/, (m) => `${m[1]} ብር የተዘገበ ወጪ`],
  [/^(\d+)\/(\d+) checked$/, (m) => `${m[1]}/${m[2]} ተመርምሯል`],
  [/^(\d+)\/(\d+) complete$/, (m) => `${m[1]}/${m[2]} ተጠናቅቋል`],
  [/^(\d+) accepted$/, (m) => `${m[1]} ተቀብለዋል`],
  [/^round (\d+)$/i, (m) => `ዙር ${m[1]}`],
  [/^Stage ([A-Z]+) · (.+)$/, (m) => `ደረጃ ${m[1]} · ${inner(m[2])}`],
  [/^Level (\d+) · (.+)$/, (m) => `ደረጃ ${m[1]} · ${inner(m[2])}`],
  [/^Created (.+) by (.+)$/, (m) => `የተፈጠረ ${inner(m[1])} በ${inner(m[2])}`],
  [/^Job Card ([A-Za-z0-9-]+)$/, (m) => `የሥራ ካርድ ${m[1]}`],
  [/^Claim ([A-Za-z0-9-]+)$/, (m) => `የይገባኛል ጥያቄ ${m[1]}`],
  [/^Form ([A-Za-z0-9-]+)$/, (m) => `ቅጽ ${m[1]}`],
  [/^Edit (.+)$/, (m) => `${inner(m[1])} አስተካክል`],
  [/^Recorded (.+) by (.+)$/, (m) => `የተመዘገበ ${m[1]} በ${m[2]}`],
  [/^(.+) \((.+)\)$/, (m) => `${inner(m[1])} (${inner(m[2])})`],
  [/^(.+?) workshop · capacity (\d+)$/, (m) => `${inner(m[1])} አውደ ጥገና · አቅም ${m[2]}`],
  [/^(.+) \((-?\d+)\)$/, (m) => `${inner(m[1])} (${m[2]})`],
  [/^Generated from the live registry on ([^.]+)\. (.+)$/, (m) => `ከቀጥታ መዝገብ በ${m[1]} የተዘጋጀ። ${inner(m[2])}`],
  [/^[Bb]elow ([\d.,]+ ETB)$/, (m) => `ከ${m[1]} በታች`],
  [/^Current stage: (.+)$/, (m) => `የአሁኑ ደረጃ፡ ${inner(m[1])}`],
];

/** Whole string: dictionary, then " · " segment fallback, then suffix fallback. */
function translateString(text) {
  const whole = lookup(text);
  if (whole) return whole;

  for (const [re, fn] of PATTERNS) {
    const m = re.exec(text);
    if (m) return fn(m);
  }

  for (const sep of [' · ', '; ']) {
    if (!text.includes(sep)) continue;
    let translated = 0;
    const parts = text.split(sep);
    const out = parts.map((p) => {
      const t = translateSegment(p);
      if (t) { translated += 1; return t; }
      return p;
    });
    if (translated) return out.join(sep);
  }

  return null;
}

function t(lang, text) {
  if (lang !== 'am' || text === null || text === undefined) return text;
  const str = String(text);
  if (!/[A-Za-z]/.test(str)) return str;
  const out = translateString(str);
  return out === null ? str : out;
}

/* ------------------------------------------------------------------ */
/* html translation                                                    */
/* ------------------------------------------------------------------ */
const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'TEXTAREA', 'PRE', 'CODE']);
const TRANSLATABLE_ATTRS = ['placeholder', 'title', 'aria-label', 'alt', 'data-label-show', 'data-label-hide'];

function translateAttrValue(value) {
  const out = translateString(value);
  return out === null ? value : out;
}

function translateTextNode(node) {
  const leading = (node.match(/^\s*/) || [''])[0];
  const trailing = (node.match(/\s*$/) || [''])[0];
  const core = node.slice(leading.length, node.length - trailing.length);
  if (!core || !/[A-Za-z]/.test(core)) return node;
  const out = translateString(core);
  if (out === null) return node;
  return leading + out + trailing;
}

function translateTag(tag) {
  return tag.replace(
    new RegExp(`(\\s)(${TRANSLATABLE_ATTRS.join('|')})="([^"]*)"`, 'g'),
    (full, space, attr, value) => {
      const out = translateAttrValue(decode(value));
      return out === value ? full : `${space}${attr}="${out.replace(/"/g, '&quot;')}"`;
    }
  );
}

function translateHtml(html) {
  if (typeof html !== 'string' || html.indexOf('<') === -1) return html;
  const parts = html.split(/(<[^>]*>)/);
  const skip = [];
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i];
    if (part.startsWith('<') && part.endsWith('>')) {
      const m = /^<\s*(\/?)\s*([a-zA-Z0-9]+)/.exec(part);
      if (m) {
        const tag = m[2].toUpperCase();
        if (SKIP_TAGS.has(tag)) {
          if (m[1]) skip.pop();
          else skip.push(tag);
        }
      }
      parts[i] = translateTag(part);
    } else if (!skip.length) {
      parts[i] = translateTextNode(part);
    }
  }
  return parts.join('');
}

module.exports = {
  COOKIE, LANGS, LANG_CODES, pickLang, t, translateHtml, DICT,
};
