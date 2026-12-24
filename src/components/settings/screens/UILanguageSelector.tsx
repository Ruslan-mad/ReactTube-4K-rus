import {StyleSheet} from "react-native";

import {SettingsSelectorItem} from "../SettingsItem";
import SettingsSection from "../SettingsSection";

import {
  useTranslation,
  type TranslationKey,
  type UILanguage,
} from "@/localization";
import {useAppTheme} from "@/ui/theme";

const languageOptions: {value: UILanguage; labelKey: TranslationKey}[] = [
  {value: "en", labelKey: "settings.language.english"},
  {value: "de", labelKey: "settings.language.german"},
  {value: "ru", labelKey: "settings.language.russian"},
];

export default function UILanguageSelectorScreen() {
  const {language, setLanguage, t} = useTranslation();
  const {theme} = useAppTheme();

  return (
    <SettingsSection
      style={[styles.container, {backgroundColor: theme.colors.background}]}
      sectionTitle={t("settings.languages")}>
      {languageOptions.map(option => (
        <SettingsSelectorItem
          key={option.value}
          label={t(option.labelKey)}
          onPress={() => setLanguage(option.value)}
          selected={language === option.value}
        />
      ))}
    </SettingsSection>
  );
}

const styles = StyleSheet.create({
  container: {
    paddingVertical: 20,
  },
});
