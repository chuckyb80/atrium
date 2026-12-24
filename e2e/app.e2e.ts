import { expect, test, type Page } from '@playwright/test';
import { unzipSync } from 'fflate';
import { readFileSync } from 'node:fs';

/** Opens the app with the offline planner's three-bedroom house, failing on any console error. */
async function house(page: Page) {
  const problems: string[] = [];
  page.on('pageerror', (e) => problems.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()); });
  await page.goto('/');
  await page.getByRole('button', { name: 'Three bedroom two storey family house with a study' }).click();
  await expect(page.locator('.sheet-card')).not.toHaveCount(0);
  return problems;
}
const project = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem('atrium:project')!));

test('generates a house, and every view draws without errors', async ({ page }) => {
  const problems = await house(page);
  await expect(page.locator('.statusbar')).toContainText('2 levels');
  await expect(page.locator('.sheet-card')).toHaveCount(9);
  await page.getByRole('button', { name: 'Plan', exact: true }).click();
  await expect(page.locator('svg.plan')).toBeVisible();
  await page.getByRole('button', { name: '3D', exact: true }).click();
  await expect(page.locator('.model3d canvas')).toBeVisible();
  expect(problems).toEqual([]);
});

test('drags a wall, undoes it, and keeps the project across a reload', async ({ page }) => {
  await house(page);
  await page.getByRole('button', { name: 'Plan', exact: true }).click();
  await page.waitForTimeout(600); // autosave delay
  const before = await project(page);
  // The south wall: the longest horizontal wall with the lowest y on the ground floor.
  const ground = before.levels.reduce((a: any, b: any) => (a.elevation < b.elevation ? a : b)).id;
  const south = before.walls.filter((w: any) => w.level === ground && Math.abs(w.a[1] - w.b[1]) < 1e-6)
    .sort((p: any, q: any) => p.a[1] - q.a[1] || Math.abs(q.a[0] - q.b[0]) - Math.abs(p.a[0] - p.b[0]))[0];
  const at = await page.locator('svg.plan').evaluate((el, y) => {
    const svg = el as SVGSVGElement, vb = svg.viewBox.baseVal, r = svg.getBoundingClientRect(), s = r.width / vb.width;
    return { x: r.left, y: r.top + (-y - vb.y) * s, s, x0: vb.x };
  }, south.a[1]);
  // Grab it at a spot with no window or door.
  const taken = before.openings.filter((o: any) => o.wall === south.id).map((o: any) => [o.offset - o.width / 2 - 0.2, o.offset + o.width / 2 + 0.2]);
  const L = Math.abs(south.b[0] - south.a[0]), dir = Math.sign(south.b[0] - south.a[0]);
  let off = 0.4;
  while (off < L && taken.some(([a, b]: number[]) => off > a && off < b)) off += 0.1;
  const px = at.x + (south.a[0] + dir * off - at.x0) * at.s;
  await page.mouse.move(px, at.y);
  await page.mouse.down();
  await page.mouse.move(px, at.y + at.s, { steps: 8 });
  await page.mouse.up();
  await expect.poll(async () => (await project(page)).walls.find((w: any) => w.id === south.id).a[1]).toBeLessThan(south.a[1] - 0.5);

  await page.keyboard.press('Control+z');
  await expect.poll(async () => (await project(page)).walls.find((w: any) => w.id === south.id).a[1]).toBeCloseTo(south.a[1], 6);

  await page.reload();
  await expect(page.locator('.statusbar')).toContainText(`${before.walls.length} walls`);
});

