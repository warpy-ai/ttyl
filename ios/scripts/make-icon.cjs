// Renders scripts/app-icon.svg to the 1024 px App Store icon, then drops the
// alpha channel (App Store Connect rejects icons that have one).
// Needs Playwright with Chromium and python3 with Pillow.
// Run from ios/: `node scripts/make-icon.cjs`
const { chromium } = require("playwright");
const { readFileSync } = require("node:fs");
const { execFileSync } = require("node:child_process");
const path = require("node:path");

const svg = readFileSync(path.join(__dirname, "app-icon.svg"), "utf8");
const out = path.join(__dirname, "../App/Assets.xcassets/AppIcon.appiconset/AppIcon.png");

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1024, height: 1024 } });
  await page.setContent(`<body style="margin:0;background:#14161f">${svg}</body>`);
  await page.locator("svg").screenshot({ path: out });
  await browser.close();
  execFileSync("python3", ["-c",
    "import sys; from PIL import Image; p=sys.argv[1]; Image.open(p).convert('RGB').save(p, optimize=True)",
    out]);
  console.log(`wrote ${out}`);
})();
