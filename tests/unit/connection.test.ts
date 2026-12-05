import { afterEach, describe, expect, it, vi } from 'vitest';
import { RoomConnection, type SocketLike } from '../../src/core/connection';
import { CompanionError } from '../../src/core/errors';

class MockSocket implements SocketLike {
  readyState = 0;
  sent: Record<string, unknown>[] = [];
  closed = false;
  onopen: ((ev: unknown) => void) | null = null;
  onclose: ((ev: unknown) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onSend: ((message: Record<string, unknown>) => void) | null = null;

  send(data: string): void {
    const message = JSON.parse(data) as Record<string, unknown>;
    this.sent.push(message);
    this.onSend?.(message);
  }

  close(): void {
    this.closed = true;
    this.readyState = 3;
  }

  open(): void {
    this.readyState = 1;
    this.onopen?.({});
  }

  receive(message: Record<string, unknown>): void {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
}

const snapshot = {
  room: 'r1',
  settings: { name: 'Room', visibility: 'private', default_perms: { control: true, queue: true } },
  members: [
    { id: 'm1', name: 'Owner', role: 'owner', connected: true, perms: { control: true, queue: true } },
    { id: 'm2', name: 'Companion', role: 'member', connected: false, companion: true, perms: { control: false, queue: true } },
  ],
  queue: { rev: 1, items: [] },
  playback: { rev: 1, timeline: { item: '', pos: 0, rate: 1, paused: true, ref: 0 } },
};

function connect(welcome: Record<string, unknown>, options: { openTimeoutMs?: number; requestTimeoutMs?: number } = {}) {
  const socket = new MockSocket();
  socket.onSend = (message) => {
    if (message.type === 'hello') {
      queueMicrotask(() => socket.receive(welcome));
    }
  };
  const promise = RoomConnection.open('ws://test/ws', { version: '1.0.0', socketFactory: () => socket, ...options });
  socket.open();
  return { socket, promise };
}

const WELCOME = { type: 'welcome', protocol: 1, features: ['companion', 'request_id'], server_time_us: 0 };

afterEach(() => {
  vi.useRealTimers();
});

describe('RoomConnection', () => {
  it('sends hello with the client version', async () => {
    const { socket, promise } = connect(WELCOME);
    await promise;
    expect(socket.sent[0]).toMatchObject({ type: 'hello', protocol: 1, client: 'pshonhub-companion/1.0.0' });
  });

  it('rejects a server without the companion feature', async () => {
    const { socket, promise } = connect({ ...WELCOME, features: ['request_id'] });
    await expect(promise).rejects.toMatchObject({ code: 'incompatible_server' });
    expect(socket.closed).toBe(true);
  });

  it('rejects a different protocol version', async () => {
    const { promise } = connect({ ...WELCOME, protocol: 2 });
    await expect(promise).rejects.toMatchObject({ code: 'incompatible_server' });
  });

  it('reports server_unavailable when the socket closes before open', async () => {
    const socket = new MockSocket();
    const promise = RoomConnection.open('ws://test/ws', { version: '1', socketFactory: () => socket });
    socket.onclose?.({});
    await expect(promise).rejects.toMatchObject({ code: 'server_unavailable' });
  });

  it('reports invalid_address when the socket cannot be created', async () => {
    const promise = RoomConnection.open('bad', {
      version: '1',
      socketFactory: () => {
        throw new SyntaxError('bad url');
      },
    });
    await expect(promise).rejects.toMatchObject({ code: 'invalid_address' });
  });

  it('times out when the server does not answer hello', async () => {
    vi.useFakeTimers();
    const socket = new MockSocket();
    const promise = RoomConnection.open('ws://test/ws', { version: '1', socketFactory: () => socket, openTimeoutMs: 100 });
    socket.open();
    const assertion = expect(promise).rejects.toMatchObject({ code: 'timeout' });
    await vi.advanceTimersByTimeAsync(150);
    await assertion;
  });

  it('pairs and maps the token reply', async () => {
    const { socket, promise } = connect(WELCOME);
    const connection = await promise;
    socket.onSend = (message) => {
      if (message.type === 'companion_pair') {
        socket.receive({
          type: 'companion_token',
          seq: message.seq,
          room: 'r1',
          room_name: 'Room',
          member_id: 'm2',
          name: 'Companion',
          token: 'tok',
          expires_in: 2592000,
        });
      }
    };
    await expect(connection.pair('ABCD-1234')).resolves.toEqual({
      room: 'r1',
      roomName: 'Room',
      member: 'm2',
      name: 'Companion',
      token: 'tok',
      expiresIn: 2592000,
    });
  });

  it('maps server errors to error codes', async () => {
    const { socket, promise } = connect(WELCOME);
    const connection = await promise;
    socket.onSend = (message) => {
      socket.receive({ type: 'error', seq: message.seq, code: 'token_expired', message: 'expired' });
    };
    const error = await connection
      .auth({ server: 'ws://test/ws', room: 'r1', member: 'm2', token: 't', roomName: '', memberName: '', pairedAt: 0 })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CompanionError);
    expect((error as CompanionError).code).toBe('token_expired');
  });

  it('maps unknown server error codes to bad_message', async () => {
    const { socket, promise } = connect(WELCOME);
    const connection = await promise;
    socket.onSend = (message) => socket.receive({ type: 'error', seq: message.seq, code: 'something_new' });
    await expect(connection.command({ type: 'skip' }, 'r1')).rejects.toMatchObject({ code: 'bad_message' });
  });

  it('authenticates, applies updates, and resolves commands on ack', async () => {
    const { socket, promise } = connect(WELCOME);
    const connection = await promise;
    socket.onSend = (message) => {
      if (message.type === 'companion_auth') {
        socket.receive({ type: 'joined', seq: message.seq, member_id: 'm2', snapshot, server_time: 1000 });
      }
      if (message.type === 'queue_add') {
        socket.receive({ type: 'queue', queue: { rev: 2, items: [{ id: 'i1', source: 'youtube', locator: 'x', title: 't', duration: 1 }] } });
        socket.receive({ type: 'ack', seq: message.seq, request_id: message.request_id, items: ['i1'] });
      }
    };
    const states: number[] = [];
    connection.subscribe((event) => {
      if (event.kind === 'state') {
        states.push(event.snapshot.queue.rev);
      }
    });
    const state = await connection.auth({ server: 'ws://test/ws', room: 'r1', member: 'm2', token: 't', roomName: '', memberName: '', pairedAt: 0 });
    expect(state.members).toHaveLength(2);
    expect(connection.memberId).toBe('m2');
    const ack = await connection.command({ type: 'queue_add', items: [], mode: 'end' }, 'req-1');
    expect(ack).toMatchObject({ type: 'ack', request_id: 'req-1', items: ['i1'] });
    expect(socket.sent.at(-1)).toMatchObject({ request_id: 'req-1' });
    expect(connection.snapshot?.queue.items.map((i) => i.id)).toEqual(['i1']);
    expect(states).toEqual([1, 2]);
  });

  it('ignores older queue revisions', async () => {
    const { socket, promise } = connect(WELCOME);
    const connection = await promise;
    socket.onSend = (message) => {
      if (message.type === 'companion_auth') {
        socket.receive({ type: 'joined', seq: message.seq, member_id: 'm2', snapshot: { ...snapshot, queue: { rev: 5, items: [] } } });
      }
    };
    await connection.auth({ server: 'ws://test/ws', room: 'r1', member: 'm2', token: 't', roomName: '', memberName: '', pairedAt: 0 });
    socket.receive({ type: 'queue', queue: { rev: 4, items: [{ id: 'old', source: 'web', locator: 'x', title: 't' }] } });
    expect(connection.snapshot?.queue.items).toEqual([]);
  });

  it('emits removed when the companion is kicked', async () => {
    const { socket, promise } = connect(WELCOME);
    const connection = await promise;
    socket.onSend = (message) => {
      if (message.type === 'companion_auth') {
        socket.receive({ type: 'joined', seq: message.seq, member_id: 'm2', snapshot });
      }
    };
    await connection.auth({ server: 'ws://test/ws', room: 'r1', member: 'm2', token: 't', roomName: '', memberName: '', pairedAt: 0 });
    const events: string[] = [];
    connection.subscribe((event) => events.push(event.kind === 'removed' ? event.reason : event.kind));
    socket.receive({ type: 'kicked' });
    expect(events).toContain('kicked');
    expect(connection.snapshot).toBeNull();
  });

  it('rejects pending requests when the connection is lost', async () => {
    const { socket, promise } = connect(WELCOME);
    const connection = await promise;
    socket.onSend = () => undefined;
    const pending = connection.command({ type: 'skip' });
    socket.onclose?.({});
    await expect(pending).rejects.toMatchObject({ code: 'connection_lost' });
    expect(connection.closed).toBe(true);
    await expect(connection.command({ type: 'skip' })).rejects.toMatchObject({ code: 'connection_lost' });
  });

  it('times out a request without a reply', async () => {
    const { socket, promise } = connect(WELCOME, { requestTimeoutMs: 50 });
    const connection = await promise;
    socket.onSend = () => undefined;
    vi.useFakeTimers();
    const pending = connection.command({ type: 'skip' });
    const assertion = expect(pending).rejects.toMatchObject({ code: 'timeout' });
    await vi.advanceTimersByTimeAsync(60);
    await assertion;
  });
});
