import { newRequestId } from '../core/connection';
import { CompanionError, toCompanionError, type ErrorCode } from '../core/errors';
import { LIMITS, type InsertMode, type MediaItem } from '../core/protocol';
import { parseAnyPage, parseMedia, providerById } from '../providers/registry';
import { truncate, type Fetcher, type PageHints } from '../providers/types';
import type { Hub } from './hub';

export const PLAYLIST_LIMIT = 200;

export interface AddRequest {
  url: string;
  mode?: InsertMode;
  room?: string;
  playlist?: boolean;
  hints?: PageHints;
  allowDuplicates?: boolean;
  anyPage?: boolean;
}

export interface OperationResult {
  ok: boolean;
  code?: ErrorCode;
  added: number;
  existing: number;
  room?: string;
  roomName?: string;
  mode?: InsertMode;
}

export interface OperationDeps {
  hub: Hub;
  fetch: Fetcher;
  describeTimeoutMs?: number;
  coalesceMs?: number;
  now?: () => number;
}

export function failure(error: unknown): OperationResult {
  return { ok: false, code: toCompanionError(error).code, added: 0, existing: 0 };
}

function withHints(item: MediaItem, hints: PageHints | undefined): MediaItem {
  if (!hints) {
    return item;
  }
  return {
    ...item,
    title: item.title || truncate(hints.title ?? '', LIMITS.title),
    author: item.author || truncate(hints.author ?? '', LIMITS.author),
    thumbnail: item.thumbnail || (hints.thumbnail?.startsWith('https://') ? hints.thumbnail : ''),
    duration: item.duration || (hints.live ? 0 : (hints.duration ?? 0)),
    live: item.live || hints.live === true,
  };
}

function fallbackTitle(item: MediaItem, label: string): string {
  if (item.title && item.title !== item.locator) {
    return item.title;
  }
  if (item.author) {
    return truncate(item.author, LIMITS.title);
  }
  try {
    const url = new URL(item.locator);
    return truncate(`${label}: ${url.hostname.replace(/^www\./, '')}${url.pathname}${url.search}`, LIMITS.title);
  } catch {
    return label;
  }
}

function chunks<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size));
  }
  return out;
}

export function plan(
  items: MediaItem[],
  mode: InsertMode,
  hasCurrent: boolean,
): { items: MediaItem[]; mode: InsertMode }[] {
  const parts = chunks(items, LIMITS.itemsPerAdd);
  if (mode === 'end' || parts.length <= 1) {
    return parts.map((part) => ({ items: part, mode }));
  }
  if (!hasCurrent) {
    return parts.map((part, i) => ({ items: part, mode: i === 0 ? mode : 'end' }));
  }
  const rest = parts.slice(1).reverse().map((part) => ({ items: part, mode: 'next' as InsertMode }));
  return [...rest, { items: parts[0]!, mode }];
}

export class Operations {
  private readonly deps: OperationDeps;
  private readonly inflight = new Map<string, { promise: Promise<OperationResult>; at: number }>();

  constructor(deps: OperationDeps) {
    this.deps = deps;
  }

  add(request: AddRequest): Promise<OperationResult> {
    const now = (this.deps.now ?? Date.now)();
    const key = JSON.stringify([request.room ?? '', request.mode ?? '', request.url, !!request.playlist]);
    const previous = this.inflight.get(key);
    if (previous && now - previous.at < (this.deps.coalesceMs ?? 3000)) {
      return previous.promise;
    }
    const promise = this.run(request)
      .catch(failure)
      .then((result) => {
        if (!result.ok && this.inflight.get(key)?.promise === promise) {
          this.inflight.delete(key);
        }
        return result;
      });
    this.inflight.set(key, { promise, at: now });
    for (const [k, v] of this.inflight) {
      if (now - v.at > 60000) {
        this.inflight.delete(k);
      }
    }
    return promise;
  }

  private async items(request: AddRequest, enabled: readonly string[], room: string): Promise<MediaItem[]> {
    const parsed = parseMedia(request.url, enabled) ?? (request.anyPage ? parseAnyPage(request.url) : null);
    if (!parsed) {
      throw new CompanionError('unsupported_url');
    }
    const provider = providerById(parsed.provider);
    const context = {
      fetch: this.deps.fetch,
      signal: AbortSignal.timeout(this.deps.describeTimeoutMs ?? 8000),
    };
    if (request.playlist) {
      if (!parsed.playlist || !provider?.expandPlaylist) {
        throw new CompanionError('unsupported_url');
      }
      const space = await this.deps.hub.withConnection(room, async (c) =>
        Math.max(0, LIMITS.queue - (c.snapshot?.queue.items.length ?? 0)),
      );
      if (space === 0) {
        throw new CompanionError('limit');
      }
      let items: MediaItem[];
      try {
        items = await provider.expandPlaylist(parsed.playlist, context, Math.min(PLAYLIST_LIMIT, space));
      } catch {
        throw new CompanionError('metadata_failed');
      }
      if (items.length === 0) {
        throw new CompanionError('empty_playlist');
      }
      return items.map((item) => ({ ...item, title: fallbackTitle(item, provider.label) }));
    }
    if (!parsed.item) {
      throw new CompanionError('unsupported_url');
    }
    let item = parsed.item;
    if (provider?.describe) {
      try {
        item = await provider.describe(item, context);
      } catch {
        item = parsed.item;
      }
    }
    item = withHints(item, request.hints);
    return [{ ...item, title: fallbackTitle(item, provider?.label ?? item.source) }];
  }

  private async run(request: AddRequest): Promise<OperationResult> {
    const hub = this.deps.hub;
    const settings = await hub.settings();
    const room = await hub.resolveRoom(request.room);
    if (room.invalid) {
      throw new CompanionError(room.invalid as ErrorCode);
    }
    const mode = request.mode ?? settings.defaultMode;
    const { perms, hasCurrent } = await hub.withConnection(room.key, async (c) => {
      const p = c.snapshot?.members.find((m) => m.id === c.memberId);
      const current = c.snapshot?.playback.timeline.item ?? '';
      const known = !!current && !!c.snapshot?.queue.items.some((i) => i.id === current);
      return { perms: p?.role === 'owner' ? { control: true, queue: true } : p?.perms, hasCurrent: known };
    });
    if (!perms?.queue || (mode === 'play' && !perms.control)) {
      throw new CompanionError('permission_denied');
    }
    const items = await this.items(request, settings.enabledProviders, room.key);
    let added = 0;
    let existing = 0;
    for (const part of plan(items, mode, hasCurrent)) {
      const ack = await hub.command(
        room.key,
        { type: 'queue_add', items: part.items, mode: part.mode, unique: !request.allowDuplicates },
        newRequestId(),
      ).catch((error: unknown) => {
        const e = toCompanionError(error);
        if (e.code === 'duplicate' && items.length > 1) {
          existing += part.items.length;
          return null;
        }
        throw e;
      });
      if (ack) {
        added += Array.isArray(ack.items) ? ack.items.length : 0;
        existing += Array.isArray(ack.existing) ? ack.existing.length : 0;
      }
    }
    if (added === 0 && existing > 0 && !(mode === 'play' && items.length === 1)) {
      return { ok: false, code: 'duplicate', added, existing, room: room.key, roomName: room.roomName, mode };
    }
    return { ok: true, added, existing, room: room.key, roomName: room.roomName, mode };
  }
}
