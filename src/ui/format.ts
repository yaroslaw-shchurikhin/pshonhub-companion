import { t } from '../browser/api';
import { errorMessageKey } from '../core/errors';
import type { OperationResult } from '../background/operations';

export function resultMessage(result: OperationResult): string {
  if (!result.ok) {
    return t(errorMessageKey(result.code ?? 'connection_lost'));
  }
  const room = result.roomName ?? '';
  let text: string;
  if (result.mode === 'play' && result.added <= 1) {
    text = t('resultPlaying', room);
  } else if (result.added === 1) {
    text = result.mode === 'next' ? t('resultNext', room) : t('resultAdded', room);
  } else {
    text = t('resultAddedMany', [String(result.added), room]);
  }
  if (result.existing > 0 && result.added > 0) {
    text += ` ${t('resultSkipped', String(result.existing))}`;
  }
  return text;
}

export function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) {
    return '0:00';
  }
  const s = Math.floor(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rest = String(s % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${rest}` : `${m}:${rest}`;
}
