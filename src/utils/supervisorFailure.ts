import type { TFunction } from 'i18next';
import { SupervisorError } from '../api/supervisor';

/**
 * Alert body for a failed supervisor action: a translated explanation when
 * the supervisor names why it refused, its own message otherwise.
 */
export function supervisorFailureText(e: unknown, t: TFunction): string {
  if (e instanceof SupervisorError && e.reason === 'data-missing') {
    return t('supervisor.dataMissing', { paths: e.missing.join('\n') });
  }
  return e instanceof Error ? e.message : String(e);
}
