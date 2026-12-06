// IcePanel-style C4 diagram renderer. Usage: node render.mjs model.mjs out.png
// Model as data -> HTML -> PNG at 2x with Chromium (playwright-core).
import { readFileSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright-core";

const [modelPath = "model.mjs", out = "architecture.png"] = process.argv.slice(2);
const M = (await import(pathToFileURL(resolve(modelPath)).href)).default;
const { W, H } = M.canvas;

// ---------- assets ----------
const font = (pkg, w) =>
  readFileSync(`node_modules/@fontsource/${pkg}/files/${pkg}-latin-${w}-normal.woff2`).toString("base64");
const stroke = (inner, color) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${inner}</svg>`;
const GLYPH = {
  database: c => stroke('<ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M3 5v14a9 3 0 0 0 18 0V5"/><path d="M3 12a9 3 0 0 0 18 0"/>', c),
  cloud: c => stroke('<path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z"/>', c),
  browser: c => stroke('<rect x="2" y="4" width="20" height="16" rx="2"/><path d="M2 9h20"/><path d="M6 4v5"/><path d="M10 4v5"/>', c),
  server: c => stroke('<rect x="3" y="3" width="18" height="7" rx="2"/><rect x="3" y="14" width="18" height="7" rx="2"/><path d="M7 6.5h.01M7 17.5h.01"/>', c),
  queue: c => stroke('<path d="M4 6h16M4 12h16M4 18h10"/>', c),
  code: c => stroke('<path d="m8 6-6 6 6 6"/><path d="m16 6 6 6-6 6"/>', c),
  home: c => stroke('<path d="M3 10.5 12 3l9 7.5"/><path d="M5 9v12h14V9"/>', c),
  phone: c => stroke('<rect x="6" y="2" width="12" height="20" rx="2.5"/><path d="M11 18h2"/>', c),
  person: c => `<svg viewBox="0 0 24 24"><circle cx="12" cy="7.5" r="4.5" fill="${c}"/><path fill="${c}" d="M3.5 21c0-4.7 3.8-8 8.5-8s8.5 3.3 8.5 8z"/></svg>`,
};
// Icon spec: "si:<simple-icons slug>:<#color>" | "glyph:<name>:<#color>" | "svg:<file path>"
function icon(spec) {
  if (!spec) return "";
  const [kind, a, color = "#F5F5F5"] = spec.split(":");
  if (kind === "si") {
    const d = readFileSync(`node_modules/simple-icons/icons/${a}.svg`, "utf8").match(/ d="([^"]+)"/)[1];
    return `<svg viewBox="0 0 24 24"><path fill="${color}" d="${d}"/></svg>`;
  }
  if (kind === "glyph") return GLYPH[a](color);
  if (kind === "svg") return readFileSync(spec.slice(4), "utf8").replace(/<\?xml[^>]*>/, "");
  throw new Error(`unknown icon ${spec}`);
}

// ---------- geometry ----------
const V = { down: [0, 1], up: [0, -1], right: [1, 0], left: [-1, 0] };
function curve(c) {
  const [x1, y1] = c.from, [x2, y2] = c.to;
  const k = Math.max(30, Math.min(110, Math.hypot(x2 - x1, y2 - y1) * 0.45));
  const a = V[c.dir[0]], b = V[c.dir[1] ?? c.dir[0]];
  const p1 = [x1 + a[0] * k, y1 + a[1] * k];
  const p2 = [x2 - b[0] * k, y2 - b[1] * k];
  const mid = [0, 1].map(i => 0.125 * c.from[i] + 0.375 * p1[i] + 0.375 * p2[i] + 0.125 * c.to[i]);
  return { d: `M${x1},${y1} C${p1} ${p2} ${x2},${y2}`, mid };
}

// ---------- render ----------
const esc = s => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;");
const br = s => esc(s).replace(/\n/g, "<br>");
const box = o => `left:${o.x}px;top:${o.y}px;width:${o.w}px;height:${o.h}px`;

const groupHtml = g => `
<div class="grp ${g.kind}" style="${box(g)}">
  <div class="ghead">${g.icon ? `<span class="gi">${icon(g.icon)}</span>` : ""}<span>${esc(g.title)}</span></div>
  ${g.footer ? `<div class="gfoot"><div class="gft">${br(g.footer)}</div><div class="mono">${esc(g.footerMeta ?? "")}</div></div>` : ""}
</div>`;

function objHtml(o) {
  if (o.kind === "actor") {
    return `<div class="actor-ico" style="left:${o.x + o.w / 2 - 18}px;top:${o.y - 44}px">${GLYPH.person("#F5F5F5")}</div>
<div class="obj" style="${box(o)}"><div class="name">${esc(o.name)}</div><div class="mono">${esc(o.meta ?? "Actor")}</div></div>`;
  }
  const shape = o.kind === "store"
    ? `<svg class="cyl" width="${o.w}" height="${o.h}" viewBox="0 0 ${o.w} ${o.h}">
        <path d="M.5,10 A${o.w / 2 - .5},9.5 0 0 1 ${o.w - .5},10 V${o.h - 10} A${o.w / 2 - .5},9.5 0 0 1 .5,${o.h - 10} Z"/>
        <path class="cap" d="M.5,10 A${o.w / 2 - .5},9.5 0 0 0 ${o.w - .5},10"/></svg>` : "";
  return `<div class="obj ${o.kind}" style="${box(o)}">${shape}
  <div class="head">${o.icon ? `<span class="oi">${icon(o.icon)}</span>` : ""}<span class="name">${esc(o.name)}</span></div>
  ${o.desc ? `<div class="desc">${br(o.desc)}</div>` : ""}
  ${o.meta ? `<div class="mono">${esc(o.meta)}</div>` : ""}
</div>`;
}

const paths = M.connections.map(c => {
  const s = c.style ?? "solid";
  return `<circle cx="${c.from[0]}" cy="${c.from[1]}" r="3" class="dot ${s}"/>
<path d="${curve(c).d}" class="ln ${s}" marker-end="url(#arr-${s === "accent" ? "accent" : "base"})"/>`;
}).join("\n");

const labels = M.connections.filter(c => c.label).map(c => {
  const [x, y] = c.at ?? curve(c).mid;
  return `<div class="lbl ${c.style ?? ""}" style="left:${x}px;top:${y}px"><div>${esc(c.label)}</div>${c.sub ? `<div class="mono">${esc(c.sub)}</div>` : ""}</div>`;
}).join("\n");

const crumb = M.crumb
  ? `<div class="crumb"><span class="ci">${GLYPH.home("#C9CDD3")}</span><span class="sep"></span><span>Diagrams</span><span class="sep"></span>
  ${M.crumb.icon ? `<span class="ci">${icon(M.crumb.icon)}</span>` : ""}<span>${esc(M.crumb.title)}</span><span class="lvl">${esc(M.crumb.level ?? "Container")}</span></div>`
  : "";

const html = `<!doctype html><html><head><meta charset="utf-8"><style>
@font-face{font-family:Plex;font-weight:400;src:url(data:font/woff2;base64,${font("ibm-plex-sans", 400)})}
@font-face{font-family:Plex;font-weight:500;src:url(data:font/woff2;base64,${font("ibm-plex-sans", 500)})}
@font-face{font-family:Plex;font-weight:600;src:url(data:font/woff2;base64,${font("ibm-plex-sans", 600)})}
@font-face{font-family:PlexMono;font-weight:400;src:url(data:font/woff2;base64,${font("ibm-plex-mono", 400)})}
:root{
  --canvas:#1c1d1e; --dots:#2a2b2d;
  --system:#222324; --system-line:#38393c;
  --area:#27282a; --area-line:#3a3b3e; --ext-group:#2c2d2f;
  --obj:#141516; --obj-line:#45474b; --ext:#3a3b3e; --ext-line:#55575b;
  --text:#f2f2f2; --desc:#c4c6ca; --meta:#9b9ea3; --ext-meta:#c0c2c6;
  --line:#85878b; --accent:${M.accent ?? "#3fd0b4"};
  --lbl:#2b2c2e; --lbl-line:#4a4c50;
}
*{box-sizing:border-box;margin:0}
html,body{width:${W}px;height:${H}px;background:var(--canvas)}
body{position:relative;overflow:hidden;font-family:Plex;color:var(--text);-webkit-font-smoothing:antialiased;
  background-image:radial-gradient(circle,var(--dots) 1.1px,transparent 1.3px);background-size:24px 24px;background-position:12px 12px}
.mono{font-family:PlexMono;font-size:11px;color:var(--meta);white-space:nowrap}
svg{display:block}
.crumb{position:absolute;left:24px;top:24px;height:40px;display:flex;align-items:center;gap:12px;padding:0 14px;
  background:var(--obj);border:1px solid var(--obj-line);border-radius:8px;font-size:13px;font-weight:500}
.crumb .sep{width:1px;height:20px;background:var(--obj-line)}
.crumb .ci{width:16px;height:16px}
.crumb .lvl{font-family:PlexMono;font-size:11px;color:var(--meta);padding:2px 7px;border:1px solid var(--obj-line);border-radius:4px}
.grp{position:absolute;border-radius:10px;border:1px solid}
.grp.system{background:var(--system);border-color:var(--system-line)}
.grp.area{background:var(--area);border-color:var(--area-line);border-radius:8px}
.grp.external{background:var(--ext-group);border-color:var(--system-line)}
.ghead{position:absolute;left:14px;top:12px;display:flex;align-items:center;gap:7px;font-size:12.5px;font-weight:500;color:#d6d8dc}
.gi{width:15px;height:15px}
.gfoot{position:absolute;left:0;right:0;bottom:12px;text-align:center}
.gft{font-size:12.5px;font-weight:500;color:var(--desc);margin-bottom:3px}
svg.wires{position:absolute;inset:0;overflow:visible}
.ln{fill:none;stroke:var(--line);stroke-width:1.4}
.ln.dashed{stroke-dasharray:5 4}
.ln.accent{stroke:var(--accent);stroke-width:2.2}
.dot{fill:var(--line)} .dot.accent{fill:var(--accent)}
.obj{position:absolute;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:5px;
  background:var(--obj);border:1px solid var(--obj-line);border-radius:7px;padding:10px 12px;text-align:center}
.obj.external{background:var(--ext);border-color:var(--ext-line)}
.obj.external .mono{color:var(--ext-meta)} .obj.external .desc{color:#d9dbde}
.obj.store{background:none;border:none;z-index:0;padding-top:20px}
.cyl{position:absolute;inset:0;z-index:-1}
.cyl path{fill:var(--obj);stroke:var(--obj-line);stroke-width:1}
.cyl path.cap{fill:none}
.head{position:relative;width:100%;display:flex;justify-content:center}
.oi{position:absolute;left:4px;top:50%;width:22px;height:22px;transform:translateY(-50%)}
.name{font-size:16.5px;font-weight:600;line-height:1.2;padding:0 30px}
.desc{font-size:12.5px;line-height:1.35;color:var(--desc)}
.actor-ico{position:absolute;width:36px;height:36px;padding:8px;background:var(--obj);border:1px solid var(--obj-line);border-radius:8px}
.lbl{position:absolute;transform:translate(-50%,-50%);background:var(--lbl);border:1px solid var(--lbl-line);border-radius:5px;
  padding:4px 8px;font-size:11.5px;line-height:1.3;color:#e4e5e7;text-align:center;white-space:nowrap}
.lbl .mono{font-size:10.5px;color:#a9acb1}
.lbl.accent{border-color:var(--accent);color:#fff;font-weight:500}
</style></head><body>
${crumb}
${M.groups.map(groupHtml).join("")}
<svg class="wires" width="${W}" height="${H}"><defs>
  <marker id="arr-base" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="9" markerHeight="9" markerUnits="userSpaceOnUse" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="var(--line)"/></marker>
  <marker id="arr-accent" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="11" markerHeight="11" markerUnits="userSpaceOnUse" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="var(--accent)"/></marker>
</defs>${paths}</svg>
${M.objects.map(objHtml).join("")}
${labels}
</body></html>`;

writeFileSync(out.replace(/\.png$/, ".html"), html);

// Chromium: CHROME_PATH, else the cloud workspace's Playwright build, else macOS Chrome.
function chromePath() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const root = "/opt/pw-browsers";
  if (existsSync(root)) {
    const d = readdirSync(root).find(n => /^chromium-\d+$/.test(n));
    if (d) return `${root}/${d}/chrome-linux/chrome`;
  }
  return "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
}
const browser = await chromium.launch({ executablePath: chromePath() });
const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 2 });
await page.setContent(html);
await page.evaluate(() => document.fonts.ready);
await page.screenshot({ path: out });
await browser.close();
console.log(`wrote ${out} (${W * 2}x${H * 2})`);
