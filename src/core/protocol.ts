export const PROTOCOL_VERSION = 1;
export const REQUIRED_FEATURES = ['companion', 'request_id'] as const;
export const CLIENT_NAME = 'pshonhub-companion';

export const LIMITS = {
  title: 300,
  author: 120,
  locator: 2048,
  thumbnail: 2048,
  itemsPerAdd: 50,
  queue: 500,
} as const;

export type InsertMode = 'end' | 'next' | 'play';
export const INSERT_MODES: readonly InsertMode[] = ['end', 'next', 'play'];

export interface MediaItem {
  id?: string;
  source: string;
  locator: string;
  title: string;
  author?: string;
  thumbnail?: string;
  duration: number;
  live: boolean;
  added_by?: string;
}

export interface Permissions {
  control: boolean;
  queue: boolean;
}

export interface Member {
  id: string;
  name: string;
  role: 'owner' | 'member';
  perms: Permissions;
  connected: boolean;
  companion?: boolean;
}

export interface Timeline {
  item: string;
  paused: boolean;
  pos: number;
  ref: number;
  rate: number;
}

export interface Playback {
  timeline: Timeline;
  hold: 'none' | 'loading' | 'buffering';
  rev: number;
  live: boolean;
}

export interface Queue {
  items: MediaItem[];
  rev: number;
}

export interface RoomSettings {
  name: string;
  visibility: 'public' | 'private';
  repeat?: 'off' | 'all' | 'one';
  default_perms: Permissions;
}

export interface Snapshot {
  room: string;
  settings: RoomSettings;
  members: Member[];
  queue: Queue;
  playback: Playback;
}

export const ERROR_CODES = [
  'bad_message',
  'unsupported_protocol',
  'not_in_room',
  'room_not_found',
  'wrong_password',
  'room_full',
  'permission_denied',
  'stale',
  'rate_limited',
  'limit',
  'resume_failed',
  'server_full',
  'not_found',
  'unauthorized',
  'token_expired',
  'duplicate',
] as const;

export type ServerErrorCode = (typeof ERROR_CODES)[number];

export type ServerMessage = { type: string; seq?: number; [key: string]: unknown };

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function str(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

export function num(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function bool(value: unknown, fallback = false): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function parsePermissions(value: unknown): Permissions {
  const v = isRecord(value) ? value : {};
  return { control: bool(v.control, true), queue: bool(v.queue, true) };
}

export function parseMember(value: unknown): Member | null {
  if (!isRecord(value) || typeof value.id !== 'string') {
    return null;
  }
  return {
    id: value.id,
    name: str(value.name),
    role: value.role === 'owner' ? 'owner' : 'member',
    perms: parsePermissions(value.perms),
    connected: bool(value.connected, true),
    companion: bool(value.companion),
  };
}

export function parseMediaItem(value: unknown): MediaItem | null {
  if (!isRecord(value) || typeof value.source !== 'string' || typeof value.locator !== 'string') {
    return null;
  }
  return {
    id: str(value.id),
    source: value.source,
    locator: value.locator,
    title: str(value.title),
    author: str(value.author),
    thumbnail: str(value.thumbnail),
    duration: num(value.duration),
    live: bool(value.live),
    added_by: str(value.added_by),
  };
}

export function parseQueue(value: unknown): Queue | null {
  if (!isRecord(value) || !Array.isArray(value.items)) {
    return null;
  }
  const items = value.items.map(parseMediaItem).filter((i): i is MediaItem => i !== null);
  return { items, rev: num(value.rev) };
}

export function parsePlayback(value: unknown): Playback | null {
  if (!isRecord(value) || !isRecord(value.timeline)) {
    return null;
  }
  const t = value.timeline;
  const hold = value.hold === 'loading' || value.hold === 'buffering' ? value.hold : 'none';
  return {
    timeline: {
      item: str(t.item),
      paused: bool(t.paused, true),
      pos: num(t.pos),
      ref: num(t.ref),
      rate: num(t.rate, 1),
    },
    hold,
    rev: num(value.rev),
    live: bool(value.live),
  };
}

export function parseSettings(value: unknown): RoomSettings | null {
  if (!isRecord(value)) {
    return null;
  }
  const repeat = value.repeat === 'all' || value.repeat === 'one' ? value.repeat : 'off';
  return {
    name: str(value.name),
    visibility: value.visibility === 'public' ? 'public' : 'private',
    repeat,
    default_perms: parsePermissions(value.default_perms),
  };
}

export function parseMembers(value: unknown): Member[] {
  return Array.isArray(value) ? value.map(parseMember).filter((m): m is Member => m !== null) : [];
}

export function parseSnapshot(value: unknown): Snapshot | null {
  if (!isRecord(value) || typeof value.room !== 'string') {
    return null;
  }
  const settings = parseSettings(value.settings);
  const queue = parseQueue(value.queue);
  const playback = parsePlayback(value.playback);
  if (!settings || !queue || !playback) {
    return null;
  }
  return { room: value.room, settings, members: parseMembers(value.members), queue, playback };
}

export function positionAt(timeline: Timeline, serverNowMs: number): number {
  if (timeline.paused) {
    return timeline.pos;
  }
  return timeline.pos + (Math.max(0, serverNowMs - timeline.ref) / 1000) * timeline.rate;
}

export function viewerCount(members: Member[]): number {
  return members.filter((m) => m.connected && !m.companion).length;
}
