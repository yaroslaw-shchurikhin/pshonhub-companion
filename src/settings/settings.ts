import { INSERT_MODES, type InsertMode } from '../core/protocol';
import { normalizeServerAddress } from '../core/address';
import { PROVIDERS } from '../providers/registry';

export type NotificationLevel = 'all' | 'errors' | 'off';
export type Theme = 'system' | 'dark' | 'light';

export interface Settings {
  server: string;
  defaultRoom: string;
  enabledProviders: string[];
  defaultMode: InsertMode;
  notifications: NotificationLevel;
  theme: Theme;
}

export const DEFAULT_SETTINGS: Settings = {
  server: '',
  defaultRoom: '',
  enabledProviders: PROVIDERS.map((p) => p.id),
  defaultMode: 'end',
  notifications: 'all',
  theme: 'system',
};

const KEY = 'settings';

export interface SettingsStorage {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
}

export function sanitizeSettings(value: unknown): Settings {
  const v = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  const providers = PROVIDERS.map((p) => p.id);
  const enabled = Array.isArray(v.enabledProviders)
    ? v.enabledProviders.filter((id): id is string => typeof id === 'string' && providers.includes(id))
    : DEFAULT_SETTINGS.enabledProviders;
  return {
    server: typeof v.server === 'string' ? (normalizeServerAddress(v.server) ?? '') : '',
    defaultRoom: typeof v.defaultRoom === 'string' ? v.defaultRoom : '',
    enabledProviders: enabled,
    defaultMode: INSERT_MODES.includes(v.defaultMode as InsertMode) ? (v.defaultMode as InsertMode) : 'end',
    notifications: v.notifications === 'errors' || v.notifications === 'off' ? v.notifications : 'all',
    theme: v.theme === 'dark' || v.theme === 'light' ? v.theme : 'system',
  };
}

export async function loadSettings(storage: SettingsStorage): Promise<Settings> {
  const stored = await storage.get(KEY);
  return sanitizeSettings(stored[KEY]);
}

export async function saveSettings(storage: SettingsStorage, changes: Partial<Settings>): Promise<Settings> {
  const current = await loadSettings(storage);
  const next = sanitizeSettings({ ...current, ...changes });
  await storage.set({ [KEY]: next });
  return next;
}

export const SETTINGS_KEY = KEY;
