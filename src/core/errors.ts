import type { ServerErrorCode } from './protocol';

export type ClientErrorCode =
  | 'server_unavailable'
  | 'connection_lost'
  | 'incompatible_server'
  | 'timeout'
  | 'invalid_address'
  | 'unsupported_url'
  | 'no_room'
  | 'not_paired'
  | 'busy'
  | 'storage_unavailable'
  | 'metadata_failed'
  | 'empty_playlist';

export type ErrorCode = ServerErrorCode | ClientErrorCode;

export class CompanionError extends Error {
  readonly code: ErrorCode;

  constructor(code: ErrorCode, message?: string) {
    super(message ?? code);
    this.code = code;
    this.name = 'CompanionError';
  }
}

export function toCompanionError(error: unknown): CompanionError {
  if (error instanceof CompanionError) {
    return error;
  }
  if (error instanceof Error) {
    return new CompanionError('connection_lost', error.message);
  }
  return new CompanionError('connection_lost', String(error));
}

export function isAccessLost(code: ErrorCode): boolean {
  return code === 'unauthorized' || code === 'token_expired' || code === 'room_not_found';
}

export function isRetryable(code: ErrorCode): boolean {
  return code === 'server_unavailable' || code === 'connection_lost' || code === 'timeout';
}

const MESSAGE_KEYS: Record<ErrorCode, string> = {
  bad_message: 'errorBadMessage',
  unsupported_protocol: 'errorIncompatibleServer',
  not_in_room: 'errorRoomUnavailable',
  room_not_found: 'errorRoomNotFound',
  wrong_password: 'errorPermissionDenied',
  room_full: 'errorRoomFull',
  permission_denied: 'errorPermissionDenied',
  stale: 'errorStale',
  rate_limited: 'errorRateLimited',
  limit: 'errorQueueFull',
  resume_failed: 'errorRoomUnavailable',
  server_full: 'errorServerFull',
  not_found: 'errorNotFound',
  unauthorized: 'errorUnauthorized',
  token_expired: 'errorTokenExpired',
  duplicate: 'errorDuplicate',
  server_unavailable: 'errorServerUnavailable',
  connection_lost: 'errorConnectionLost',
  incompatible_server: 'errorIncompatibleServer',
  timeout: 'errorTimeout',
  invalid_address: 'errorInvalidAddress',
  unsupported_url: 'errorUnsupportedUrl',
  no_room: 'errorNoRoom',
  not_paired: 'errorNotPaired',
  busy: 'errorBusy',
  storage_unavailable: 'errorStorage',
  metadata_failed: 'errorMetadata',
  empty_playlist: 'errorEmptyPlaylist',
};

export function errorMessageKey(code: ErrorCode): string {
  return MESSAGE_KEYS[code] ?? 'errorConnectionLost';
}
