// dataDir/settings.json。ほかの設定もいずれここに入るので、名前空間を切って持つ。
import { readJSON, writeJSON } from '../storage.ts';
import { siteFrom } from './sites.ts';

export interface KeyNavigationSettings {
  enabled: boolean;
  disabledSites: string[];
}

export interface Settings {
  keyNavigation: KeyNavigationSettings;
}

export const defaultSettings = (): Settings => ({
  keyNavigation: { enabled: true, disabledSites: ['mail.google.com', 'calendar.google.com'] },
});

/** 壊れた値や足りない値は既定で埋める。手で書き換えたファイルを信用しない境目。 */
export function parseSettings(raw: unknown): Settings {
  const fallback = defaultSettings();
  const keyNavigation = (raw as { keyNavigation?: { enabled?: unknown; disabledSites?: unknown } } | undefined)?.keyNavigation;
  const enabled = typeof keyNavigation?.enabled === 'boolean' ? keyNavigation.enabled : fallback.keyNavigation.enabled;
  const sites = keyNavigation?.disabledSites;
  if (!Array.isArray(sites)) return { keyNavigation: { ...fallback.keyNavigation, enabled } };
  const cleaned = sites.flatMap((s) => (typeof s === 'string' ? (siteFrom(s) ?? []) : []));
  return { keyNavigation: { enabled, disabledSites: [...new Set(cleaned)] } };
}

export class SettingsFile {
  private readonly file: string;
  private value: Settings;

  constructor(file: string) {
    this.file = file;
    this.value = parseSettings(readJSON(file));
  }

  get keyNavigation(): Readonly<KeyNavigationSettings> {
    return this.value.keyNavigation;
  }

  /** 変わったら true。 */
  setKeyNavigationEnabled(enabled: boolean): boolean {
    if (this.value.keyNavigation.enabled === enabled) return false;
    this.value.keyNavigation.enabled = enabled;
    writeJSON(this.file, this.value);
    return true;
  }

  /** 変わったら true。 */
  setKeyNavigationSite(site: string, disabled: boolean): boolean {
    const sites = this.value.keyNavigation.disabledSites;
    if (sites.includes(site) === disabled) return false;
    this.value.keyNavigation.disabledSites = disabled ? [...sites, site] : sites.filter((s) => s !== site);
    writeJSON(this.file, this.value);
    return true;
  }
}
