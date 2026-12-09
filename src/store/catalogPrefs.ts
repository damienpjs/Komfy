/**
 * Create catalogue memory, persisted (AsyncStorage): per family, the mode
 * last used, so a family entry reopens where the user left it; and the
 * engine of the last job sent, so a job on another engine first asks
 * ComfyUI to unload the previous one (POST /free).
 */

import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import type { EngineCard } from '../workflows/catalog';
import { ssrSafeAsyncStorage } from './ssrSafeStorage';

interface CatalogPrefsState {
  /** Family entry key → manifest id of the last mode used. */
  lastMember: Record<string, string>;
  /** Engine card of the last job queued from this phone. */
  lastEngine?: EngineCard['key'];
  setLastMember: (entryKey: string, manifestId: string) => void;
  setLastEngine: (engine: EngineCard['key']) => void;
}

export const useCatalogPrefs = create<CatalogPrefsState>()(
  persist(
    (set) => ({
      lastMember: {},
      setLastMember: (entryKey, manifestId) =>
        set((s) => ({ lastMember: { ...s.lastMember, [entryKey]: manifestId } })),
      setLastEngine: (engine) => set({ lastEngine: engine }),
    }),
    {
      name: 'komfy-catalog-prefs',
      storage: createJSONStorage(ssrSafeAsyncStorage),
    },
  ),
);
