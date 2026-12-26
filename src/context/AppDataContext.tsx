import React, {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
} from "react";
import {createMMKV} from "react-native-mmkv";

import {migrateUILanguageSettings} from "@/localization/core";
import type {UILanguage} from "@/localization/types";
import type {PlayerResolutionType} from "@/utils/PlayerResolution";
import type {VideoQuality} from "@/utils/VideoQuality";
import type {LoudnessNormalizationMode} from "@/utils/music/LoudnessNormalization";

const storage = createMMKV({id: "settings"});

const settingsKey = "appSettings";

export interface AppSettings {
  vlcEnabled?: boolean;
  ownOverlayEnabled?: boolean;
  playerResolutionType?: PlayerResolutionType;
  /**
   * Pinned video quality tier (e.g. 1080), or "auto" / unset for adaptive
   * quality. Independent of `playerResolutionType`, which picks the playback
   * source. See `src/utils/VideoQuality.ts`.
   */
  videoQuality?: VideoQuality;
  hlsEnabled?: boolean;
  localHlsEnabled?: boolean;
  /**
   * Offers AV1 in the custom manifest (plan phase 2c).
   *
   * YouTube only supplies avc1 up to 1080p, so AV1 is needed for 1440p/2160p.
   * Hardware decoding starts with Apple TV 4K (3rd generation). On devices
   * without a decoder, playback stalls silently instead of reporting an error.
   * Keep this disabled until the user explicitly enables it.
   */
  av1Enabled?: boolean;
  /**
   * Fetches segments over SABR (plan phase 6).
   *
   * Experimental, and only `VISIONOS` and `IOS` are served by the SABR endpoint
   * at all. Playing the segments needs the local segment server from phase 6.5;
   * until that exists, playback falls back to the generated manifest on its own.
   */
  sabrEnabled?: boolean;
  languageSelected?: string;
  uiLanguage?: UILanguage;
  uiLanguageMigrationVersion?: 1;
  topShelfEnabled?: boolean;
  trackingEnabled?: boolean;
  /**
   * Whether the phone/tablet overlay player starts the next video on its own
   * once a video ends. Unset means on, as in the YouTube app.
   */
  autoplayEnabled?: boolean;
  /** Whether subtitles are shown, remembered across videos. */
  subtitlesEnabled?: boolean;
  /**
   * The subtitle language last chosen in the player. Separate from both the
   * YouTube content language and the UI language.
   */
  subtitleLanguage?: string;
  /**
   * Music loudness normalization from YouTube loudness metadata, see
   * `LoudnessNormalizationMode`. Unset means the default mode.
   */
  musicLoudnessNormalization?: LoudnessNormalizationMode;
  /**
   * Siri media playback ("Hey Siri, play … in ReactTube"), iOS only. Opt-in;
   * mirrored into the app group for the intents extension.
   */
  siriPlaybackEnabled?: boolean;
  /** Donates played tracks to Siri. Opt-in; donations stay on the device. */
  siriDonationsEnabled?: boolean;
  /** Sort order of the download list in the Apple Watch screen. */
  watchLibraryDownloadSort?: "added" | "name" | "size";
}

interface AppDataContext {
  appSettings: AppSettings;
  updateSettings: (settings: Partial<AppSettings>) => void;
}

// @ts-ignore
const defaultContext: AppDataContext = {
  appSettings: {},
  updateSettings: () => {},
};

const context = createContext<AppDataContext>(defaultContext);

// TODO: Add concrete implementation for Android

function getSettings() {
  // if (Platform.OS === "android") {
  //   return undefined;
  // }

  const value = storage.getString(settingsKey);
  if (value && typeof value === "string") {
    return JSON.parse(value) as AppSettings;
  }
  return undefined;
}

function getSettingsForAppStart(): AppSettings {
  const saved = getSettings() ?? {};
  const migrated = migrateUILanguageSettings(saved);
  if (migrated !== saved) storage.set(settingsKey, JSON.stringify(migrated));
  return migrated;
}

function setSettings(settings: Partial<AppSettings>): AppSettings | undefined {
  // if (Platform.OS === "android") {
  //   return;
  // }

  const curSettings = getSettings() ?? {};
  const newValue: AppSettings = {
    ...curSettings,
    ...settings,
  };
  const keys = Object.keys(newValue) as (keyof AppSettings)[];
  if (
    keys.length === Object.keys(curSettings).length &&
    keys.every(key => Object.is(newValue[key], curSettings[key]))
  ) {
    return undefined;
  }
  storage.set(settingsKey, JSON.stringify(newValue));
  return newValue;
}

interface Props {
  children: React.ReactNode;
}

export default function AppDataContextProvider({children}: Props) {
  const [settings, setSettingState] = useState<AppSettings>(
    getSettingsForAppStart,
  );

  const updateSettings = useCallback((data: Partial<AppSettings>) => {
    const update = setSettings(data);
    if (update) setSettingState(update);
  }, []);

  const value = useMemo(
    () => ({appSettings: settings, updateSettings}),
    [settings, updateSettings],
  );

  console.log("App Data rerender!");

  return <context.Provider children={children} value={value} />;
}

export function useAppData() {
  return useContext(context);
}
