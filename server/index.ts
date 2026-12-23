// Atrium server: serves the built app, stores projects as JSON files, and (only if
// ANTHROPIC_API_KEY or another Anthropic credential is configured) offers two AI
// helpers. With no credential the app still works fully, using the offline planner.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { extname, join, normalize, resolve } from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { BriefSchema } from '../src/generate/brief';
import { TraceSchema } from '../src/generate/trace';

const PORT = Number(process.env.PORT ?? 5180);
// This computer only, unless told otherwise. There are no accounts or passwords, and the AI
// endpoints spend the owner's API credit, so reaching it from other machines is opt-in.
const HOST = process.env.HOST ?? '127.0.0.1';
const DIST = resolve(process.env.ATRIUM_DIST ?? 'dist');
const DATA = resolve(process.env.ATRIUM_DATA ?? 'data/projects');
const MODEL = process.env.ATRIUM_MODEL ?? 'claude-opus-5-5';
const AI_ENABLED = process.env.ATRIUM_AI !== 'off' && Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN || process.env.ANTHROPIC_PROFILE);
const MAX_BODY = 12 * 1024 * 1024;

const client = AI_ENABLED ? new Anthropic() : null;

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml',
  '.json': 'application/json', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.wasm': 'application/wasm',
};

function send(res: ServerResponse, status: number, body: unknown, type = 'application/json') {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  res.end(type === 'application/json' ? JSON.stringify(body) : (body as string | Buffer));
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  // Browsers only let another website send this content type after asking the server first
  // (a CORS preflight), and this server never says yes. Without the check, any page open in
  // the owner's browser could post here and spend API credit.
  if (!/^application\/json\b/i.test(req.headers['content-type'] ?? '')) throw Object.assign(new Error('Send JSON (content-type: application/json)'), { status: 415 });
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > MAX_BODY) throw Object.assign(new Error('Request too large'), { status: 413 });
    chunks.push(c as Buffer);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
}

const BRIEF_SYSTEM = `You are an experienced architect writing a room schedule (an architectural programme) from a client's description.
Return the levels lowest first. Give every room a realistic NET area in square metres for the building type and region implied, using a use class.
Include circulation only as named rooms the client would expect (an entrance lobby, a landing); the planner adds the hall and stair itself.
Keep total area per level similar across levels, because floors are stacked on one footprint.
If the client fixes the building size, set footprint; otherwise use null. Do not invent features the client did not ask for beyond what the building type normally needs (e.g. a WC on the ground floor of a house).`;

const TRACE_SYSTEM = `You convert an architectural floor plan image into wall centre lines for a CAD model.
Coordinates are metres, origin at the bottom-left corner of the image, x to the right, y UP. The image is the stated number of metres wide.
List every wall as a straight segment between its corners or junctions (split walls where others meet them). Mark walls on the building perimeter as exterior.
Put doors and windows at their centre on the wall line, with their width. Put room names at the middle of each room, using the labels on the drawing when present.
Be precise about alignment: walls that look straight and orthogonal must have exactly equal x or y values.`;

async function aiBrief(text: string) {
  const r = await client!.messages.parse({
    model: MODEL,
    max_tokens: 8000,
    system: BRIEF_SYSTEM,
    output_config: { format: zodOutputFormat(BriefSchema), effort: 'low' },
    messages: [{ role: 'user', content: text.slice(0, 4000) }],
  });
  if (r.stop_reason === 'refusal') throw Object.assign(new Error('The model declined this brief'), { status: 422 });
  if (!r.parsed_output) throw new Error('No brief returned');
  return r.parsed_output;
}

async function aiTrace(image: string, width: number) {
  const m = /^data:(image\/(?:png|jpeg|gif|webp));base64,(.+)$/.exec(image);
  if (!m) throw Object.assign(new Error('Expected a PNG, JPEG, GIF or WebP data URL'), { status: 400 });
  const r = await client!.messages.parse({
    model: MODEL,
    max_tokens: 16000,
    system: TRACE_SYSTEM,
    output_config: { format: zodOutputFormat(TraceSchema), effort: 'high' },
    messages: [{
      role: 'user',
      content: [
        { type: 'image', source: { type: 'base64', media_type: m[1] as 'image/png', data: m[2] } },
        { type: 'text', text: `The image is ${width} metres wide. Trace it.` },
      ],
    }],
  });
  if (r.stop_reason === 'refusal') throw Object.assign(new Error('The model declined this image'), { status: 422 });
  if (!r.parsed_output) throw new Error('No trace returned');
  return r.parsed_output;
}

