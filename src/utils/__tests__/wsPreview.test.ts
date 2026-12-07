import { parsePreviewFrame } from '../wsPreview';
import { IMAGE_BYTES, previewFrame, previewFrameWithMeta } from '../../../test/fixtures/ws';

const b64 = Buffer.from(IMAGE_BYTES).toString('base64');

it('reads a plain preview (event 1), JPEG or PNG', () => {
  expect(parsePreviewFrame(previewFrame(1))).toEqual({ dataUri: `data:image/jpeg;base64,${b64}` });
  expect(parsePreviewFrame(previewFrame(2))?.dataUri).toBe(`data:image/png;base64,${b64}`);
});

it('encodes every base64 padding case like Node does', () => {
  for (const image of [[1], [1, 2], [1, 2, 3], [250, 251, 252, 253]]) {
    expect(parsePreviewFrame(previewFrame(1, image))?.dataUri).toBe(`data:image/jpeg;base64,${Buffer.from(image).toString('base64')}`);
  }
});

it('reads a preview with metadata (event 4)', () => {
  const frame = previewFrameWithMeta({ node_id: '7', display_node_id: '7', prompt_id: 'p', image_type: 'image/png' });
  expect(parsePreviewFrame(new Uint8Array(frame))).toEqual({
    dataUri: `data:image/png;base64,${b64}`,
    nodeId: '7',
    displayNodeId: '7',
    promptId: 'p',
  });
});

it('tolerates broken metadata and refuses truncated frames', () => {
  const broken = new Uint8Array([0, 0, 0, 4, 0, 0, 0, 2, 0x7b, 0x7b, ...IMAGE_BYTES]);
  expect(parsePreviewFrame(broken.buffer)).toEqual({ dataUri: `data:image/jpeg;base64,${b64}`, nodeId: undefined, displayNodeId: undefined, promptId: undefined });
  expect(parsePreviewFrame(new Uint8Array([0, 0, 0, 1]).buffer)).toBeNull();
  expect(parsePreviewFrame(previewFrame(1, []))).toBeNull();
  expect(parsePreviewFrame(new Uint8Array([0, 0, 0, 4, 0, 0, 1, 0, 1]).buffer)).toBeNull();
  expect(parsePreviewFrame(previewFrameWithMeta({}, []))).toBeNull();
  expect(parsePreviewFrame(new Uint8Array([0, 0, 0, 3, 0, 0, 0, 0, 1]).buffer)).toBeNull();
});

it('reads a view on a larger buffer', () => {
  const frame = new Uint8Array(previewFrame(1));
  const padded = new Uint8Array(frame.length + 4);
  padded.set(frame, 2);
  expect(parsePreviewFrame(new DataView(padded.buffer, 2, frame.length) as unknown as Uint8Array)?.dataUri).toBe(`data:image/jpeg;base64,${b64}`);
});
