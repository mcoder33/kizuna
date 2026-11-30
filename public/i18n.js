import { catalogs } from './i18n-catalog.js';

export const SUPPORTED_LOCALES = Object.freeze(['ru', 'en', 'es', 'pt-BR', 'de', 'fr', 'ja']);
export function normalizeLocale(input) {
  if (typeof input !== 'string') return null;
  const value = input.trim().replaceAll('_', '-').toLowerCase();
  const language = value.split('-')[0];
  if (language === 'pt') return 'pt-BR';
  return SUPPORTED_LOCALES.find(locale => locale.toLowerCase() === value)
    || SUPPORTED_LOCALES.find(locale => locale === language) || null;
}
export function resolveLocale(requested = 'system', preferred = []) {
  if (requested !== 'system') { const explicit = normalizeLocale(requested); if (explicit) return explicit; }
  for (const value of Array.isArray(preferred) ? preferred : [preferred]) {
    const locale = normalizeLocale(value); if (locale) return locale;
  }
  return 'ru';
}
// The device time zone stands for the visitor's location: no IP lookup and no
// external service. Only zones whose country clearly speaks a supported
// language are listed; everything else leaves the choice to the browser.
const timeZonesByLocale = {
  ru: ['Europe/Moscow', 'Europe/Kaliningrad', 'Europe/Samara', 'Europe/Volgograd', 'Europe/Saratov', 'Europe/Ulyanovsk', 'Europe/Astrakhan', 'Europe/Kirov', 'Europe/Simferopol',
    'Asia/Yekaterinburg', 'Asia/Omsk', 'Asia/Novosibirsk', 'Asia/Barnaul', 'Asia/Tomsk', 'Asia/Novokuznetsk', 'Asia/Krasnoyarsk', 'Asia/Irkutsk', 'Asia/Chita', 'Asia/Yakutsk',
    'Asia/Khandyga', 'Asia/Vladivostok', 'Asia/Ust-Nera', 'Asia/Magadan', 'Asia/Sakhalin', 'Asia/Srednekolymsk', 'Asia/Kamchatka', 'Asia/Anadyr',
    'Europe/Minsk', 'Asia/Almaty', 'Asia/Qostanay', 'Asia/Aqtobe', 'Asia/Aqtau', 'Asia/Atyrau', 'Asia/Oral', 'Asia/Qyzylorda', 'Asia/Bishkek'],
  de: ['Europe/Berlin', 'Europe/Busingen', 'Europe/Vienna', 'Europe/Zurich', 'Europe/Vaduz'],
  fr: ['Europe/Paris', 'Europe/Monaco', 'Europe/Brussels', 'Europe/Luxembourg'],
  es: ['Europe/Madrid', 'Atlantic/Canary', 'Africa/Ceuta', 'America/Argentina/', 'America/Buenos_Aires', 'America/Mexico_City', 'America/Cancun', 'America/Merida', 'America/Monterrey',
    'America/Chihuahua', 'America/Ciudad_Juarez', 'America/Ojinaga', 'America/Hermosillo', 'America/Mazatlan', 'America/Bahia_Banderas', 'America/Tijuana', 'America/Matamoros',
    'America/Bogota', 'America/Lima', 'America/Santiago', 'America/Punta_Arenas', 'America/Caracas', 'America/Guayaquil', 'America/La_Paz', 'America/Asuncion', 'America/Montevideo',
    'America/Guatemala', 'America/El_Salvador', 'America/Tegucigalpa', 'America/Managua', 'America/Costa_Rica', 'America/Panama', 'America/Havana', 'America/Santo_Domingo', 'America/Puerto_Rico'],
  'pt-BR': ['America/Sao_Paulo', 'America/Bahia', 'America/Fortaleza', 'America/Recife', 'America/Belem', 'America/Maceio', 'America/Araguaina', 'America/Santarem', 'America/Manaus',
    'America/Cuiaba', 'America/Campo_Grande', 'America/Porto_Velho', 'America/Boa_Vista', 'America/Rio_Branco', 'America/Eirunepe', 'America/Noronha',
    'Europe/Lisbon', 'Atlantic/Madeira', 'Atlantic/Azores'],
  ja: ['Asia/Tokyo'],
  en: ['Europe/London', 'Europe/Dublin', 'America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles', 'America/Phoenix', 'America/Boise', 'America/Detroit',
    'America/Indiana/', 'America/Kentucky/', 'America/North_Dakota/', 'America/Anchorage', 'America/Juneau', 'America/Sitka', 'America/Nome', 'Pacific/Honolulu',
    'America/Toronto', 'America/Vancouver', 'America/Edmonton', 'America/Winnipeg', 'America/Halifax', 'America/St_Johns', 'America/Regina', 'Australia/', 'Pacific/Auckland'],
};
// An entry ending with "/" covers a whole IANA region, e.g. America/Argentina/Cordoba.
const timeZoneEntries = Object.entries(timeZonesByLocale).flatMap(([locale, zones]) => zones.map(zone => [zone, locale]));
export function timeZoneLocale(timeZone) {
  if (typeof timeZone !== 'string' || !timeZone) return null;
  return timeZoneEntries.find(([zone]) => zone.endsWith('/') ? timeZone.startsWith(zone) : timeZone === zone)?.[1] || null;
}
export function pluralIndex(locale, count) {
  return new Intl.PluralRules(resolveLocale(locale)).select(Number(count));
}
export function translate(locale, source, params = {}) {
  const resolved = resolveLocale(locale);
  const entry = catalogs[resolved]?.[source] ?? catalogs.ru?.[source] ?? source;
  const phrase = typeof entry === 'string' ? entry : entry?.[pluralIndex(resolved, params.count)] ?? entry?.other ?? source;
  return String(phrase).replace(/\{([A-Za-z_][A-Za-z_0-9]*)\}/g, (token, name) => Object.hasOwn(params, name) ? String(params[name]) : token);
}
export function formatDate(locale, value, options = {}) {
  return new Intl.DateTimeFormat(resolveLocale(locale), options).format(value instanceof Date ? value : new Date(value));
}
