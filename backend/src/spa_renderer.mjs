import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
function resolvePuppeteerPath() {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 6; i++) {
    const candidate = path.join(dir, "node_modules", "puppeteer-core");
    if (fs.existsSync(candidate)) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return path.resolve(process.cwd(), "node_modules", "puppeteer-core");
}
const puppeteer = require(resolvePuppeteerPath());

function findBrowserExecutable() {
  const envPath = process.env.PUPPETEER_EXECUTABLE_PATH || process.env.CHROME_PATH;
  if (envPath && fs.existsSync(envPath)) return envPath;

  const candidates = process.platform === "win32"
    ? [
        "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
        "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
        "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
        "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
      ]
    : process.platform === "darwin"
      ? [
          "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
          "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
        ]
      : [
          "/usr/bin/google-chrome",
          "/usr/bin/chromium",
          "/usr/bin/chromium-browser",
          "/usr/bin/microsoft-edge",
        ];

  return candidates.find((p) => fs.existsSync(p)) || null;
}

async function main() {
  const targetUrl = process.argv[2];
  if (!targetUrl) {
    console.log(JSON.stringify({ ok: false, error: "Missing target URL" }));
    process.exit(1);
  }

  const executablePath = findBrowserExecutable();
  if (!executablePath) {
    console.log(JSON.stringify({ ok: false, error: "No Chrome/Edge executable found" }));
    process.exit(0);
  }

  let browser;
  try {
    browser = await puppeteer.launch({
      executablePath,
      headless: "new",
      args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage"],
    });
    const page = await browser.newPage();
    await page.setUserAgent(
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
    );
    await page.goto(targetUrl, { waitUntil: "networkidle2", timeout: 12000 }).catch(() => {});
    await page.waitForFunction(
      () => document.body && (document.body.innerText || "").trim().length > 120,
      { timeout: 4500 }
    ).catch(() => {});
    await new Promise((r) => setTimeout(r, 400));

    const data = await page.evaluate(() => {
      const title = (document.title || "").trim();
      const metaEl =
        document.querySelector('meta[name="description"]') ||
        document.querySelector('meta[property="og:description"]');
      const description = metaEl ? (metaEl.getAttribute("content") || "").trim() : "";
      const bodyText = document.body ? (document.body.innerText || "").replace(/\s+/g, " ").trim() : "";

      const linkKeywords = ["about", "product", "features", "solutions", "enterprise", "services", "pricing", "how-it-works"];
      const links = [];
      const origin = window.location.origin;
      for (const a of document.querySelectorAll("a[href]")) {
        const href = a.getAttribute("href") || "";
        if (linkKeywords.some((k) => href.toLowerCase().includes(k))) {
          try {
            const full = new URL(href, window.location.href).href;
            if (full.startsWith(origin) && !links.includes(full) && full !== window.location.href) {
              links.push(full);
            }
          } catch {}
        }
      }

      return { title, description, text: bodyText, internalLinks: links.slice(0, 4) };
    });

    console.log(JSON.stringify({ ok: true, ...data }));
  } catch (err) {
    console.log(JSON.stringify({ ok: false, error: String(err) }));
  } finally {
    if (browser) {
      await browser.close().catch(() => {});
    }
  }
}

main();
