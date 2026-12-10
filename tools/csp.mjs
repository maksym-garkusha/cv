// Дописує в сторінки сайту (index.html, en.html) політику Content-Security-Policy.
// Vercel запускає скрипт на кожному деплої (buildCommand у vercel.json) з ключем --write і переписує
// сторінки лише у себе: в репозиторії вони лишаються без політики. Без ключа скрипт нічого не пише,
// тільки перевіряє сторінки й показує, яку політику вони отримають: node tools/csp.mjs
import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";

const root = fileURLToPath(new URL("..", import.meta.url));
const write = process.argv.includes("--write");

// Чужі адреси, без яких сторінка виглядала б інакше: style.css підключає шрифти Google,
// а їхній CSS бере самі файли шрифтів з fonts.gstatic.com.
const STYLES_FROM = ["https://fonts.googleapis.com"];
const FONTS_FROM = ["https://fonts.gstatic.com"];

const CSP_META = /[ \t]*<meta http-equiv="Content-Security-Policy" content="[^"]*">\r?\n?/gi;
const foreign = url => /^(?:[a-z][a-z0-9+.-]*:)?\/\//i.test(url);
const from = (url, origins) => origins.some(o => url.startsWith(o + "/"));
const fail = (file, what) => { throw new Error(`${file}: ${what}`); };

