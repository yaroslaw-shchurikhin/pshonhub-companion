import { normalizeServerAddress, parsePairingInput } from '../core/address';
import { RoomConnection, newRequestId, type ConnectionEvent, type SocketFactory } from '../core/connection';
import { CompanionError, isAccessLost, isRetryable, toCompanionError, type ErrorCode } from '../core/errors';
import type { Permissions, ServerMessage, Snapshot } from '../core/protocol';
import { roomKey, type CredentialStore, type StoredRoom } from '../auth/credentials';
import { loadSettings, saveSettings, type Settings, type SettingsStorage } from '../settings/settings';

export interface RoomSummary {
  key: string;
  room: string;
  server: string;
  name: string;
  memberName: string;
  invalid?: string;
  perms?: Permissions;
}

export type LiveStatus = 'connecting' | 'online' | 'offline';

export interface LiveView {
  key: string;
  status: LiveStatus;
  error?: ErrorCode;
  snapshot?: Snapshot;
  memberId?: string;
  serverOffsetMs?: number;
  perms?: Permissions;
}

export interface HubDeps {
  credentials: CredentialStore;
  settings: SettingsStorage;
  version: string;
  socketFactory?: SocketFactory;
  idleMs?: number;
  reconnectDelaysMs?: readonly number[];
  openTimeoutMs?: number;
  requestTimeoutMs?: number;
  now?: () => number;
  onRoomsChanged?: () => void;
}

interface Live {
  key: string;
  promise: Promise<RoomConnection> | null;
  connection: RoomConnection | null;
  holds: number;
  watchers: Set<(view: LiveView) => void>;
  idleTimer: ReturnType<typeof setTimeout> | null;
  retryTimer: ReturnType<typeof setTimeout> | null;
  attempt: number;
  view: LiveView;
}

const DEFAULT_RECONNECT_MS = [1000, 2000, 5000, 10000, 30000];

export function summarize(room: StoredRoom, perms?: Permissions): RoomSummary {
  return {
    key: room.key,
    room: room.room,
    server: room.server,
    name: room.roomName || room.room,
    memberName: room.memberName,
    invalid: room.invalid,
    perms,
  };
}

export function ownPermissions(snapshot: Snapshot, memberId: string): Permissions | undefined {
  const member = snapshot.members.find((m) => m.id === memberId);
  if (!member) {
    return undefined;
  }
  return member.role === 'owner' ? { control: true, queue: true } : member.perms;
}

export class Hub {
  private readonly deps: HubDeps;
  private readonly live = new Map<string, Live>();
  private readonly perms = new Map<string, Permissions>();

  constructor(deps: HubDeps) {
    this.deps = deps;
  }

  settings(): Promise<Settings> {
    return loadSettings(this.deps.settings);
  }

  async updateSettings(changes: Partial<Settings>): Promise<Settings> {
    const next = await saveSettings(this.deps.settings, changes);
    this.deps.onRoomsChanged?.();
    return next;
  }

  async rooms(): Promise<RoomSummary[]> {
    const rooms = await this.deps.credentials.list();
    return rooms.map((room) => summarize(room, this.perms.get(room.key)));
  }

  async resolveRoom(key?: string): Promise<StoredRoom> {
    const rooms = await this.deps.credentials.list();
    if (rooms.length === 0) {
      throw new CompanionError('not_paired');
    }
    const settings = await this.settings();
    const wanted = key || settings.defaultRoom;
    const room = rooms.find((r) => r.key === wanted) ?? (key ? undefined : rooms[0]);
    if (!room) {
      throw new CompanionError('no_room');
    }
    return room;
  }

