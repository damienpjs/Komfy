import type { TFunction } from 'i18next';
import { SupervisorError } from '../../api/supervisor';
import { supervisorFailureText } from '../supervisorFailure';

const t = ((key: string, opts?: { paths?: string }) => `${key}|${opts?.paths ?? ''}`) as unknown as TFunction;

describe('supervisorFailureText', () => {
  it('explains an unmounted data disk with its targets', () => {
    const e = new SupervisorError('raw', 503, undefined, 'data-missing', ['/Volumes/A/input', '/Volumes/A/output']);
    expect(supervisorFailureText(e, t)).toBe('supervisor.dataMissing|/Volumes/A/input\n/Volumes/A/output');
  });

  it('falls back to the error message', () => {
    expect(supervisorFailureText(new SupervisorError('ComfyUI did not stop in time', 409), t)).toBe('ComfyUI did not stop in time');
    expect(supervisorFailureText('down', t)).toBe('down');
  });
});
