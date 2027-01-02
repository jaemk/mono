// The words of the pages, from the catalog of the language they're in (PLUME-6), and dates in it.

export const LOCALES = ["en", "fr"];
/** Each language in its own words. */
export const LOCALE_NAMES = { en: "English", fr: "Français" };
/** Which dates and numbers go with them: groups are in the US (PLUME-2). */
const REGIONAL = { en: "en-US", fr: "fr-FR" };
/** How months and weekdays are written: short ones in French have a period, also before that of a sentence. */
const NAMES = { en: "short", fr: "long" };

let now = { locale: "en", catalog: {} };

/** The language of `LOCALES` that comes first in a browser's `languages`, or else English. */
export function pick(languages) {
  const known = (languages ?? []).map((l) => l.toLowerCase().split("-")[0]);
  return known.find((l) => LOCALES.includes(l)) ?? "en";
}

export function set(locale, catalog) {
  now = { locale, catalog };
}

export const locale = () => now.locale;
/** What `Intl` is given for the language that the pages are in. */
export const regional = () => REGIONAL[now.locale];

/** `words` with each `{name}` in `fields` put in, once. */
export function fill(words, fields = {}) {
  return words.replace(/\{(\w+)\}/g, (all, name) => (name in fields ? String(fields[name]) : all));
}

/**
 * The words for `key`. With a number `n` in `fields`, those of `key.one` or `key.other` where the
 * catalog has them.
 */
export function t(key, fields = {}) {
  const { catalog } = now;
  let words = catalog[key];
  if (words === undefined && typeof fields.n === "number") {
    const plural = new Intl.PluralRules(regional()).select(fields.n);
    words = catalog[`${key}.${plural}`] ?? catalog[`${key}.other`];
    fields = { ...fields, n: number(fields.n) };
  }
  return words === undefined ? key : fill(words, fields);
}

/** Whether the catalog has words for `key`. */
export const has = (key) => key in now.catalog;

export const number = (n) => new Intl.NumberFormat(regional()).format(n);

/** A day, with its year unless that is this year's. */
export function day(at, today = new Date()) {
  const date = new Date(at);
  const year = date.getFullYear() === today.getFullYear() ? undefined : "numeric";
  const shown = { weekday: NAMES[now.locale], month: NAMES[now.locale], day: "numeric", year };
  return new Intl.DateTimeFormat(regional(), shown).format(date);
}

/** A day with the time. */
export function moment(at, today = new Date()) {
  const date = new Date(at);
  const year = date.getFullYear() === today.getFullYear() ? undefined : "numeric";
  const shown = { month: NAMES[now.locale], day: "numeric", year, hour: "numeric", minute: "2-digit" };
  return new Intl.DateTimeFormat(regional(), shown).format(date);
}

/** The weekday of an ISO number, where Monday is 1. */
export function weekday(n) {
  // January 1, 2024 was a Monday
  const date = new Date(Date.UTC(2024, 0, n));
  return new Intl.DateTimeFormat(regional(), { weekday: "long", timeZone: "UTC" }).format(date);
}

/** An hour of the day, 0 to 23. */
export function hour(n) {
  const date = new Date(Date.UTC(2024, 0, 1, n));
  const shown = { hour: "numeric", minute: "2-digit", timeZone: "UTC" };
  return new Intl.DateTimeFormat(regional(), shown).format(date);
}

/** The words for a country of an ISO 3166 code. */
export function country(code) {
  return new Intl.DisplayNames(regional(), { type: "region" }).of(code);
}