const ID = /^[\w-]{1,80}$/;

async function api(req: IncomingMessage, res: ServerResponse, path: string) {
  if (path === '/api/health') return send(res, 200, { ai: AI_ENABLED, model: AI_ENABLED ? MODEL : undefined, storage: true });
  if (path === '/api/brief' && req.method === 'POST') {
    if (!client) return send(res, 503, { error: 'AI is not configured on this server' });
    const { text } = (await readJson(req)) as { text?: string };
    if (!text?.trim()) return send(res, 400, { error: 'Missing text' });
    return send(res, 200, { brief: await aiBrief(text) });
  }
  if (path === '/api/trace' && req.method === 'POST') {
    if (!client) return send(res, 503, { error: 'AI is not configured on this server' });
    const { image, width } = (await readJson(req)) as { image?: string; width?: number };
    if (!image || !width || width <= 0 || width > 500) return send(res, 400, { error: 'Send image (data URL) and width (metres)' });
    return send(res, 200, { trace: await aiTrace(image, width) });
  }
  if (path === '/api/projects' && req.method === 'GET') {
    await mkdir(DATA, { recursive: true });
    const files = (await readdir(DATA)).filter((f) => f.endsWith('.json'));
    const list = await Promise.all(files.map(async (f) => {
      try {
        const p = JSON.parse(await readFile(join(DATA, f), 'utf8'));
        return { id: p.id, name: p.name, updatedAt: p.updatedAt };
      } catch { return null; }
    }));
    return send(res, 200, list.filter(Boolean).sort((a, b) => String(b!.updatedAt).localeCompare(String(a!.updatedAt))));
  }
  const m = /^\/api\/projects\/([^/]+)$/.exec(path);
  if (m) {
    const id = decodeURIComponent(m[1]);
    if (!ID.test(id)) return send(res, 400, { error: 'Bad id' });
    const file = join(DATA, `${id}.json`);
    if (req.method === 'GET') {
      try { return send(res, 200, await readFile(file, 'utf8'), 'application/json; charset=utf-8'); } catch { return send(res, 404, { error: 'Not found' }); }
    }
    if (req.method === 'PUT') {
      const body = (await readJson(req)) as { format?: string; id?: string };
      if (body.format !== 'atrium' || body.id !== id) return send(res, 400, { error: 'Not an Atrium project for this id' });
      await mkdir(DATA, { recursive: true });
      await writeFile(file, JSON.stringify(body));
      return send(res, 200, { ok: true });
    }
  }
  return send(res, 404, { error: 'Not found' });
}

async function staticFile(res: ServerResponse, path: string) {
  const safe = normalize(decodeURIComponent(path)).replace(/^(\.\.[/\\])+/, '');
  let file = join(DIST, safe);
  if (!file.startsWith(DIST)) return send(res, 403, 'Forbidden', 'text/plain');
  try {
    if ((await stat(file)).isDirectory()) file = join(file, 'index.html');
  } catch {
    file = join(DIST, 'index.html');
  }
  try {
    const body = await readFile(file);
    const immutable = file.includes(`${join(DIST, 'assets')}`);
    res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream', 'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache' });
    res.end(body);
  } catch {
    send(res, 404, 'Build the app first: npm run build', 'text/plain');
  }
}

createServer(async (req, res) => {
  const path = (req.url ?? '/').split('?')[0];
  try {
    if (path.startsWith('/api/')) await api(req, res, path);
    else await staticFile(res, path);
  } catch (e) {
    const status = (e as { status?: number }).status ?? (e instanceof Anthropic.APIError ? 502 : 500);
    const message = e instanceof Anthropic.APIError ? `AI service error (${e.status ?? 'network'})` : (e as Error).message;
    console.error(e);
    if (!res.headersSent) send(res, status, { error: message });
  }
}).listen(PORT, HOST, () => {
  console.log(`Atrium on http://localhost:${PORT}${HOST === '127.0.0.1' ? '' : ` (listening on ${HOST})`}  (AI ${AI_ENABLED ? `on: ${MODEL}` : 'off'}, data in ${DATA})`);
});
