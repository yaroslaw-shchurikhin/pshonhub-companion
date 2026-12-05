import type { ErrorCode } from '../core/errors';
import type { InsertMode } from '../core/protocol';
import type { PageHints } from '../providers/types';
import type { Settings } from '../settings/settings';
import type { RoomSummary } from './hub';
import type { OperationResult } from './operations';

export interface PageContext {
  paired: boolean;
  rooms: Pick<RoomSummary, 'key' | 'name' | 'perms' | 'invalid'>[];
  defaultRoom: string;
  defaultMode: InsertMode;
  enabledProviders: string[];
  theme: Settings['theme'];
}

export type PageRequest =
  | { type: 'page:context' }
  | { type: 'page:add'; url: string; mode?: InsertMode; room?: string; playlist?: boolean; hints?: PageHints }
  | { type: 'page:setRoom'; room: string }
  | { type: 'page:openOptions' };

export type ExtensionRequest =
  | PageRequest
  | { type: 'pair'; server: string; code: string }
  | { type: 'rooms' }
  | { type: 'removeRoom'; key: string }
  | { type: 'settings:get' }
  | { type: 'settings:set'; changes: Partial<Settings> }
  | {
      type: 'add';
      url: string;
      mode?: InsertMode;
      room?: string;
      playlist?: boolean;
      hints?: PageHints;
      allowDuplicates?: boolean;
      anyPage?: boolean;
    }
  | { type: 'command'; key: string; message: Record<string, unknown> }
  | { type: 'checkServer'; server: string };

export type TabRequest = { type: 'tab:hints' };

export interface Reply<T = undefined> {
  ok: boolean;
  code?: ErrorCode;
  value?: T;
}

export type { OperationResult };

export const PAGE_TYPES: ReadonlySet<string> = new Set(['page:context', 'page:add', 'page:setRoom', 'page:openOptions']);

export const POPUP_PORT = 'popup';

export type PopupInbound = { type: 'watch'; key: string } | { type: 'unwatch' };