  async pair(serverInput: string, codeInput: string): Promise<RoomSummary> {
    const pairing = parsePairingInput(codeInput);
    if (!pairing) {
      throw new CompanionError('unauthorized', 'bad code');
    }
    const settings = await this.settings();
    const server = pairing.server ?? normalizeServerAddress(serverInput) ?? settings.server;
    if (!server) {
      throw new CompanionError('invalid_address');
    }
    const connection = await this.open(server);
    try {
      const result = await connection.pair(pairing.code);
      const stored: StoredRoom = {
        key: roomKey(server, result.room),
        server,
        room: result.room,
        member: result.member,
        token: result.token,
        roomName: result.roomName,
        memberName: result.name,
        pairedAt: (this.deps.now ?? Date.now)(),
      };
      await this.deps.credentials.put(stored);
      const changes: Partial<Settings> = { server };
      if (!settings.defaultRoom || !(await this.deps.credentials.get(settings.defaultRoom))) {
        changes.defaultRoom = stored.key;
      }
      await saveSettings(this.deps.settings, changes);
      this.deps.onRoomsChanged?.();
      return summarize(stored);
    } finally {
      connection.close();
    }
  }

  async removeRoom(key: string): Promise<void> {
    const room = await this.deps.credentials.get(key);
    if (!room) {
      return;
    }
    if (!room.invalid) {
      try {
        const connection = await this.connect(key);
        await connection.command({ type: 'companion_revoke' });
      } catch {
        this.dropLive(key);
      }
    }
    this.dropLive(key);
    await this.deps.credentials.remove(key);
    this.perms.delete(key);
    const settings = await this.settings();
    if (settings.defaultRoom === key) {
      const rest = await this.deps.credentials.list();
      await saveSettings(this.deps.settings, { defaultRoom: rest[0]?.key ?? '' });
    }
    this.deps.onRoomsChanged?.();
  }

  watch(key: string, listener: (view: LiveView) => void): () => void {
    const live = this.entry(key);
    live.watchers.add(listener);
    live.holds++;
    listener(live.view);
    this.ensure(live);
    return () => {
      live.watchers.delete(listener);
      this.release(live);
    };
  }

  async withConnection<T>(key: string, run: (connection: RoomConnection) => Promise<T>): Promise<T> {
    const live = this.entry(key);
    live.holds++;
    try {
      return await run(await this.connect(key));
    } finally {
      this.release(live);
    }
  }

  async command(key: string, message: Record<string, unknown>, requestId = newRequestId()): Promise<ServerMessage> {
    const live = this.entry(key);
    live.holds++;
    try {
      try {
        return await (await this.connect(key)).command(message, requestId);
      } catch (error) {
        const e = toCompanionError(error);
        if (!isRetryable(e.code)) {
          throw e;
        }
        this.dropConnection(live);
        return await (await this.connect(key)).command(message, requestId);
      }
    } finally {
      this.release(live);
    }
  }

  async connect(key: string): Promise<RoomConnection> {
    const live = this.entry(key);
    if (live.connection && !live.connection.closed) {
      return live.connection;
    }
    if (!live.promise) {
      live.promise = this.establish(live);
    }
    return live.promise;
  }

  cachedPermissions(key: string): Permissions | undefined {
    return this.perms.get(key);
  }

  shutdown(): void {
    for (const key of [...this.live.keys()]) {
      this.dropLive(key);
    }
  }

  private open(server: string): Promise<RoomConnection> {
    return RoomConnection.open(server, {
      version: this.deps.version,
      socketFactory: this.deps.socketFactory,
      openTimeoutMs: this.deps.openTimeoutMs,
      requestTimeoutMs: this.deps.requestTimeoutMs,
      now: this.deps.now,
    });
  }

  private entry(key: string): Live {
    let live = this.live.get(key);
    if (!live) {
      live = {
        key,
        promise: null,
        connection: null,
        holds: 0,
        watchers: new Set(),
        idleTimer: null,
        retryTimer: null,
        attempt: 0,
        view: { key, status: 'connecting' },
      };
      this.live.set(key, live);
    }
    if (live.idleTimer) {
      clearTimeout(live.idleTimer);
      live.idleTimer = null;
    }
    return live;
  }

