import { useSyncExternalStore } from 'react';
import { emptyProject } from '../model/factory';
import type { Project } from '../model/types';
import type { SectionCut } from '../drawing/projection';

export type Tool = 'select' | 'wall' | 'door' | 'window' | 'room' | 'measure' | 'pan';
export type View = 'plan' | 'board' | '3d' | 'site';
export type Selection =
  | { kind: 'wall'; id: string }
  | { kind: 'opening'; id: string }
  | { kind: 'room'; id: string; point?: [number, number] }
  | null;

export interface State {
  project: Project;
  levelId: string;
  tool: Tool;
  view: View;
  selection: Selection;
  wallThickness: number;
  snap: number;
  showFinishes: boolean;
  sectionCuts: SectionCut[] | null;
  status: string;
  ai: { available: boolean; model?: string };
  /** Sun study: clock date and minutes at the site. */
  sun: { on: boolean; day: string; minutes: number };
}

const STORAGE_KEY = 'atrium:project';
const MAX_HISTORY = 200;

/** Today on this computer's clock, as YYYY-MM-DD. */
export function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function load(): Project {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const p = JSON.parse(raw) as Project;
      if (p.format === 'atrium' && Array.isArray(p.levels) && p.levels.length) return p;
    }
  } catch { /* first run or corrupt storage: start fresh */ }
  return emptyProject();
}

class Store {
  state: State;
  private listeners = new Set<() => void>();
  private past: Project[] = [];
  private future: Project[] = [];
  private saveTimer: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    const project = load();
    this.state = {
      project, levelId: project.levels[0].id, tool: 'select', view: 'plan', selection: null,
      wallThickness: 0.12, snap: 0.05, showFinishes: true, sectionCuts: null, status: '', ai: { available: false },
      sun: { on: false, day: today(), minutes: 12 * 60 },
    };
  }

  subscribe = (fn: () => void) => { this.listeners.add(fn); return () => this.listeners.delete(fn); };
  get = () => this.state;

  set(patch: Partial<State>) {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((l) => l());
  }

  /** Applies an edit to a copy of the project and records it for undo. */
  edit(mutate: (p: Project) => void, opts: { coalesce?: boolean } = {}) {
    const before = this.state.project;
    const next = structuredClone(before);
    mutate(next);
    next.updatedAt = new Date().toISOString();
    if (!opts.coalesce) {
      this.past.push(before);
      if (this.past.length > MAX_HISTORY) this.past.shift();
      this.future = [];
    }
    this.replace(next);
  }

  /** Marks the start of a continuous gesture (drag) so it undoes as one step. */
  checkpoint() {
    this.past.push(this.state.project);
    if (this.past.length > MAX_HISTORY) this.past.shift();
    this.future = [];
  }

  replace(project: Project, resetHistory = false) {
    if (resetHistory) { this.past = []; this.future = []; }
    const levelId = project.levels.some((l) => l.id === this.state.levelId) ? this.state.levelId : project.levels[0].id;
    this.set({ project, levelId });
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      try { localStorage.setItem(STORAGE_KEY, JSON.stringify(this.state.project)); } catch { /* quota: underlays can be large */ }
    }, 400);
  }

  undo() {
    const prev = this.past.pop();
    if (!prev) return;
    this.future.push(this.state.project);
    this.replace(prev);
    this.set({ selection: null });
  }

  redo() {
    const next = this.future.pop();
    if (!next) return;
    this.past.push(this.state.project);
    this.replace(next);
    this.set({ selection: null });
  }

  get canUndo() { return this.past.length > 0; }
  get canRedo() { return this.future.length > 0; }
}

export const store = new Store();

export function useStore<T>(selector: (s: State) => T): T {
  return useSyncExternalStore(store.subscribe, () => selector(store.get()));
}
