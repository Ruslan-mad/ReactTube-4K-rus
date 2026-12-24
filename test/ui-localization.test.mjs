import assert from "node:assert/strict";
import test from "node:test";

import {
  getCoreUILanguageFromSettings,
  migrateUILanguageSettings,
  normalizeCoreUILanguage,
  resolveTranslation,
} from "../src/localization/core.ts";
import {de} from "../src/localization/de.ts";
import {en} from "../src/localization/en.ts";
import {ru} from "../src/localization/ru.ts";
import {getThemeTypographyTarget} from "../src/ui/theme/themeSelection.ts";
import {phoneTypography, tvTypography} from "../src/ui/theme/typography.ts";

test("selects phone and TV typography within the same semantic theme", () => {
  assert.equal(getThemeTypographyTarget(false), "phone");
  assert.equal(getThemeTypographyTarget(true), "tv");
  assert.ok(
    tvTypography.titleLarge.fontSize > phoneTypography.titleLarge.fontSize,
  );
});

test("reads the persisted UI language independently from content language", () => {
  assert.equal(
    getCoreUILanguageFromSettings({
      languageSelected: "de",
      uiLanguage: "en",
    }),
    "en",
  );
  assert.equal(normalizeCoreUILanguage("de"), "de");
  assert.equal(normalizeCoreUILanguage("ru"), "ru");
  assert.equal(normalizeCoreUILanguage("fr"), "ru");
  assert.equal(normalizeCoreUILanguage(undefined), "ru");
});

test("keeps English, German, and Russian translation keys aligned", () => {
  assert.deepEqual(Object.keys(de).sort(), Object.keys(en).sort());
  assert.deepEqual(Object.keys(ru).sort(), Object.keys(en).sort());
});

test("keeps interpolation placeholders intact in Russian strings", () => {
  const placeholders = value =>
    [...value.matchAll(/\{[A-Za-z_]\w*\}/g)].map(([name]) => name).sort();

  for (const [key, value] of Object.entries(en)) {
    assert.deepEqual(placeholders(ru[key]), placeholders(value), key);
  }
});

test("uses Russian for the first upgraded launch and keeps later choices", () => {
  assert.deepEqual(
    migrateUILanguageSettings({uiLanguage: "en", languageSelected: "en"}),
    {
      uiLanguage: "ru",
      uiLanguageMigrationVersion: 1,
      languageSelected: "en",
    },
  );
  const savedChoice = {
    uiLanguage: "de",
    languageSelected: "ru",
    uiLanguageMigrationVersion: 1,
  };
  assert.equal(migrateUILanguageSettings(savedChoice), savedChoice);
});

test("falls back to English when a locale entry is unavailable", () => {
  const resources = {
    en: {"common.retry": "Try again"},
    de: {},
  };

  assert.equal(
    resolveTranslation("de", "common.retry", {}, resources),
    "Try again",
  );
});
