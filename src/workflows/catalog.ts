/**
 * The Create catalogue: how the embedded workflows are grouped and named on
 * screen. Four engine cards (Krea 2, FIBO 2.0, LTX 2.5, Audio), each holding
 * its sections of entries. A UI layer only: manifests, ids, presets, remix
 * and field prefs all stay per manifest. A family gathers several manifests
 * behind one entry (Repaint a zone, Quick edit, Video, Upscale a video); the
 * launch form of each member shows a mode switch to its siblings.
 */

import { isWorkflowIconKey, type WorkflowIconKey } from '../components/WorkflowIcon';
import { getWorkflow } from './index';

export interface FamilyMember {
  manifestId: string;
  /** i18n key of the mode label shown in the switch. */
  mode: string;
  icon: WorkflowIconKey;
}

export interface CatalogEntry {
  key: string;
  /** i18n keys. */
  name: string;
  description: string;
  icon: WorkflowIconKey;
  /** Model family tag, shown as is (not translated). */
  engine: string;
  /** First member = default. A single-member entry is a plain workflow. */
  members: FamilyMember[];
}

export interface CatalogSection {
  key: string;
  title: string;
  entries: CatalogEntry[];
}

const single = (
  key: string,
  manifestId: string,
  icon: WorkflowIconKey,
  engine: string,
): CatalogEntry => ({
  key,
  name: `catalog.entries.${key}.name`,
  description: `catalog.entries.${key}.description`,
  icon,
  engine,
  members: [{ manifestId, mode: `catalog.entries.${key}.name`, icon }],
});

export interface EngineCard {
  key: 'krea2' | 'fibo2' | 'ltx' | 'audio';
  /** i18n keys. */
  name: string;
  description: string;
  icon: WorkflowIconKey;
  sections: CatalogSection[];
}

/**
 * The Create screen's four cards, in display order. Entry keys never change:
 * they key the family memory (catalogPrefs.lastMember).
 */
export const ENGINES: EngineCard[] = [
  {
    key: 'krea2',
    name: 'catalog.engines.krea2.name',
    description: 'catalog.engines.krea2.description',
    icon: 't2i',
    sections: [
      {
        key: 'image',
        title: 'catalog.sections.image',
        entries: [
          single('create', 'krea2-text2img', 't2i', 'KREA 2'),
          single('transform', 'krea2-img2img', 'i2i', 'KREA 2'),
          single('edit', 'krea2-edit', 'edit', 'KREA 2'),
          single('depth', 'krea2-depth', 'depth', 'KREA 2'),
        ],
      },
      {
        key: 'zones',
        title: 'catalog.sections.zones',
        entries: [
          {
            key: 'repaint',
            name: 'catalog.entries.repaint.name',
            description: 'catalog.entries.repaint.description',
            icon: 'repaint',
            engine: 'KREA 2',
            members: [
              { manifestId: 'krea2-anypaint-inpaint', mode: 'catalog.modes.context', icon: 'context' },
              { manifestId: 'krea2-draw-replace', mode: 'catalog.modes.crop', icon: 'drawReplace' },
              { manifestId: 'inpaint-draw', mode: 'catalog.modes.inpaint', icon: 'inpaint' },
            ],
          },
          single('detect', 'krea2-faceswap', 'detect', 'KREA 2'),
        ],
      },
      {
        key: 'frame',
        title: 'catalog.sections.frame',
        entries: [
          single('outpaint', 'krea2-outpaint', 'outpaint', 'KREA 2'),
          single('upscale', 'krea2-upscale', 'upscale', 'KREA 2'),
        ],
      },
    ],
  },
  {
    key: 'fibo2',
    name: 'catalog.engines.fibo2.name',
    description: 'catalog.engines.fibo2.description',
    icon: 'edit',
    sections: [
      {
        key: 'fibo2',
        title: 'catalog.sections.fibo2',
        entries: [
          {
            key: 'quickEdit',
            name: 'catalog.entries.quickEdit.name',
            description: 'catalog.entries.quickEdit.description',
            icon: 'edit',
            engine: 'FIBO 2',
            members: [
              { manifestId: 'fibo2-edit', mode: 'catalog.modes.wholeImage', icon: 'edit' },
              { manifestId: 'fibo2-zone', mode: 'catalog.modes.zone', icon: 'repaint' },
            ],
          },
        ],
      },
    ],
  },
  {
    key: 'ltx',
    name: 'catalog.engines.ltx.name',
    description: 'catalog.engines.ltx.description',
    icon: 'video',
    sections: [
      {
        key: 'video',
        title: 'catalog.sections.video',
        entries: [
          {
            key: 'video',
            name: 'catalog.entries.video.name',
            description: 'catalog.entries.video.description',
            icon: 'video',
            engine: 'LTX 2.5',
            members: [
              { manifestId: 'ltx25-t2v', mode: 'catalog.modes.fromText', icon: 't2v' },
              { manifestId: 'ltx25-i2v', mode: 'catalog.modes.fromImage', icon: 'i2v' },
              { manifestId: 'ltx25-a2v', mode: 'catalog.modes.fromVoice', icon: 'a2v' },
              { manifestId: 'ltx25-flf', mode: 'catalog.modes.firstLast', icon: 'flf' },
              { manifestId: 'ltx25-layout', mode: 'catalog.modes.layout', icon: 'layout' },
            ],
          },
          single('genjutsu', 'genjutsu', 'genjutsu', 'KREA 2 / LTX 2.5'),
          {
            key: 'videoUpscale',
            name: 'catalog.entries.videoUpscale.name',
            description: 'catalog.entries.videoUpscale.description',
            icon: 'videoUpscale',
            engine: 'LTX 2.5',
            members: [
              { manifestId: 'ltx25-upscale', mode: 'catalog.modes.oneCharacter', icon: 'videoUpscale' },
              { manifestId: 'ltx25-cast-upscale', mode: 'catalog.modes.cast', icon: 'castUpscale' },
              { manifestId: 'face-composite', mode: 'catalog.modes.facesOnly', icon: 'faceComposite' },
            ],
          },
        ],
      },
    ],
  },
  {
    key: 'audio',
    name: 'catalog.engines.audio.name',
    description: 'catalog.engines.audio.description',
    icon: 'audio',
    sections: [
      {
        key: 'voice',
        title: 'catalog.sections.voice',
        entries: [single('voice', 'voxcpm-voice', 'voice', 'VOXCPM 2')],
      },
      {
        key: 'sfx',
        title: 'catalog.sections.sfx',
        entries: [single('sfx', 'sound-effect', 'sfx', 'STABLE AUDIO 3')],
      },
      {
        key: 'audioProcessing',
        title: 'catalog.sections.audioProcessing',
        entries: [
          single('isolate', 'voice-isolate', 'isolate', 'ROFORMER'),
          single('ambience', 'audio-ambience', 'audio', 'ROFORMER / VOICE'),
          single('normalize', 'audio-normalize', 'normalize', 'FFMPEG'),
        ],
      },
    ],
  },
];

