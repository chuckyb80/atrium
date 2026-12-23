import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import { networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';

const freePort = () => new Promise<number>((res) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address() as { port: number }; s.close(() => res(port)); }); });

describe('server', () => {
  let child: ChildProcess, port = 0, base = '';

  beforeAll(async () => {
    port = await freePort();
    base = `http://127.0.0.1:${port}`;
    // A fake key turns the AI routes on; no test here sends a request that would reach the API.
    const env = { ...process.env, PORT: String(port), ATRIUM_DATA: mkdtempSync(join(tmpdir(), 'atrium-srv-')), ANTHROPIC_API_KEY: 'test-only' };
    delete (env as Record<string, string | undefined>).HOST;
    child = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], { env, stdio: 'ignore' });
    for (let i = 0; i < 100; i++) {
      try { if ((await fetch(`${base}/api/health`)).ok) return; } catch { /* still starting */ }
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error('server did not start');
  }, 20_000);
  afterAll(() => { child?.kill(); });

  it('refuses the kind of request another website could send without asking (no API credit spent)', async () => {
    for (const path of ['/api/brief', '/api/trace']) {
      for (const type of ['text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data']) {
        const r = await fetch(base + path, { method: 'POST', headers: { 'content-type': type, origin: 'https://other.example' }, body: '{"text":"a house"}' });
        expect(r.status, `${path} ${type}`).toBe(415);
      }
      const preflight = await fetch(base + path, { method: 'OPTIONS', headers: { origin: 'https://other.example', 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type' } });
      expect(preflight.headers.get('access-control-allow-origin')).toBeNull();
    }
  });

  it('still takes JSON from the app', async () => {
    const r = await fetch(`${base}/api/brief`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"text":""}' });
    expect(r.status).toBe(400);
    const project = { format: 'atrium', id: 'prj_test', name: 'Test', updatedAt: '2026-01-01' };
    const put = await fetch(`${base}/api/projects/prj_test`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(project) });
    expect(put.status).toBe(200);
    expect(await (await fetch(`${base}/api/projects/prj_test`)).json()).toEqual(project);
  });

  it('is not reachable on the network address by default', async () => {
    const lan = Object.values(networkInterfaces()).flat().find((n) => n && n.family === 'IPv4' && !n.internal)?.address;
    if (!lan) return;
    const open = await new Promise<boolean>((res) => {
      const s = connect({ host: lan, port, timeout: 1500 }, () => { s.destroy(); res(true); });
      s.on('error', () => res(false)); s.on('timeout', () => { s.destroy(); res(false); });
    });
    expect(open).toBe(false);
  });
});
