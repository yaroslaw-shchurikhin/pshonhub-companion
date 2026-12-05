import { PROVIDERS } from './providers/registry';

export type Target = 'firefox' | 'chromium';

export const GECKO_ID = 'pshonhub-companion@pshonhub';
export const FIREFOX_MIN_VERSION = '128.0';
export const CHROMIUM_MIN_VERSION = '116';

const FETCH_HOSTS = ['www.youtube.com'];

function unique(values: string[]): string[] {
  return [...new Set(values)];
}

export function contentScriptMatches(): string[] {
  return unique(PROVIDERS.filter((p) => p.page).flatMap((p) => p.hosts.map((host) => `*://${host}/*`)));
}

export function hostPermissions(): string[] {
  return unique([...FETCH_HOSTS.map((host) => `*://${host}/*`), ...contentScriptMatches()]);
}

export function buildManifest(target: Target, version: string): Record<string, unknown> {
  const icons = { 16: 'icons/icon-16.png', 32: 'icons/icon-32.png', 48: 'icons/icon-48.png', 128: 'icons/icon-128.png' };
  const manifest: Record<string, unknown> = {
    manifest_version: 3,
    name: '__MSG_extName__',
    short_name: 'PshonHub',
    description: '__MSG_extDescription__',
    version,
    default_locale: 'en',
    icons,
    action: { default_title: '__MSG_extName__', default_popup: 'popup.html', default_icon: icons },
    options_ui: { page: 'options.html', open_in_tab: true },
    permissions: ['storage', 'contextMenus', 'notifications', 'activeTab'],
    host_permissions: hostPermissions(),
    content_scripts: [{ matches: contentScriptMatches(), js: ['content.js'], run_at: 'document_idle' }],
    content_security_policy: {
      extension_pages: "script-src 'self'; object-src 'none'; base-uri 'none'",
    },
  };
  if (target === 'firefox') {
    manifest.background = { scripts: ['background.js'] };
    manifest.browser_specific_settings = {
      gecko: {
        id: GECKO_ID,
        strict_min_version: FIREFOX_MIN_VERSION,
        data_collection_permissions: { required: ['none'] },
      },
    };
  } else {
    manifest.background = { service_worker: 'background.js' };
    manifest.minimum_chrome_version = CHROMIUM_MIN_VERSION;
  }
  return manifest;
}
