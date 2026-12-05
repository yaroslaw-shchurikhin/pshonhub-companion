import { CompanionError, type ErrorCode } from './errors';
import {
  CLIENT_NAME,
  ERROR_CODES,
  PROTOCOL_VERSION,
  REQUIRED_FEATURES,
  isRecord,
  num,
  parseMembers,
  parsePlayback,
  parseQueue,
  parseSettings,
  parseSnapshot,
  str,
  type ServerMessage,
  type Snapshot,
} from './protocol';

export interface RoomCredentials {
  server: string;
  room: string;
  member: string;
  token: string;
  roomName: string;
  memberName: string;
  pairedAt: number;
}

export interface PairResult {
  room: string;
  roomName: string;
  member: string;
  name: string;
  token: string;
  expiresIn: number;
}

export interface SocketLike {
  readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((ev: unknown) => void) | null;
  onclose: ((ev: unknown) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
}

export type SocketFactory = (url: string) => SocketLike;

export interface ConnectionOptions {
  version: string;
  socketFactory?: SocketFactory;
  openTimeoutMs?: number;
  requestTimeoutMs?: number;
  now?: () => number;
}

export type ConnectionEvent =
  | { kind: 'state'; snapshot: Snapshot }
  | { kind: 'closed'; code: ErrorCode }
  | { kind: 'removed'; reason: 'kicked' | 'left' };

interface Pending {
  resolve: (message: ServerMessage) => void;
  reject: (error: CompanionError) => void;
  expect: readonly string[];
  timer: ReturnType<typeof setTimeout>;
}

const SOCKET_OPEN = 1;
const KNOWN_ERRORS = new Set<string>(ERROR_CODES);

function serverError(message: ServerMessage): CompanionError {
  const code = str(message.code);
  return new CompanionError(KNOWN_ERRORS.has(code) ? (code as ErrorCode) : 'bad_message', str(message.message));
}

function closeQuietly(socket: SocketLike, code?: number): void {
  try {
    socket.close(code);
  } catch {
    return;
  }
}

export function newRequestId(): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export class RoomConnection {
  readonly server: string;
  private readonly socket: SocketLike;
  private readonly options: Required<Omit<ConnectionOptions, 'socketFactory'>>;
  private readonly pending = new Map<number, Pending>();
  private readonly listeners = new Set<(event: ConnectionEvent) => void>();
  private seq = 0;
  private closedCode: ErrorCode | null = null;
  private serverOffsetMs = 0;
  private welcome: Pending | null = null;
  snapshot: Snapshot | null = null;
  memberId = '';
  features: string[] = [];

  private constructor(server: string, socket: SocketLike, options: ConnectionOptions) {
    this.server = server;
    this.socket = socket;
    this.options = {
      version: options.version,
      openTimeoutMs: options.openTimeoutMs ?? 8000,
      requestTimeoutMs: options.requestTimeoutMs ?? 10000,
      now: options.now ?? Date.now,
    };
  }

  static open(server: string, options: ConnectionOptions): Promise<RoomConnection> {
    const factory = options.socketFactory ?? ((url: string) => new WebSocket(url) as unknown as SocketLike);
    let socket: SocketLike;
    try {
      socket = factory(server);
    } catch {
      return Promise.reject(new CompanionError('invalid_address'));
    }
    const connection = new RoomConnection(server, socket, options);
    return connection.start();
  }

  private start(): Promise<RoomConnection> {
    return new Promise((resolve, reject) => {
      let opened = false;
      const timer = setTimeout(() => {
        this.fail(opened ? 'timeout' : 'server_unavailable');
      }, this.options.openTimeoutMs);
      this.welcome = {
        resolve: () => resolve(this),
        reject,
        expect: ['welcome'],
        timer,
      };
      this.socket.onopen = () => {
        opened = true;
        this.sendRaw({
          type: 'hello',
          protocol: PROTOCOL_VERSION,
          client: `${CLIENT_NAME}/${this.options.version}`,
          name: 'PshonHub Companion',
        });
      };
      this.socket.onmessage = (event) => this.onMessage(event.data);
      this.socket.onerror = () => {
        this.fail(opened ? 'connection_lost' : 'server_unavailable');
      };
      this.socket.onclose = () => {
        this.fail(opened ? 'connection_lost' : 'server_unavailable');
      };
    });
  }

  get closed(): boolean {
    return this.closedCode !== null;
  }

  serverNow(): number {
    return this.options.now() + this.serverOffsetMs;
  }

  subscribe(listener: (event: ConnectionEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async pair(code: string): Promise<PairResult> {
    const reply = await this.request({ type: 'companion_pair', code }, ['companion_token']);
    return {
      room: str(reply.room),
      roomName: str(reply.room_name),
      member: str(reply.member_id),
      name: str(reply.name),
      token: str(reply.token),
      expiresIn: num(reply.expires_in),
    };
  }

  async auth(credentials: RoomCredentials): Promise<Snapshot> {
    await this.request(
      { type: 'companion_auth', room: credentials.room, member_id: credentials.member, token: credentials.token },
      ['joined'],
    );
    if (!this.snapshot) {
      throw new CompanionError('bad_message', 'no snapshot');
    }
    return this.snapshot;
  }

  command(message: Record<string, unknown>, requestId = newRequestId()): Promise<ServerMessage> {
    return this.request({ ...message, request_id: requestId }, ['ack']);
  }

  close(): void {
    if (this.closedCode === null) {
      this.closedCode = 'connection_lost';
      this.rejectAll(new CompanionError('connection_lost'));
      closeQuietly(this.socket, 1000);
    }
  }

  private request(message: Record<string, unknown>, expect: readonly string[]): Promise<ServerMessage> {
    if (this.closedCode !== null || this.socket.readyState !== SOCKET_OPEN) {
      return Promise.reject(new CompanionError(this.closedCode ?? 'connection_lost'));
    }
    const seq = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(seq);
        reject(new CompanionError('timeout'));
      }, this.options.requestTimeoutMs);
      this.pending.set(seq, { resolve, reject, expect, timer });
      this.sendRaw({ ...message, seq });
    });
  }

  private sendRaw(message: Record<string, unknown>): void {
    try {
      this.socket.send(JSON.stringify(message));
    } catch {
      this.fail('connection_lost');
    }
  }

  private emit(event: ConnectionEvent): void {
    for (const listener of this.listeners) {
      listener(event);
    }
  }

  private onMessage(data: unknown): void {
    if (typeof data !== 'string') {
      return;
    }
    let message: unknown;
    try {
      message = JSON.parse(data);
    } catch {
      return;
    }
    if (!isRecord(message) || typeof message.type !== 'string') {
      return;
    }
    this.handle(message as ServerMessage);
  }

  private handle(message: ServerMessage): void {
    if (message.type === 'welcome') {
      this.onWelcome(message);
      return;
    }
    if (message.type === 'joined') {
      const snapshot = parseSnapshot(message.snapshot);
      if (snapshot) {
        this.snapshot = snapshot;
        this.memberId = str(message.member_id);
        this.syncClock(message.server_time);
        this.emit({ kind: 'state', snapshot });
      }
    } else if (this.snapshot && this.applyUpdate(message)) {
      this.emit({ kind: 'state', snapshot: this.snapshot });
    } else if (message.type === 'kicked' || (message.type === 'left' && this.snapshot)) {
      this.snapshot = null;
      this.emit({ kind: 'removed', reason: message.type === 'kicked' ? 'kicked' : 'left' });
    }
    const seq = typeof message.seq === 'number' ? message.seq : null;
    if (seq === null) {
      return;
    }
    const pending = this.pending.get(seq);
    if (!pending) {
      return;
    }
    if (message.type === 'error') {
      this.settle(seq, pending);
      pending.reject(serverError(message));
    } else if (pending.expect.includes(message.type)) {
      this.settle(seq, pending);
      pending.resolve(message);
    }
  }

  private settle(seq: number, pending: Pending): void {
    clearTimeout(pending.timer);
    this.pending.delete(seq);
  }

  private onWelcome(message: ServerMessage): void {
    const welcome = this.welcome;
    if (!welcome) {
      return;
    }
    this.welcome = null;
    clearTimeout(welcome.timer);
    this.features = Array.isArray(message.features) ? message.features.filter((f) => typeof f === 'string') : [];
    if (typeof message.server_time_us === 'number') {
      this.serverOffsetMs = message.server_time_us / 1000 - this.options.now();
    }
    const missing = REQUIRED_FEATURES.filter((f) => !this.features.includes(f));
    if (num(message.protocol) !== PROTOCOL_VERSION || missing.length > 0) {
      welcome.reject(new CompanionError('incompatible_server', missing.join(',')));
      this.closedCode = 'incompatible_server';
      closeQuietly(this.socket, 1000);
      return;
    }
    welcome.resolve(message);
  }

  private syncClock(serverTime: unknown): void {
    if (typeof serverTime === 'number') {
      this.serverOffsetMs = serverTime - this.options.now();
    }
  }

  private applyUpdate(message: ServerMessage): boolean {
    const snapshot = this.snapshot;
    if (!snapshot) {
      return false;
    }
    switch (message.type) {
      case 'playback': {
        const playback = parsePlayback(message.playback);
        if (playback && playback.rev >= snapshot.playback.rev) {
          snapshot.playback = playback;
          this.syncClock(message.server_time);
          return true;
        }
        return false;
      }
      case 'queue': {
        const queue = parseQueue(message.queue);
        if (queue && queue.rev >= snapshot.queue.rev) {
          snapshot.queue = queue;
          return true;
        }
        return false;
      }
      case 'members':
        snapshot.members = parseMembers(message.members);
        return true;
      case 'settings': {
        const settings = parseSettings(message.settings);
        if (settings) {
          snapshot.settings = settings;
          return true;
        }
        return false;
      }
      default:
        return false;
    }
  }

  private fail(code: ErrorCode): void {
    if (this.closedCode !== null) {
      return;
    }
    this.closedCode = code;
    const error = new CompanionError(code);
    if (this.welcome) {
      clearTimeout(this.welcome.timer);
      this.welcome.reject(error);
      this.welcome = null;
    }
    this.rejectAll(error);
    closeQuietly(this.socket);
    this.emit({ kind: 'closed', code });
  }

  private rejectAll(error: CompanionError): void {
    for (const [seq, pending] of this.pending) {
      clearTimeout(pending.timer);
      this.pending.delete(seq);
      pending.reject(error);
    }
  }
}
