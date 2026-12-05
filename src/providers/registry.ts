import { LIMITS } from '../core/protocol';
import { twitch } from './twitch';
import type { ParsedMedia, ProviderAdapter } from './types';
import { web, webItem } from './web';
import { youtube } from './youtube';

export const PROVIDERS: readonly ProviderAdapter[] = [youtube, twitch, web];

export function providerById(id: string): ProviderAdapter | undefined {
  return PROVIDERS.find((p) => p.id === id);
}

export function toUrl(input: string | undefined | null): URL | null {
  if (!input || input.length > LIMITS.locator) {
    return null;
  }
  try {
    const url = new URL(input);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
}

export function parseMedia(input: string | undefined | null, enabled?: readonly string[]): ParsedMedia | null {
  const url = toUrl(input);
  if (!url) {
    return null;
  }
  for (const provider of PROVIDERS) {
    if (enabled && !enabled.includes(provider.id)) {
      continue;
    }
    const parsed = provider.parse(url);
    if (parsed) {
      return parsed;
    }
  }
  return null;
}

export function parseAnyPage(input: string | undefined | null): ParsedMedia | null {
  const url = toUrl(input);
  if (!url || url.username || url.password) {
    return null;
  }
  return { provider: 'web', item: webItem(url) };
}

export function documentPatterns(enabled?: readonly string[]): string[] {
  return PROVIDERS.filter((p) => !enabled || enabled.includes(p.id)).flatMap((p) =>
    p.hosts.map((host) => `*://${host}/*`),
  );
}

export function linkPatterns(enabled?: readonly string[]): string[] {
  return PROVIDERS.filter((p) => !enabled || enabled.includes(p.id)).flatMap((p) => [
    ...p.hosts.map((host) => `*://${host}/*`),
    ...(p.linkPatterns ?? []),
  ]);
}
