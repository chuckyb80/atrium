import { expect, test, type Page } from '@playwright/test';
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
});