/** Every section, in card order: what the family helpers walk. */
export const CATALOG: CatalogSection[] = ENGINES.flatMap((e) => e.sections);

const ENTRIES = CATALOG.flatMap((s) => s.entries);

/** Manifest ids of a card, in display order. */
export function engineManifestIds(engine: EngineCard): string[] {
  return engine.sections.flatMap((s) =>
    s.entries.flatMap((e) => e.members.map((m) => m.manifestId)),
  );
}

/** The card a manifest belongs to (undefined: not catalogued). */
export function engineOf(manifestId: string): EngineCard | undefined {
  return ENGINES.find((e) => engineManifestIds(e).includes(manifestId));
}

/** Catalogue entries of a card, sections flattened. */
export function engineEntries(engine: EngineCard): CatalogEntry[] {
  return engine.sections.flatMap((s) => s.entries);
}

/** The catalogue entry a manifest belongs to (undefined: not catalogued). */
export function entryOf(manifestId: string): CatalogEntry | undefined {
  return ENTRIES.find((e) => e.members.some((m) => m.manifestId === manifestId));
}

/**
 * The manifest an entry opens on: the family's last-used mode
 * (catalogPrefs.lastMember), else its first member.
 */
export function entryTarget(
  entry: CatalogEntry,
  lastMember: Record<string, string>,
): string {
  const remembered = lastMember[entry.key];
  return entry.members.some((m) => m.manifestId === remembered)
    ? remembered
    : entry.members[0].manifestId;
}

/** Entry holding several manifests: the form shows a mode switch. */
export function isFamily(entry: CatalogEntry): boolean {
  return entry.members.length > 1;
}

/** Icon of a manifest; outside the catalogue, the node-graph icon. */
export function iconOf(manifestId: string): WorkflowIconKey {
  const entry = entryOf(manifestId);
  const member = entry?.members.find((m) => m.manifestId === manifestId);
  if (member) return member.icon;
  // Outside the catalogue: the manifest's own icon, if it is one of ours.
  const icon = getWorkflow(manifestId)?.icon;
  return icon && isWorkflowIconKey(icon) ? icon : 'graph';
}

/**
 * Field kinds whose value carries over when switching between members of a
 * family: what the user brought (photo, painted zone, text, voice sample,
 * clip). Model-specific settings (sampler, LoRAs, seed…) stay with each member.
 */
export const CARRIED_KINDS = new Set(['image', 'mask', 'text', 'audio', 'video']);
