export type CoreUILanguage = "en" | "de" | "ru";

export const defaultCoreUILanguage: CoreUILanguage = "ru";

export function normalizeCoreUILanguage(value: unknown): CoreUILanguage {
  return value === "de" || value === "en" || value === "ru"
    ? value
    : defaultCoreUILanguage;
}

export function getCoreUILanguageFromSettings(settings: {
  uiLanguage?: unknown;
}): CoreUILanguage {
  return normalizeCoreUILanguage(settings.uiLanguage);
}

export function migrateUILanguageSettings<
  T extends {
    uiLanguage?: unknown;
    uiLanguageMigrationVersion?: number;
  },
>(settings: T): T | (T & {uiLanguage: "ru"; uiLanguageMigrationVersion: 1}) {
  if (settings.uiLanguageMigrationVersion === 1) {
    return settings;
  }

  return {
    ...settings,
    uiLanguage: "ru",
    uiLanguageMigrationVersion: 1,
  };
}

export function resolveTranslation(
  language: CoreUILanguage,
  key: string,
  values: Record<string, string | number>,
  resources: Partial<Record<CoreUILanguage, Partial<Record<string, string>>>>,
): string | undefined {
  const template = resources[language]?.[key] ?? resources.en?.[key];

  return template?.replace(/\{(\w+)\}/g, (placeholder, name: string) =>
    Object.prototype.hasOwnProperty.call(values, name)
      ? String(values[name])
      : placeholder,
  );
}
