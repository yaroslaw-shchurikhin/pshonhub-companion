import type { MediaItem } from '../core/protocol';

export interface PlaylistRef {
  id: string;
  url: string;
}

export interface ParsedMedia {
  provider: string;
  item?: MediaItem;
  playlist?: PlaylistRef;
}

export interface PageHints {
  title?: string;
  author?: string;
  duration?: number;
  live?: boolean;
  thumbnail?: string;
}

export type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

export interface ProviderContext {
  fetch: Fetcher;
  signal?: AbortSignal;
}

export interface MountPoint {
  parent: Element;
  before?: Element | null;
  variant: 'inline' | 'compact' | 'floating';
}

export interface PageIntegration {
  navigationEvents?: readonly string[];
  findMount(document: Document, location: Location): MountPoint | null;
  readHints(document: Document, location: Location): PageHints;
}

export interface ProviderAdapter {
  id: string;
  label: string;
  hosts: readonly string[];
  linkPatterns?: readonly string[];
  parse(url: URL): ParsedMedia | null;
  describe?(item: MediaItem, context: ProviderContext): Promise<MediaItem>;
  expandPlaylist?(playlist: PlaylistRef, context: ProviderContext, limit: number): Promise<MediaItem[]>;
  page?: PageIntegration;
}

export function hostPatterns(hosts: readonly string[]): string[] {
  return hosts.map((host) => `https://${host}/*`);
}

export function truncate(text: string, max: number): string {
  const trimmed = text.trim();
  if (new TextEncoder().encode(trimmed).length <= max) {
    return trimmed;
  }
  let out = '';
  let size = 0;
  for (const ch of trimmed) {
    const n = new TextEncoder().encode(ch).length;
    if (size + n > max) {
      break;
    }
    out += ch;
    size += n;
  }
  return out;
}
