import i18n from 'i18next';

// Match the app's initial English locale before i18next has resolved a language.
const applicationLocale = () => i18n.resolvedLanguage || i18n.language || 'en';

export function formatDisplayDate(date: Date, options?: Intl.DateTimeFormatOptions): string {
  return date.toLocaleDateString(applicationLocale(), options);
}

export function formatDisplayDateTime(date: Date, options?: Intl.DateTimeFormatOptions): string {
  return date.toLocaleString(applicationLocale(), options);
}
