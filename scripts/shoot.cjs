// Rasterises samples/*.svg to PNG for review.
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
(async () => {
  const b = await chromium.launch();
  const pg = await b.newPage({ viewport: { width: 1400, height: 1000 } });
  for (const f of fs.readdirSync('samples').filter((f) => f.endsWith('.svg'))) {
    const svg = fs.readFileSync(path.join('samples', f), 'utf8').replace(/ width="[\d.]+mm" height="[\d.]+mm"/, ' width="1380" height="980"');
    await pg.setContent(`<body style="margin:0;background:#fff">${svg}</body>`);
    await pg.screenshot({ path: path.join('samples', f.replace('.svg', '.png')) });
  }
  await b.close();
})();