  private async establish(live: Live): Promise<RoomConnection> {
    this.publish(live, { key: live.key, status: 'connecting', snapshot: live.view.snapshot });
    try {
      const stored = await this.deps.credentials.get(live.key);
      if (!stored) {
        throw new CompanionError('not_paired');
      }
      if (stored.invalid) {
        throw new CompanionError(stored.invalid as ErrorCode);
      }
      const connection = await this.open(stored.server);
      try {
        await connection.auth(stored);
      } catch (error) {
        connection.close();
        throw error;
      }
      live.connection = connection;
      live.attempt = 0;
      connection.subscribe((event) => this.onEvent(live, connection, event));
      this.onSnapshot(live, connection);
      return connection;
    } catch (error) {
      const e = toCompanionError(error);
      if (isAccessLost(e.code)) {
        await this.invalidate(live.key, e.code);
      }
      this.publish(live, { key: live.key, status: 'offline', error: e.code, snapshot: live.view.snapshot });
      this.scheduleRetry(live, e.code);
      throw e;
    } finally {
      live.promise = null;
    }
  }

  private onSnapshot(live: Live, connection: RoomConnection): void {
    const snapshot = connection.snapshot;
    if (!snapshot) {
      return;
    }
    const perms = ownPermissions(snapshot, connection.memberId);
    if (perms) {
      const before = this.perms.get(live.key);
      this.perms.set(live.key, perms);
      if (!before || before.control !== perms.control || before.queue !== perms.queue) {
        this.deps.onRoomsChanged?.();
      }
    }
    this.publish(live, {
      key: live.key,
      status: 'online',
      snapshot,
      memberId: connection.memberId,
      serverOffsetMs: connection.serverNow() - (this.deps.now ?? Date.now)(),
      perms,
    });
  }

  private onEvent(live: Live, connection: RoomConnection, event: ConnectionEvent): void {
    if (live.connection !== connection) {
      return;
    }
    if (event.kind === 'state') {
      this.onSnapshot(live, connection);
      return;
    }
    live.connection = null;
    if (event.kind === 'removed') {
      void this.invalidate(live.key, 'unauthorized');
      this.publish(live, { key: live.key, status: 'offline', error: 'unauthorized' });
      return;
    }
    this.publish(live, { key: live.key, status: 'offline', error: event.code, snapshot: live.view.snapshot });
    this.scheduleRetry(live, event.code);
  }

  private scheduleRetry(live: Live, code: ErrorCode): void {
    if (live.watchers.size === 0 || live.retryTimer || !isRetryable(code)) {
      return;
    }
    const delays = this.deps.reconnectDelaysMs ?? DEFAULT_RECONNECT_MS;
    const delay = delays[Math.min(live.attempt, delays.length - 1)] ?? 30000;
    live.attempt++;
    live.retryTimer = setTimeout(() => {
      live.retryTimer = null;
      if (live.watchers.size > 0) {
        this.ensure(live);
      }
    }, delay);
  }

  private ensure(live: Live): void {
    if (live.connection && !live.connection.closed) {
      this.onSnapshot(live, live.connection);
      return;
    }
    this.connect(live.key).catch(() => undefined);
  }

  private release(live: Live): void {
    live.holds = Math.max(0, live.holds - 1);
    if (live.holds > 0 || live.idleTimer) {
      return;
    }
    live.idleTimer = setTimeout(() => {
      live.idleTimer = null;
      if (live.holds === 0) {
        this.dropLive(live.key);
      }
    }, this.deps.idleMs ?? 15000);
  }

  private dropConnection(live: Live): void {
    const connection = live.connection;
    live.connection = null;
    connection?.close();
  }

  private dropLive(key: string): void {
    const live = this.live.get(key);
    if (!live) {
      return;
    }
    if (live.idleTimer) {
      clearTimeout(live.idleTimer);
    }
    if (live.retryTimer) {
      clearTimeout(live.retryTimer);
    }
    this.dropConnection(live);
    if (live.watchers.size === 0) {
      this.live.delete(key);
    }
  }

  private publish(live: Live, view: LiveView): void {
    live.view = view;
    for (const watcher of live.watchers) {
      watcher(view);
    }
  }

  private async invalidate(key: string, code: ErrorCode): Promise<void> {
    if (await this.deps.credentials.markInvalid(key, code)) {
      this.perms.delete(key);
      this.deps.onRoomsChanged?.();
    }
  }
}
