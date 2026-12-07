import { act, renderHook } from '@testing-library/react-native';
import i18n from '../../i18n';
import { etaLabel, formatClock, formatEta, phaseLabel, useJobProgress } from '../useJobProgress';
import { useExecution } from '../../store/execution';
import { KREA_PROMPT, kreaJob, ltxJob } from '../../../test/fixtures/ws';
import type { ComfyWsMessage } from '../../api/types';

const t = i18n.t.bind(i18n);
const initial = useExecution.getState();
const apply = (...msgs: ComfyWsMessage[]) => act(() => msgs.forEach((m) => useExecution.getState().applyWsMessage(m)));

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(new Date('2026-12-06T10:00:00Z'));
  useExecution.setState(initial, true);
});
afterEach(() => jest.useRealTimers());

const tick = (ms: number) => act(() => jest.advanceTimersByTime(ms));

it('knows nothing fine about a job Komfy did not queue', () => {
  const { result } = renderHook(() => useJobProgress('someone-else'));
  expect(result.current).toMatchObject({ isOurs: false, fine: false, percent: null, value: 0, max: 0, node: null, etaSec: null, phase: null });
  tick(3000);
  expect(result.current.elapsedMs).toBe(3000);
});

it('gives percent, steps and an ETA from the measured rate', () => {
  const { result } = renderHook(() => useJobProgress(null));
  apply(kreaJob[1], kreaJob[3], kreaJob[4]); // start, executing 7, 1/8
  expect(result.current).toMatchObject({ isOurs: true, fine: true, percent: 13, value: 1, max: 8, node: '7', etaSec: null });
  tick(3000);
  apply(kreaJob[5]); // 4/8 after 3 s: 1 step/s
  expect(result.current.percent).toBe(50);
  expect(result.current.etaSec).toBeCloseTo(4);
  expect(result.current.elapsedMs).toBe(3000);
  expect(etaLabel(t, result.current)).toBe(t('job.etaRemaining', { eta: '4 s' }));
});

it('restarts the estimate on a new LTX stage and labels it as denoising time', () => {
  const { result } = renderHook(() => useJobProgress(null));
  apply(...ltxJob.slice(0, 7)); // stage 1, 4/8
  tick(2000);
  apply(ltxJob[7]); // 8/8
  expect(result.current.etaSec).toBe(0);
  apply(ltxJob[8]); // stage 2: bar dropped
  expect(result.current).toMatchObject({ fine: false, percent: null, etaSec: null, phase: { stage: 2 } });
  apply(ltxJob[9]);
  expect(result.current.etaSec).toBeNull();
  expect(etaLabel(t, { ...result.current, etaSec: 90 })).toBe(t('job.etaDenoising', { eta: '1:30' }));
  const firstStage = { ...result.current, etaSec: 90, phase: { node: '1', name: 'denoising' as const, stage: 1, stages: 2 } };
  expect(etaLabel(t, firstStage)).toBe(t('job.etaStage', { eta: '1:30' }));
  expect(etaLabel(t, result.current)).toBeNull();
});

it('follows a given prompt id', () => {
  const { result } = renderHook(() => useJobProgress(KREA_PROMPT));
  apply(kreaJob[1], kreaJob[4]);
  expect(result.current.isOurs).toBe(true);
});

describe('labels', () => {
  it('names each phase, and the stages of a multi-stage plan', () => {
    const names = ['prepare', 'loading', 'encoding', 'denoising', 'decoding', 'saving'] as const;
    const labels = names.map((name) => phaseLabel(t, { node: '1', name }));
    expect(new Set(labels).size).toBe(names.length);
    expect(phaseLabel(t, { node: '1', name: 'denoising', stage: 1, stages: 2 })).toBe('Stage 1/2');
    expect(phaseLabel(t, { node: '1', name: 'denoising', stage: 1, stages: 1 })).toBe(t('job.phaseDenoising'));
    expect(phaseLabel(t, { node: '1', name: 'future' as never })).toBe(t('job.phaseWorking'));
  });

  it('formats clocks and estimates', () => {
    expect(formatClock(125_000)).toBe('2:05');
    expect(formatClock(-5)).toBe('0:00');
    expect(formatEta(42.4)).toBe('42 s');
    expect(formatEta(130)).toBe('2:10');
  });
});
