// Збирає сайт у dist/: українська сторінка (index.html, на сайті /) і англійська (en.html, на сайті /en).
// Vercel запускає це на кожному деплої (buildCommand у vercel.json). Локально: node tools/build.mjs
//
// Англійський текст лежить в index.html поруч з українським, як на pathscience.me:
//   data-en="…"         текст елемента, у якому лише текст
//   data-en-<attr>="…"  англійське значення атрибута (content, href, lang, alt, aria-label…)
//   <script type="application/json" id="ld-en">  англійський JSON-LD, стає на місце українського
// {{SITE}} у розмітці замінюється адресою сайту нижче: при переїзді на інший домен міняється один рядок.
// Пошта потрапляє на сторінку зі змінної середовища CONTACT_EMAIL (налаштування проєкту у Vercel).
// Без неї блок з поштою прибирається, решта контактів лишається.
import { readFileSync, writeFileSync, mkdirSync, cpSync, rmSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";

const SITE = "https://garkusha-cv.vercel.app";

const root = fileURLToPath(new URL("..", import.meta.url));
const out = root + "dist/";
const src = readFileSync(root + "index.html", "utf8");

function toEn(page) {
  // Скрипти копіюються як є, перекладається лише розмітка між ними
  return page.split(/(<script\b[\s\S]*?<\/script>)/i).map((part, i) => {
    if (i % 2) return part;
    part = part.replace(/<[a-zA-Z][^<>]*\sdata-en-[a-z-]+="[^"]*"[^<>]*>/g, tag => {
      for (const [whole, name, value] of [...tag.matchAll(/\sdata-en-([a-z-]+)="([^"]*)"/g)]) {
        tag = tag.replace(whole, "");
        const attr = new RegExp(`(\\s${name}=")[^"]*"`);
        tag = attr.test(tag) ? tag.replace(attr, (_, s) => s + value + '"') : tag.replace(/\s*(\/?)>$/, (_, sl) => ` ${name}="${value}"${sl}>`);
      }
      return tag;
    });
    return part.replace(/<([a-zA-Z][a-zA-Z0-9]*)([^<>]*?)\sdata-en="([^"]*)"([^<>]*)>[^<]*<\/\1>/g,
      (_, n, before, value, after) => `<${n}${before}${after}>${value}</${n}>`);
  }).join("");
}

// З української сторінки англійські атрибути просто зникають
const stripEn = page => page.replace(/\sdata-en(?:-[a-z-]+)?="[^"]*"/g, "");

// JSON-LD: на українській сторінці лишається український граф, на англійській його місце займає ld-en
const LD = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/;
const LD_EN = /\n?<script type="application\/json" id="ld-en">([\s\S]*?)<\/script>/;
for (const [re, name] of [[LD, "JSON-LD"], [LD_EN, "ld-en"]]) {
  const m = src.match(re);
  if (!m) throw new Error(`index.html: no ${name}`);
  JSON.parse(m[1]); // зламаний JSON Google мовчки пропускає, тож збірка падає тут
}

