import type { RoomCredentials } from '../core/connection';
import { CompanionError } from '../core/errors';

export interface StoredRoom extends RoomCredentials {
  key: string;
  invalid?: string;
}

export function roomKey(server: string, room: string): string {
  return `${server}#${room}`;
}

export interface CredentialStore {
  list(): Promise<StoredRoom[]>;
  get(key: string): Promise<StoredRoom | undefined>;
  put(room: StoredRoom): Promise<void>;
  remove(key: string): Promise<void>;
  markInvalid(key: string, code: string): Promise<boolean>;
}

const DB_NAME = 'pshonhub-companion';
const STORE = 'rooms';

function promisify<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export class IndexedDbCredentialStore implements CredentialStore {
  private db: Promise<IDBDatabase> | null = null;

  private open(): Promise<IDBDatabase> {
    if (!this.db) {
      this.db = new Promise<IDBDatabase>((resolve, reject) => {
        let request: IDBOpenDBRequest;
        try {
          request = indexedDB.open(DB_NAME, 1);
        } catch {
          reject(new CompanionError('storage_unavailable'));
          return;
        }
        request.onupgradeneeded = () => {
          request.result.createObjectStore(STORE, { keyPath: 'key' });
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(new CompanionError('storage_unavailable'));
      }).catch((error: unknown) => {
        this.db = null;
        throw error;
      });
    }
    return this.db;
  }

  private async store(mode: IDBTransactionMode): Promise<IDBObjectStore> {
    const db = await this.open();
    return db.transaction(STORE, mode).objectStore(STORE);
  }

  async list(): Promise<StoredRoom[]> {
    const rooms = await promisify((await this.store('readonly')).getAll() as IDBRequest<StoredRoom[]>);
    return rooms.sort((a, b) => a.pairedAt - b.pairedAt);
  }

  async get(key: string): Promise<StoredRoom | undefined> {
    return promisify((await this.store('readonly')).get(key) as IDBRequest<StoredRoom | undefined>);
  }

  async put(room: StoredRoom): Promise<void> {
    await promisify((await this.store('readwrite')).put(room));
  }

  async remove(key: string): Promise<void> {
    await promisify((await this.store('readwrite')).delete(key));
  }

  async markInvalid(key: string, code: string): Promise<boolean> {
    const store = await this.store('readwrite');
    const room = await promisify(store.get(key) as IDBRequest<StoredRoom | undefined>);
    if (!room || room.invalid === code) {
      return false;
    }
    await promisify(store.put({ ...room, invalid: code }));
    return true;
  }
}

export class MemoryCredentialStore implements CredentialStore {
  private readonly rooms = new Map<string, StoredRoom>();

  async list(): Promise<StoredRoom[]> {
    return [...this.rooms.values()].sort((a, b) => a.pairedAt - b.pairedAt);
  }

  async get(key: string): Promise<StoredRoom | undefined> {
    const room = this.rooms.get(key);
    return room ? { ...room } : undefined;
  }

  async put(room: StoredRoom): Promise<void> {
    this.rooms.set(room.key, { ...room });
  }

  async remove(key: string): Promise<void> {
    this.rooms.delete(key);
  }

  async markInvalid(key: string, code: string): Promise<boolean> {
    const room = this.rooms.get(key);
    if (!room || room.invalid === code) {
      return false;
    }
    this.rooms.set(key, { ...room, invalid: code });
    return true;
  }
}
