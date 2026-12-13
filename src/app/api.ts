import { BriefSchema, parseBrief, type Brief } from '../generate/brief';
import { TraceSchema, type Trace } from '../generate/trace';

export async function health(): Promise<{ ai: boolean; model?: string; storage: boolean }> {
  try {
    const r = await fetch('/api/health');
    if (!r.ok) throw new Error();
    return await r.json();
  } catch {
    return { ai: false, storage: false };
  }
}

/** Uses the server's AI brief writer when configured; otherwise the offline parser. */
export async function briefFrom(text: string, useAi: boolean): Promise<{ brief: Brief; engine: 'ai' | 'offline'; note?: string }> {
  if (useAi) {
    try {
      const r = await fetch('/api/brief', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }) });
      const body = await r.json();
      if (r.ok) return { brief: BriefSchema.parse(body.brief), engine: 'ai' };
      return { brief: parseBrief(text), engine: 'offline', note: body.error ?? 'AI unavailable' };
    } catch (e) {
      return { brief: parseBrief(text), engine: 'offline', note: String(e) };
    }
  }
  return { brief: parseBrief(text), engine: 'offline' };
}

export async function traceImage(dataUrl: string, widthMetres: number): Promise<Trace> {
  const r = await fetch('/api/trace', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ image: dataUrl, width: widthMetres }) });
  const body = await r.json();
  if (!r.ok) throw new Error(body.error ?? `Trace failed (${r.status})`);
  return TraceSchema.parse(body.trace);
}

export async function listProjects(): Promise<{ id: string; name: string; updatedAt: string }[]> {
  const r = await fetch('/api/projects');
  return r.ok ? r.json() : [];
}
export async function saveProject(p: unknown): Promise<boolean> {
  const id = (p as { id: string }).id;
  const r = await fetch(`/api/projects/${encodeURIComponent(id)}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(p) });
  return r.ok;
}
export async function loadProject(id: string) {
  const r = await fetch(`/api/projects/${encodeURIComponent(id)}`);
  if (!r.ok) throw new Error('Not found');
  return r.json();
}
