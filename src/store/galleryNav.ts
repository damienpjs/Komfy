/**
 * "Open this folder in the gallery" request from another tab (the running
 * job's destination). A store rather than a route param: the Library tab may
 * not be mounted yet, and a second tap on the same folder must still land
 * after the user browsed away inside the gallery.
 *
 * The request is never consumed: each GalleryBrowser instance applies it when
 * it changes, and one that mounts while it is fresh starts on it. A request
 * cleared by the first instance to read it left the Library at the root on
 * the iPhone, though it landed in tests: whatever instance shows the tab must
 * be able to read it.
 */

import { create } from 'zustand';

/** How long a request still opens its folder in a Library that mounts. */
export const GALLERY_REQUEST_TTL_MS = 5000;

export interface GalleryRequest {
  /** Root-prefixed folder to open ("output/komfy"). */
  dir: string;
  /** Request time (ms): tells a new request from the last one. */
  at: number;
}

interface GalleryNavState {
  request: GalleryRequest | null;
  open: (dir: string) => void;
}

export const useGalleryNav = create<GalleryNavState>((set) => ({
  request: null,
  open: (dir) => set({ request: { dir, at: Date.now() } }),
}));

/** The folder a Library mounting now should start on, if any. */
export function freshRequestDir(
  request: GalleryRequest | null,
  now = Date.now(),
): string | null {
  return request != null && now - request.at < GALLERY_REQUEST_TTL_MS
    ? request.dir
    : null;
}
