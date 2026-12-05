import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

export const SERVER_BIN =
  process.env.PSHONHUB_SERVER ?? resolve(__dirname, '../../../PshonHub/build/src/pshonhub-server');

export function serverAvailable(): boolean {
  return existsSync(SERVER_BIN);
}

export async function freePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      probe.close(() => resolvePort(port));
    });
  });
}

export interface RunningServer {
  url: string;
  port: number;
  dataDir: string;
  stop(): Promise<void>;
  restart(): Promise<void>;
  dispose(): Promise<void>;
}

async function waitHealthy(port: number, child: ChildProcess): Promise<void> {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`server exited with ${child.exitCode}`);
    }
    try {
      const response = await fetch(`http://127.0.0.1:${port}/health`);
      if (response.ok) {
        return;
      }
    } catch {
      await new Promise((r) => setTimeout(r, 50));
    }
  }
  throw new Error('server did not start');
}

export async function startServer(options: { rooms?: string[]; port?: number; dataDir?: string } = {}): Promise<RunningServer> {
  const port = options.port ?? (await freePort());
  const dataDir = options.dataDir ?? mkdtempSync(join(tmpdir(), 'ph-companion-'));
  const args = ['--listen', '127.0.0.1', '--port', String(port), '--data-dir', dataDir, '--log-level', 'warn'];
  for (const room of options.rooms ?? []) {
    args.push('--room', room);
  }
  let child = spawn(SERVER_BIN, args, { stdio: ['ignore', 'ignore', 'inherit'] });
  await waitHealthy(port, child);
  const stop = async () => {
    if (child.exitCode !== null) {
      return;
    }
    const exited = new Promise((r) => child.once('exit', r));
    child.kill('SIGTERM');
    await exited;
  };
  return {
    url: `ws://127.0.0.1:${port}/ws`,
    port,
    dataDir,
    stop,
    async restart() {
      await stop();
      child = spawn(SERVER_BIN, args, { stdio: ['ignore', 'ignore', 'inherit'] });
      await waitHealthy(port, child);
    },
    async dispose() {
      await stop();
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

type Json = Record<string, unknown>;

export class NativeClient {
  private readonly socket: WebSocket;
  readonly inbox: Json[] = [];
  private waiters: { match: (m: Json) => boolean; resolve: (m: Json) => void }[] = [];

  private constructor(socket: WebSocket) {
    this.socket = socket;
    socket.onmessage = (event) => {
      const message = JSON.parse(String(event.data)) as Json;
      this.inbox.push(message);
      this.waiters = this.waiters.filter((w) => {
        if (w.match(message)) {
          w.resolve(message);
          return false;
        }
        return true;
      });
    };
  }

  static async connect(url: string, name: string): Promise<NativeClient> {
    const socket = new WebSocket(url);
    await new Promise((resolveOpen, reject) => {
      socket.onopen = resolveOpen;
      socket.onerror = reject;
    });
    const client = new NativeClient(socket);
    client.send({ type: 'hello', protocol: 1, client: 'pshonhub/0.5.0', name });
    await client.next('welcome');
    return client;
  }

  send(message: Json): void {
    this.socket.send(JSON.stringify(message));
  }

  next(type: string, since = this.inbox.length): Promise<Json> {
    const found = this.inbox.slice(since).find((m) => m.type === type);
    if (found) {
      return Promise.resolve(found);
    }
    return new Promise((resolveMessage, reject) => {
      const timer = setTimeout(() => reject(new Error(`timeout waiting for ${type}`)), 5000);
      this.waiters.push({
        match: (m) => m.type === type,
        resolve: (m) => {
          clearTimeout(timer);
          resolveMessage(m);
        },
      });
    });
  }

  async createRoom(extra: Json = {}): Promise<string> {
    const since = this.inbox.length;
    this.send({ type: 'create_room', name: 'Test room', ...extra });
    const joined = await this.next('joined', since);
    return String((joined.snapshot as Json).room);
  }

  async join(room: string): Promise<Json> {
    const since = this.inbox.length;
    this.send({ type: 'join_room', room });
    return this.next('joined', since);
  }

  async pairingCode(): Promise<string> {
    const since = this.inbox.length;
    this.send({ type: 'companion_code' });
    const reply = await this.next('companion_code', since);
    return String(reply.code);
  }

  lastQueue(): Json[] {
    for (let i = this.inbox.length - 1; i >= 0; i--) {
      const m = this.inbox[i]!;
      if (m.type === 'queue') {
        return (m.queue as Json).items as Json[];
      }
      if (m.type === 'joined') {
        return ((m.snapshot as Json).queue as Json).items as Json[];
      }
    }
    return [];
  }

  members(): Json[] {
    for (let i = this.inbox.length - 1; i >= 0; i--) {
      const m = this.inbox[i]!;
      if (m.type === 'members') {
        return m.members as Json[];
      }
      if (m.type === 'joined') {
        return (m.snapshot as Json).members as Json[];
      }
    }
    return [];
  }

  close(): void {
    this.socket.close();
  }
}

export async function until(check: () => boolean | Promise<boolean>, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) {
      return;
    }
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('condition not met');
}
