import { describe, expect, it } from 'vitest';
import { parseMenuId } from '../../src/background/menus';
import { plan } from '../../src/background/operations';
import { ERROR_CODES, positionAt, viewerCount, type MediaItem } from '../../src/core/protocol';
import { errorMessageKey, isAccessLost, isRetryable } from '../../src/core/errors';
import { DEFAULT_SETTINGS, sanitizeSettings } from '../../src/settings/settings';
import { MemoryCredentialStore, roomKey } from '../../src/auth/credentials';
import { ownPermissions, summarize } from '../../src/background/hub';
import { formatTime } from '../../src/ui/format';

const items = (n: number): MediaItem[] =>
  Array.from({ length: n }, (_, i) => ({ source: 'web', locator: `https://e.org/${i}`, title: `${i}`, duration: 0, live: false }));

describe('plan', () => {
  it('keeps a small batch as one request', () => {
    expect(plan(items(3), 'next', true)).toEqual([{ items: items(3), mode: 'next' }]);
  });

  it('splits end batches in order', () => {
    const parts = plan(items(120), 'end', true);
    expect(parts.map((p) => [p.items.length, p.mode])).toEqual([
      [50, 'end'],
      [50, 'end'],
      [20, 'end'],
    ]);
    expect(parts[0]?.items[0]?.title).toBe('0');
  });

  it('sends later next chunks first so the order is kept', () => {
    const parts = plan(items(120), 'next', true);
    expect(parts.map((p) => [p.items[0]?.title, p.mode])).toEqual([
      ['100', 'next'],
      ['50', 'next'],
      ['0', 'next'],
    ]);
  });

  it('plays the first chunk last for play mode', () => {
    const parts = plan(items(60), 'play', true);
    expect(parts.map((p) => [p.items[0]?.title, p.mode])).toEqual([
      ['50', 'next'],
      ['0', 'play'],
    ]);
  });

  it('appends later chunks when nothing is playing', () => {
    const parts = plan(items(60), 'play', false);
    expect(parts.map((p) => [p.items[0]?.title, p.mode])).toEqual([
      ['0', 'play'],
      ['50', 'end'],
    ]);
  });
});

describe('parseMenuId', () => {
  it('reads add actions', () => {
    expect(parseMenuId('link-next')).toEqual({ kind: 'add', target: 'link', mode: 'next', playlist: false });
    expect(parseMenuId('page-playlist')).toEqual({ kind: 'add', target: 'page', mode: 'end', playlist: true });
  });

  it('reads room selections with keys that contain separators', () => {
    expect(parseMenuId('room-link:ws://h:1/ws#abc')).toEqual({ kind: 'room', key: 'ws://h:1/ws#abc' });
  });

  it('ignores unknown ids', () => {
    expect(parseMenuId('sep-link')).toBeNull();
    expect(parseMenuId(42)).toBeNull();
  });
});

describe('protocol helpers', () => {
  it('computes the playback position', () => {
    expect(positionAt({ item: 'a', pos: 10, rate: 1, paused: true, ref: 0 }, 5000)).toBe(10);
    expect(positionAt({ item: 'a', pos: 10, rate: 1, paused: false, ref: 1000 }, 3000)).toBe(12);
    expect(positionAt({ item: 'a', pos: 10, rate: 2, paused: false, ref: 1000 }, 500)).toBe(10);
  });

  it('counts connected viewers without companions', () => {
    expect(
      viewerCount([
        { id: '1', name: 'a', role: 'owner', connected: true, perms: { control: true, queue: true } },
        { id: '2', name: 'b', role: 'member', connected: false, perms: { control: true, queue: true } },
        { id: '3', name: 'c', role: 'member', connected: true, companion: true, perms: { control: true, queue: true } },
      ]),
    ).toBe(1);
  });
});

describe('errors', () => {
  it('has a message for every server error code', () => {
    for (const code of ERROR_CODES) {
      expect(errorMessageKey(code)).toMatch(/^error[A-Z]/);
    }
  });

  it('classifies codes', () => {
    expect(isAccessLost('token_expired')).toBe(true);
    expect(isAccessLost('unauthorized')).toBe(true);
    expect(isAccessLost('permission_denied')).toBe(false);
    expect(isRetryable('connection_lost')).toBe(true);
    expect(isRetryable('duplicate')).toBe(false);
  });
});

describe('settings', () => {
  it('uses defaults for bad input', () => {
    expect(sanitizeSettings(null)).toEqual(DEFAULT_SETTINGS);
    expect(sanitizeSettings({ defaultMode: 'evil', theme: 3, notifications: 'loud', enabledProviders: 'x' })).toEqual(DEFAULT_SETTINGS);
  });

  it('keeps valid values and drops unknown providers', () => {
    expect(
      sanitizeSettings({ server: 'example.org:8787', enabledProviders: ['twitch', 'nope'], defaultMode: 'play', theme: 'light', notifications: 'off' }),
    ).toMatchObject({ server: 'ws://example.org:8787/ws', enabledProviders: ['twitch'], defaultMode: 'play', theme: 'light', notifications: 'off' });
  });
});

describe('credentials', () => {
  it('stores rooms by server and room id', async () => {
    const store = new MemoryCredentialStore();
    const key = roomKey('ws://h/ws', 'r1');
    await store.put({ key, server: 'ws://h/ws', room: 'r1', member: 'm', token: 't', roomName: 'R', memberName: 'C', pairedAt: 1 });
    expect((await store.get(key))?.token).toBe('t');
    expect(await store.list()).toHaveLength(1);
    await store.remove(key);
    expect(await store.list()).toHaveLength(0);
  });

  it('never puts the token in a room summary', () => {
    const summary = summarize({ key: 'k', server: 's', room: 'r', member: 'm', token: 'secret', roomName: 'R', memberName: 'C', pairedAt: 1 });
    expect(JSON.stringify(summary)).not.toContain('secret');
  });

  it('gives the owner full permissions', () => {
    const snapshot = {
      room: 'r',
      settings: { name: 'R', visibility: 'private' as const, default_perms: { control: false, queue: false } },
      members: [{ id: 'm', name: 'C', role: 'owner' as const, connected: false, perms: { control: false, queue: false } }],
      queue: { rev: 0, items: [] },
      playback: { rev: 0, hold: 'none' as const, live: false, timeline: { item: '', pos: 0, rate: 1, paused: true, ref: 0 } },
    };
    expect(ownPermissions(snapshot, 'm')).toEqual({ control: true, queue: true });
    expect(ownPermissions(snapshot, 'x')).toBeUndefined();
  });
});

describe('formatTime', () => {
  it('formats durations', () => {
    expect(formatTime(5)).toBe('0:05');
    expect(formatTime(65.9)).toBe('1:05');
    expect(formatTime(3725)).toBe('1:02:05');
    expect(formatTime(-1)).toBe('0:00');
  });
});
