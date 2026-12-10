import { getWorkflow } from '../../workflows';
import { patchGraph } from '../../workflows/patch';
import { jobOutputDir } from '../jobOutputDir';
import { filledValues } from '../../../test/values';
import type { PromptGraph } from '../../api/types';

const launched = (id: string, outputDir?: string) => {
  const m = getWorkflow(id)!;
  return { graph: patchGraph(m, filledValues(m), { outputDir }), saveNodeId: m.saveNodeId };
};

const sink = (prefix: unknown, extra: Record<string, unknown> = {}) => ({
  class_type: 'SaveImage',
  inputs: { filename_prefix: prefix, ...extra },
});

describe('jobOutputDir', () => {
  it('reads the default destination of a Komfy job', () => {
    const { graph, saveNodeId } = launched('krea2-text2img');
    expect(jobOutputDir(graph, saveNodeId)).toBe('output/komfy');
  });

  it('follows the folder chosen at launch', () => {
    const { graph, saveNodeId } = launched('krea2-text2img', 'shoots/beach');
    expect(jobOutputDir(graph, saveNodeId)).toBe('output/shoots/beach');
  });

  it('opens output/ itself for a job saved at the root', () => {
    const { graph, saveNodeId } = launched('krea2-text2img', '');
    expect(jobOutputDir(graph, saveNodeId)).toBe('output');
  });

  it('prefers the main save node over a secondary sink', () => {
    const graph: PromptGraph = { '3': sink('previews/first-pass'), '9': sink('clips/final') };
    expect(jobOutputDir(graph, '9')).toBe('output/clips');
    expect(jobOutputDir(graph)).toBe('output/previews');
  });

  it('finds the sink of a graph queued outside Komfy', () => {
    const graph: PromptGraph = {
      '1': { class_type: 'KSampler', inputs: {} },
      '9': sink('desk/portraits/img'),
    };
    expect(jobOutputDir(graph)).toBe('output/desk/portraits');
  });

  it('stops at the first templated segment', () => {
    expect(jobOutputDir({ '9': sink('renders/%date:yyyy-MM-dd%/img') })).toBe('output/renders');
  });

  it('skips a video sink that writes to temp/', () => {
    const graph: PromptGraph = {
      '3': { class_type: 'VHS_VideoCombine', inputs: { filename_prefix: 'tmp/x', save_output: false } },
      '9': sink('final/x'),
    };
    expect(jobOutputDir(graph)).toBe('output/final');
  });

  it('gives nothing when the job saves nothing it can name', () => {
    expect(jobOutputDir({ '1': { class_type: 'PreviewImage', inputs: {} } })).toBeNull();
    expect(jobOutputDir({ '9': sink(['12', 0]) })).toBeNull();
  });
});
