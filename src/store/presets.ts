/**
 * Named presets of form settings, per workflow.
 *
 * Saved explicitly by the user (nothing is recorded on launch). 100% local
 * to the phone: persisted in AsyncStorage (app sandbox, like the other
 * stores), never synced to the cloud, never sent to the ComfyUI server.
 * A preset belongs to one workflow id and is only offered on that workflow.
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { ssrSafeAsyncStorage } from './ssrSafeStorage';
import type { FieldValues } from '../workflows/types';

export interface Preset {
  id: string;
  name: string;
  /** Date.now() of the last save (creation or overwrite). */
  savedAt: number;
  values: FieldValues;
}

function makeId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

/** Names compare trimmed and case-insensitive: "Portrait" = "portrait ". */
export function sameName(a: string, b: string): boolean {
  return a.trim().toLocaleLowerCase() === b.trim().toLocaleLowerCase();
}

interface PresetsState {
  /** workflowId → presets (unordered; the bar sorts them by name). */
  byWorkflow: Record<string, Preset[]>;
  /**
   * Saves under `name`: a preset of the same name in this workflow is
   * overwritten (the caller confirms first), otherwise a new one is added.
   */
  save: (workflowId: string, name: string, values: FieldValues) => void;
  /** Replaces the values of an existing preset, keeping its name. */
  overwrite: (workflowId: string, id: string, values: FieldValues) => void;
  rename: (workflowId: string, id: string, name: string) => void;
  remove: (workflowId: string, id: string) => void;
}

export const usePresets = create<PresetsState>()(
  persist(
    (set) => ({
      byWorkflow: {},

      save: (workflowId, name, values) =>
        set((s) => {
          const prev = s.byWorkflow[workflowId] ?? [];
          const trimmed = name.trim();
          const existing = prev.find((p) => sameName(p.name, trimmed));
          const next = existing
            ? prev.map((p) =>
                p.id === existing.id
                  ? { ...p, name: trimmed, values, savedAt: Date.now() }
                  : p,
              )
            : [
                ...prev,
                { id: makeId(), name: trimmed, values, savedAt: Date.now() },
              ];
          return { byWorkflow: { ...s.byWorkflow, [workflowId]: next } };
        }),

      overwrite: (workflowId, id, values) =>
        set((s) => ({
          byWorkflow: {
            ...s.byWorkflow,
            [workflowId]: (s.byWorkflow[workflowId] ?? []).map((p) =>
              p.id === id ? { ...p, values, savedAt: Date.now() } : p,
            ),
          },
        })),

      rename: (workflowId, id, name) =>
        set((s) => ({
          byWorkflow: {
            ...s.byWorkflow,
            [workflowId]: (s.byWorkflow[workflowId] ?? []).map((p) =>
              p.id === id ? { ...p, name: name.trim() } : p,
            ),
          },
        })),

      remove: (workflowId, id) =>
        set((s) => ({
          byWorkflow: {
            ...s.byWorkflow,
            [workflowId]: (s.byWorkflow[workflowId] ?? []).filter(
              (p) => p.id !== id,
            ),
          },
        })),
    }),
    {
      name: 'komfy-presets',
      version: 2,
      storage: createJSONStorage(ssrSafeAsyncStorage),
      // v2: presets of the runtime-imported workflows (`custom-*` ids) go
      // with the feature, removed on 2026-12-06.
      migrate: (persisted, version) => {
        const state = persisted as Pick<PresetsState, 'byWorkflow'>;
        if (version < 2 && state?.byWorkflow) {
          return {
            ...state,
            byWorkflow: Object.fromEntries(
              Object.entries(state.byWorkflow).filter(
                ([id]) => !id.startsWith('custom-'),
              ),
            ),
          };
        }
        return state;
      },
      // Leftovers of removed features, dropped rather than migrated: the
      // automatic launch history this store replaces (its entries are not
      // presets the user chose), and the manifests of the runtime-imported
      // workflows removed on 2026-12-06.
      onRehydrateStorage: () => () => {
        if (typeof window !== 'undefined') {
          AsyncStorage.removeItem('komfy-prompt-history').catch(() => {});
          AsyncStorage.removeItem('komfy-custom-workflows').catch(() => {});
        }
      },
    },
  ),
);