// Усе, що політика заблокує, зупиняє деплой тут, з поясненням. Інакше сторінка зламалася б мовчки:
// без шрифту, без картинки або з кнопкою, яка нічого не робить.
function policyFor(file, page) {
  const handler = page.match(/<[a-zA-Z][^<>]*\son[a-z]+\s*=[^<>]*>/);
  if (handler) fail(file, `inline event handler, blocked by the policy (use addEventListener): ${handler[0].slice(0, 120)}`);
  const jsUrl = page.match(/\s(?:href|src|action|formaction)\s*=\s*["']?\s*javascript:[^<>]*/i);
  if (jsUrl) fail(file, `javascript: URL, blocked by the policy: ${jsUrl[0].slice(0, 120)}`);
  if (/<style\b/i.test(page) && /@import|url\(\s*["']?(?:[a-z][a-z0-9+.-]*:)?\/\//i.test(page.match(/<style\b[\s\S]*?<\/style>/gi).join("")))
    fail(file, "a <style> block loads from another site; move it to style.css so the checks below see it");

  const sheets = [];
  for (const [tag, name] of page.matchAll(/<(img|image|iframe|frame|video|audio|source|track|embed|object|link)\b[^>]*>/gi)) {
    const rel = (tag.match(/\srel\s*=\s*["']?([a-z-]+)/i) || [])[1];
    const isLink = name.toLowerCase() === "link";
    if (isLink && !/^(?:stylesheet|preload|modulepreload|icon|apple-touch-icon|manifest|prefetch)$/i.test(rel || "")) continue;
    for (const [, value] of tag.matchAll(/\s(?:src|href|srcset|data|poster)\s*=\s*["']([^"']*)/gi)) {
      for (const url of value.split(",").map(s => s.trim().split(/\s+/)[0])) {
        if (!foreign(url)) { if (isLink && /^stylesheet$/i.test(rel) && url && !/^data:/i.test(url)) sheets.push(url); continue; }
        if (!(isLink && /^stylesheet$/i.test(rel) && from(url, STYLES_FROM))) fail(file, `loads from another site, blocked by the policy: ${url}`);
      }
    }
  }
  // Те саме для власних стилів: @import і url() з чужих адрес браузер теж перевіряє за політикою.
  for (const sheet of sheets) {
    const css = readFileSync(root + sheet.replace(/^\//, "").split(/[?#]/)[0], "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const imports = [...css.matchAll(/@import\s+(?:url\(\s*(["']?)([^"')]*)\1\s*\)|(["'])([^"']*)\3)/gi)].map(m => (m[2] ?? m[4]).trim());
    for (const url of imports) if (foreign(url) && !from(url, STYLES_FROM)) fail(sheet, `@import from another site, blocked by the policy: ${url}`);
    for (const [, url] of css.matchAll(/url\(\s*["']?([^"')]+)/gi)) {
      if (!foreign(url) || imports.includes(url)) continue;
      if (!from(url, FONTS_FROM)) fail(sheet, `url() from another site, blocked by the policy: ${url}`);
    }
  }

  // Вбудовані скрипти дозволені за хешем, а не через 'unsafe-inline': браузер виконає лише ті, що були
  // у файлі під час деплою. Хеші рахуються щоразу, тож правки скриптів у сторінках нічого не ламають.
  const hashes = new Set();
  let ownScripts = false;
  for (const [, attrs, body] of page.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    const src = attrs.match(/\ssrc\s*=\s*["']?([^"'\s>]+)/i);
    if (src) {
      if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(src[1])) fail(file, `script from another site, blocked by the policy: ${src[1]}`);
      ownScripts = true;
      continue;
    }
    // JSON-LD та інші блоки даних браузер не виконує, політика їх не стосується.
    const type = attrs.match(/\stype\s*=\s*["']?([^"'\s>]+)/i);
    if (type && !/^(?:text\/javascript|application\/javascript|module)$/i.test(type[1])) continue;
    // З такими послідовностями браузер може закінчити скрипт не там, де цей розбір, і хеш не збігся б.
    if (/<!--|<script/i.test(body)) fail(file, 'has "<!--" or "<script" inside an inline script; write it as "<\\!--" or "<\\script"');
    // Браузер рахує хеш після того, як парсер перетворив CR LF на LF.
    hashes.add(`'sha256-${createHash("sha256").update(body.replace(/\r\n?/g, "\n")).digest("base64")}'`);
  }

  return [
    "default-src 'none'",
    `script-src ${[ownScripts && "'self'", ...hashes].filter(Boolean).join(" ") || "'none'"}`,
    // У розмітці є атрибут style="", тому стилі без хешів. Винести дані через CSS однаково не вийде:
    // картинки дозволені лише з цього домену.
    `style-src 'self' 'unsafe-inline' ${STYLES_FROM.join(" ")}`,
    "img-src 'self' data:",
    `font-src 'self' ${FONTS_FROM.join(" ")}`,
    // Аналітика Vercel (/_vercel/insights/script.js) шле перегляди на свій же домен.
    ownScripts && "connect-src 'self'",
    "base-uri 'none'",
    "form-action 'none'"
  ].filter(Boolean).join("; ");
}

function withPolicy(file, page, policy) {
  const charset = page.match(/^([ \t]*)<meta charset="UTF-8">/im);
  if (!charset) fail(file, '<meta charset="UTF-8"> not found, nowhere to put the Content-Security-Policy');
  const out = page.replace(charset[0], `${charset[0]}\n${charset[1]}<meta http-equiv="Content-Security-Policy" content="${policy}">`);
  // Політика з <meta> діє лише на те, що стоїть після неї.
  const at = out.indexOf('http-equiv="Content-Security-Policy"'), first = out.search(/<(?:script|style|link)\b/i);
  if (first !== -1 && first < at) fail(file, 'a <script>, <style> or <link> comes before <meta charset="UTF-8">');
  return out;
}

const pages = readdirSync(root).filter(name => name.endsWith(".html")).sort();
if (!pages.length) throw new Error("no .html pages found next to tools/");
// Спершу перевіряємо всі сторінки, потім пишемо: помилка в одній не лишає інші наполовину зібраними.
const built = pages.map(file => {
  // Після локального запуску з --write політика лишається у файлі; рахуємо з тексту без неї.
  const page = readFileSync(root + file, "utf8").replace(CSP_META, "");
  const policy = policyFor(file, page);
  return [file, withPolicy(file, page, policy), policy];
});
for (const [file, out, policy] of built) {
  if (write) writeFileSync(root + file, out);
  console.log(`${file}: ${write ? "Content-Security-Policy added" : "would get this Content-Security-Policy (nothing written, pass --write)"}\n  ${policy}`);
}
