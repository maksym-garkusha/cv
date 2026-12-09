// Рендерить og.jpg і og-en.jpg з tools/og.html. Потрібні puppeteer-core і Chrome:
//   CHROME=/path/to/chrome node tools/render-og.mjs
// Сторінку віддає маленький сервер з кореня репозиторію, щоб підтягнулись шрифти і стилі сайту.
import http from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import puppeteer from "puppeteer-core";

const root = fileURLToPath(new URL("..", import.meta.url));
const types = { ".html": "text/html; charset=utf-8", ".css": "text/css", ".woff2": "font/woff2", ".jpg": "image/jpeg", ".webp": "image/webp" };
const server = http.createServer(async (req, res) => {
  let p = decodeURIComponent(req.url.split("?")[0]);
  if (p === "/") p = "/tools/og.html";
  let body;
  try { body = await readFile(path.join(root, p)); } catch { res.writeHead(404); return res.end(); }
  res.writeHead(200, { "content-type": types[path.extname(p)] || "application/octet-stream" });
  res.end(body);
}).listen(0);
const { port } = server.address();

const browser = await puppeteer.launch({ executablePath: process.env.CHROME || "/usr/bin/google-chrome", args: ["--no-sandbox"] });
const page = await browser.newPage();
await page.setViewport({ width: 1200, height: 630, deviceScaleFactor: 1 });
for (const [query, file] of [["", "og.jpg"], ["?en", "og-en.jpg"]]) {
  await page.goto(`http://localhost:${port}/${query}`, { waitUntil: "networkidle0" });
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: root + file, type: "jpeg", quality: 88 });
  console.log(file);
}
await browser.close();
server.close();
