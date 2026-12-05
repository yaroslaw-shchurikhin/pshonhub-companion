type Api = typeof chrome;

const scope = globalThis as unknown as { browser?: Api; chrome?: Api };

export const ext: Api = (scope.browser ?? scope.chrome) as Api;

export const IS_FIREFOX = typeof scope.browser !== 'undefined' && typeof (scope.browser.runtime as { getBrowserInfo?: unknown } | undefined)?.getBrowserInfo === 'function';

export function extensionVersion(): string {
  return ext.runtime.getManifest().version;
}

export function t(key: string, substitutions?: string | string[]): string {
  return ext.i18n.getMessage(key, substitutions) || key;
}