// Нерозривні пробіли: після однолітерних слів, перед тире, між числом і місяцем (дата не рветься на два рядки)
const textOnly = (page, fn) => page.split(/(<script\b[\s\S]*?<\/script>|<style\b[\s\S]*?<\/style>|<[^>]+>)/i).map(part => part.startsWith("<") ? part : fn(part)).join("");
function nbspUa(page) {
  return textOnly(page, t => t
    .replace(/(^|[\s(«])([ВвУуЗзІіЙйАаОо]) /g, "$1$2 ")
    .replace(/ ([–—]) /g, " $1 ")
    .replace(/(\d) (січня|лютого|березня|квітня|травня|червня|липня|серпня|вересня|жовтня|листопада|грудня)/g, "$1 $2"));
}
const nbspEn = page => textOnly(page, t => t
  .replace(/(\d) (January|February|March|April|May|June|July|August|September|October|November|December)/g, "$1 $2"));

function email(page) {
  const addr = (process.env.CONTACT_EMAIL || "").trim();
  if (/^[^\s@<>"]+@[^\s@<>"]+\.[a-z]{2,}$/i.test(addr)) return page.replaceAll("{{EMAIL}}", addr).replace(/<!--\/?email-->/g, "");
  if (addr) console.warn("CONTACT_EMAIL does not look like an address, the email block is left out");
  return page.replace(/<!--email-->[\s\S]*?<!--\/email-->\n?/g, "");
}

const base = email(src).replaceAll("{{SITE}}", SITE);
const uk = nbspUa(stripEn(base.replace(LD_EN, "")));
const ldEn = base.match(LD_EN)[1];
const en = nbspEn(stripEn(toEn(base).replace(LD_EN, "").replace(LD, () => `<script type="application/ld+json">${ldEn}</script>`)));
if (!/<html lang="en"/.test(en)) throw new Error("en.html: <html lang> was not switched to en");
if (/\{\{[A-Z]+\}\}/.test(uk + en)) throw new Error("a {{PLACEHOLDER}} was left in the pages");

// Що лишилось українською на англійській сторінці: значить, десь бракує data-en
const markup = en.replace(/<(script|style)\b[\s\S]*?<\/\1>|<!--[\s\S]*?-->/gi, "");
const cyr = /[А-Яа-яІіЇїЄєҐґ]/;
const left = [...new Set([
  ...[...markup.matchAll(/>([^<]+)</g)].map(m => m[1].trim()),
  ...[...markup.matchAll(/\s(?:aria-label|alt|title|content)="([^"]*)"/g)].map(m => m[1])
])].filter(t => cyr.test(t) && !/^(\s*українська|Українська версія)$/.test(t));
if (left.length) console.warn("en.html: still in Ukrainian:\n  " + left.join("\n  "));

// Вбудовані скрипти дозволені за хешем, а не через 'unsafe-inline'. Хеші рахуються на кожній збірці.
function withCsp(page) {
  const hashes = [];
  for (const [, attrs, body] of page.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    if (/\ssrc=/.test(attrs)) continue;
    const type = attrs.match(/\stype="([^"]+)"/);
    if (type && !/javascript|module/.test(type[1])) continue; // JSON-LD браузер не виконує
    hashes.push(`'sha256-${createHash("sha256").update(body.replace(/\r\n?/g, "\n")).digest("base64")}'`);
  }
  const handler = page.match(/<[a-zA-Z][^<>]*\son[a-z]+\s*=[^<>]*>/);
  if (handler) throw new Error(`inline event handler, blocked by the policy: ${handler[0].slice(0, 100)}`);
  const policy = [
    "default-src 'none'",
    `script-src 'self' ${hashes.join(" ")}`.trim(),
    "style-src 'self'",
    "img-src 'self' data:",
    "font-src 'self'",
    "connect-src 'self'",
    "base-uri 'none'",
    "form-action 'none'"
  ].join("; ");
  return page.replace('<meta charset="UTF-8">', `<meta charset="UTF-8">\n<meta http-equiv="Content-Security-Policy" content="${policy}">\n<!-- Built from index.html by tools/build.mjs. Edit index.html, not this file. -->`);
}

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const assets = ["style.css", "fonts", "img", "favicon.svg", "favicon-32.png", "apple-touch-icon.png", "og.jpg", "og-en.jpg", "robots.txt", "404.html"];
for (const p of assets) {
  if (!existsSync(root + p)) { console.warn(`missing: ${p}`); continue; }
  cpSync(root + p, out + p, { recursive: true });
}
writeFileSync(out + "index.html", withCsp(uk));
writeFileSync(out + "en.html", withCsp(en));
writeFileSync(out + "sitemap.xml", `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">
${["/", "/en"].map(u => `  <url><loc>${SITE}${u}</loc><xhtml:link rel="alternate" hreflang="uk" href="${SITE}/"/><xhtml:link rel="alternate" hreflang="en" href="${SITE}/en"/></url>`).join("\n")}
</urlset>
`);
for (const f of ["404.html", "robots.txt"]) if (existsSync(out + f)) writeFileSync(out + f, readFileSync(out + f, "utf8").replaceAll("{{SITE}}", SITE));
console.log(`dist/index.html ${uk.length} B, dist/en.html ${en.length} B`);