test('downloads every export', async ({ page }) => {
  await house(page);
  const grab = async (label: RegExp) => {
    await page.getByRole('button', { name: /^Export/ }).click();
    const [d] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: label }).click()]);
    return { name: d.suggestedFilename(), data: readFileSync(await d.path()) };
  };
  const pdf = await grab(/PDF drawing set/);
  expect(pdf.data.subarray(0, 5).toString()).toBe('%PDF-');
  const ifc = await grab(/IFC4 model/);
  expect(ifc.data.toString()).toContain("FILE_SCHEMA(('IFC4'))");
  const dxf = await grab(/DXF, all drawings/);
  expect(dxf.data.toString().trimEnd().endsWith('EOF')).toBe(true);
  const svg = await grab(/SVG, current plan/);
  expect(svg.data.toString()).toContain('<svg');
  await page.getByRole('button', { name: '3D', exact: true }).click(); // glTF is taken from the 3D view
  const glb = await grab(/glTF 3D model/);
  expect(glb.data.subarray(0, 4).toString()).toBe('glTF');
  const unreal = await grab(/Unreal Engine project/);
  expect(unreal.name).toMatch(/-unreal\.zip$/);
  const files = unzipSync(unreal.data);
  const file = (end: string) => files[Object.keys(files).find((k) => k.endsWith(end))!];
  expect(Buffer.from(file('Atrium/building.glb')).subarray(0, 4).toString()).toBe('glTF');
  expect(JSON.parse(Buffer.from(file('Atrium/scene.json')).toString()).format).toBe('atrium-unreal');
  expect(Buffer.from(file('atrium_import.py')).toString()).toContain('SPDX-License-Identifier: MIT');
});

// A made-up lot. Real deeds and map files do not belong in this public repository.
const DEED = `N 90 E 20 m
N 0 E 60 m
N 90 E 100 m
N 0 E 90 m
S 90 W 120 m
S 0 E 150 m`;
const views = (page: Page) => page.locator('.views');

test('reads a deed, puts the house on the lot, and moves and turns it', async ({ page }) => {
  const problems = await house(page);
  await views(page).getByRole('button', { name: 'Site' }).click();
  await page.locator('.site-card').getByRole('button', { name: 'Use your real lot…' }).click();
  await page.locator('#deed').fill(DEED.replace('S 90 W 120', 'S 90 W 102'));
  await expect(page.locator('.lot-notes')).toContainText('Check for a mistyped or missing side');
  await page.locator('#deed').fill(DEED);
  await expect(page.locator('.lot-notes')).toContainText('Closes');
  await page.getByRole('button', { name: 'Use this lot' }).click();
  await expect(page.locator('.site-card')).toContainText('Closest to the lot line');
  await page.waitForTimeout(600);
  const before = (await project(page)).site;
  expect(before.surveyed).toBe(true);

  const centre = async (sel: string) => { const b = (await page.locator(sel).first().boundingBox())!; return [b.x + b.width / 2, b.y + b.height / 2]; };
  const [hx, hy] = await centre('.siteview .house');
  await page.mouse.move(hx, hy); await page.mouse.down(); await page.mouse.move(hx + 60, hy, { steps: 6 }); await page.mouse.up();
  // The house went east, so the lot went west under it.
  await expect.poll(async () => (await project(page)).site.boundary[0][0]).toBeLessThan(before.boundary[0][0] - 2);

  const [kx, ky] = await centre('.siteview .knob'), [cx, cy] = await centre('.siteview .house');
  await page.mouse.move(kx, ky); await page.mouse.down(); await page.mouse.move(cx + 80, cy, { steps: 8 }); await page.mouse.up();
  // Its top now faces east, so north is a quarter turn anticlockwise of the plan.
  await expect.poll(async () => (await project(page)).site.north).toBe(-90);
  await expect(page.locator('.site-card')).toContainText('faces E (90.0°)');
  await page.keyboard.press('Control+z');
  await expect.poll(async () => (await project(page)).site.north).toBe(0);
  expect(problems).toEqual([]);
});

