/** Language selector of the settings: "automatic" plus every supported language, named in itself. */
import { LOCALES, LOCALE_CODES, isLocale, type LocalePreference } from '../../lib/i18n';

/**
 * Select of a language preference.
 * @param autoLabel text of the "automatic" option (already translated; it should name what automatic means)
 */
export function LanguageSelect({
  value,
  onChange,
  autoLabel,
}: {
  value: LocalePreference;
  onChange: (value: LocalePreference) => void;
  autoLabel: string;
}) {
  return (
    <select className="field" value={value} onChange={(e) => onChange(isLocale(e.target.value) ? e.target.value : 'auto')}>
      <option value="auto">{autoLabel}</option>
      {LOCALE_CODES.map((code) => (
        <option key={code} value={code} lang={code}>
          {LOCALES[code].nativeName}
        </option>
      ))}
    </select>
  );
}
