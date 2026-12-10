import { freshRequestDir, GALLERY_REQUEST_TTL_MS, useGalleryNav } from '../galleryNav';

describe('gallery folder request', () => {
  it('stays readable after a first reader, for a Library that mounts later', () => {
    useGalleryNav.getState().open('output/komfy');
    const { request } = useGalleryNav.getState();
    expect(freshRequestDir(request)).toBe('output/komfy');
    expect(freshRequestDir(useGalleryNav.getState().request)).toBe('output/komfy');
  });

  it('no longer opens a folder once it is stale', () => {
    const request = { dir: 'output/komfy', at: 1000 };
    expect(freshRequestDir(request, 1000 + GALLERY_REQUEST_TTL_MS - 1)).toBe('output/komfy');
    expect(freshRequestDir(request, 1000 + GALLERY_REQUEST_TTL_MS)).toBeNull();
    expect(freshRequestDir(null)).toBeNull();
  });

  it('gives a second tap on the same folder a new key', () => {
    const now = jest.spyOn(Date, 'now');
    now.mockReturnValue(1000);
    useGalleryNav.getState().open('output/komfy');
    const first = useGalleryNav.getState().request?.at;
    now.mockReturnValue(2000);
    useGalleryNav.getState().open('output/komfy');
    expect(useGalleryNav.getState().request?.at).not.toBe(first);
    now.mockRestore();
  });
});