test('opens a KML, offers the lot line first, and contacts no other server', async ({ page }) => {
  const outside: string[] = [];
  page.on('request', (r) => { if (!/^(data|blob):|^http:\/\/127\.0\.0\.1/.test(r.url())) outside.push(r.url()); });
  await house(page);
  await views(page).getByRole('button', { name: 'Site' }).click();
  await page.locator('.site-card').getByRole('button', { name: 'Use your real lot…' }).click();
  const line = (name: string, pts: number[][]) => `<Placemark><name>${name}</name><LineString><coordinates>${pts.map((p) => `${p[0]},${p[1]},0`).join(' ')}</coordinates></LineString></Placemark>`;
  const box = (d: number) => [[-63.5 + d, 44.6 + d], [-63.4985 - d, 44.6 + d], [-63.4985 - d, 44.601 - d], [-63.5 + d, 44.601 - d], [-63.5 + d, 44.6 + d]];
  const kml = `<kml><Document>${line('Walking loop', box(0.00004))}${line('Property line', box(0))}${line('Brook', [[-63.4995, 44.6], [-63.4994, 44.601]])}</Document></kml>`;
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Open a map file…' }).click()]);
  await chooser.setFiles({ name: 'lot.kml', mimeType: 'application/xml', buffer: Buffer.from(kml) });
  await expect(page.locator('.lot-options label').first()).toContainText('Property line');
  await page.getByRole('button', { name: 'Use this lot' }).click();
  await expect(page.locator('svg.siteview')).toContainText('Brook');

  // The file gave the place, so the sun study works straight away.
  await views(page).getByRole('button', { name: '3D' }).click();
  await page.getByRole('button', { name: 'Sun study' }).click();
  await page.getByRole('button', { name: 'Dec 21' }).click();
  await page.getByLabel('Time zone').fill('America/Halifax');
  await page.getByLabel('Time zone').blur();
  await page.getByLabel('Time of day').fill('780');
  await expect(page.locator('.sun-panel')).toContainText('Sun in the SSW, 21° above the horizon');
  await expect(page.locator('.sun-panel')).toContainText('Sunrise 7:4');
  expect(outside).toEqual([]);
});

test('asks for the place before a sun study when it is unknown', async ({ page }) => {
  await house(page);
  await views(page).getByRole('button', { name: '3D' }).click();
  await page.getByRole('button', { name: 'Sun study' }).click();
  await page.getByLabel('Latitude').last().fill('-33.87');
  await page.getByLabel('Longitude').last().fill('151.21');
  await page.getByRole('button', { name: 'Set', exact: true }).click();
  // Sydney, whatever zone this computer is in: midday sun, and a morning sunrise.
  await page.getByRole('button', { name: 'Jun 21' }).click();
  await expect(page.locator('.sun-panel')).toContainText('° above the horizon');
  await expect(page.locator('.sun-panel')).toContainText('Sunrise 7:00');
});

test('puts a gable roof on, changes its pitch, and draws a roof plan', async ({ page }) => {
  const problems = await house(page);
  await page.locator('.inspector nav').getByRole('button', { name: 'Roof', exact: true }).click();
  await page.locator('.inspector').getByRole('button', { name: 'Gable', exact: true }).click();
  await expect(page.locator('.sheet-card')).toHaveCount(10);
  await expect(page.locator('.sheet-card', { hasText: 'Roof plan' })).toContainText('6:12');
  await page.getByLabel('Pitch, all').fill('9');
  await page.getByLabel('Pitch, all').press('Enter');
  await expect(page.locator('.sheet-card', { hasText: 'Roof plan' })).toContainText('9:12');
  await page.getByLabel('East end').first().selectOption('glass');
  await page.waitForTimeout(600); // autosave delay
  const p = await project(page);
  expect(p.roofs[0].pitch).toBeCloseTo(0.75, 9);
  expect(p.roofs[0].glass).toEqual([false, true]);
  await page.getByRole('button', { name: '3D', exact: true }).click();
  await expect(page.locator('.model3d canvas')).toBeVisible();
  await page.locator('.inspector').getByRole('button', { name: 'Flat', exact: true }).click();
  await page.waitForTimeout(600);
  expect((await project(page)).roofs).toBeUndefined();
  expect(problems).toEqual([]);
});
