/**
 * "Open this folder in the gallery" request from another tab (the running
 * job's destination). A store rather than a route param: the Library tab may
 * not be mounted yet, and a second tap on the same folder must still land
 * after the user browsed away inside the gallery. GalleryBrowser consumes it.
 */

import { create } from 'zustand';

interface GalleryNavState {
  /** Root-prefixed folder to open ("output/komfy"), null when none pending. */
  pendingDir: string | null;
  request: (dir: string) => void;
  /** Takes the pending folder and clears it. */
  consume: () => string | null;
}

export const useGalleryNav = create<GalleryNavState>((set, get) => ({
  pendingDir: null,
  request: (dir) => set({ pendingDir: dir }),
  consume: () => {
    const dir = get().pendingDir;
    if (dir != null) set({ pendingDir: null });
    return dir;
  },
}));
