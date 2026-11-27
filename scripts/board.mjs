#!/usr/bin/env node
// Quick look at a project's boards as a kanban. Not part of the product.
// Usage: node scripts/board.mjs <project>   (uses your sharedthink login; writes an HTML file and opens it)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";

const project = process.argv[2];
if (!project) { console.error("usage: node scripts/board.mjs <project>"); process.exit(1); }
const home = process.env.SHAREDTHINK_HOME || path.join(os.homedir(), ".sharedthink");
const cfg = JSON.parse(fs.readFileSync(path.join(home, "config.json"), "utf8"));
const url = (process.env.SHAREDTHINK_URL || cfg.url || "").replace(/\/+$/, "");
let parsed;
try { parsed = new URL(url); } catch {}
if (!parsed || (parsed.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname))) {
  console.error(`server URL must start with https:// (${url || "not set"})`);
  process.exit(1);
}
// The saved login for this server only (older configs kept one login at the top level).
const token = process.env.SHAREDTHINK_TOKEN || cfg.servers?.[url]?.token || (cfg.token && cfg.url?.replace(/\/+$/, "") === url ? cfg.token : null);
if (!token) { console.error(`not logged in to ${url || "any server"}: run 'sharedthink login --url <server>'`); process.exit(1); }
const api = async (op, body) => {
  const r = await fetch(`${url}/api/${op}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ project, ...body }),
  });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error?.message ?? r.status);
  return j;
};

const esc = (s = "") => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const ago = (ms) => {
  const m = Math.round((Date.now() - ms) / 60000);
  return m < 60 ? `${m}m` : m < 2880 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`;
};

const boards = await api("boards", {});
let html = "";
for (const b of boards) {
  let cols = "";
  for (const col of b.columns) {
    const { cards } = await api("read", { board: b.name, column: col });
    const full = await Promise.all(cards.map((c) => api("read", { id: c.id }).then((r) => r.cards[0])));
    const items = full
      .map(
        (c) => `<details class="card${b.done.includes(col) ? " done" : ""}">
  <summary><span class="t">${esc(c.title)}</span>
  <span class="m"><span class="av">${esc(c.by.slice(0, 2))}</span>${esc(c.by.split("@")[0])} · ${ago(c.updatedAt)}${c.count > 1 ? ` <span class="pill">+${c.count - 1}</span>` : ""}${c.about ? ` <span class="pill">${esc(c.about)}</span>` : ""}${c.thread.length ? ` <span class="pill">💬 ${c.thread.length}</span>` : ""}</span></summary>
  ${c.body ? `<p>${esc(c.body).replace(/\n/g, "<br>")}</p>` : ""}${c.source ? `<p class="src">source: ${esc(c.source)}</p>` : ""}
  ${c.thread.map((x) => `<p class="cm"><b>${esc(x.by.split("@")[0])}:</b> ${esc(x.text)}</p>`).join("")}
</details>`,
      )
      .join("");
    const kind = b.done.includes(col) ? (col === b.done[0] ? "ok" : "no") : col === b.columns[0] ? "" : "mid";
    cols += `<div class="col ${kind}"><h3>${esc(col)} <span>${full.length}</span></h3>${items || '<p class="empty">empty</p>'}</div>`;
  }
  html += `<section><div class="bh"><h2>${esc(b.name)}</h2></div><p class="about">${esc(b.about)}</p><div class="cols">${cols}</div></section>`;
}

const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(project)} boards</title>
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet">
<style>
:root{--bg:#f4f3ef;--fg:#1c1b19;--mute:#86837b;--card:#fff;--line:#e6e3dc;--col:#ebe9e3;--accent:#d9622b;--open:#3b82f6;--mid:#a855f7;--done:#16a34a;--no:#9ca3af}
@media(prefers-color-scheme:dark){:root{--bg:#121211;--fg:#eeece6;--mute:#8f8c84;--card:#1d1c1a;--line:#2c2b28;--col:#181816}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:14px/1.5 Inter,system-ui,sans-serif}
header{padding:28px 32px 20px;border-bottom:1px solid var(--line);display:flex;align-items:baseline;gap:14px;flex-wrap:wrap}
header h1{font-size:22px;font-weight:700;margin:0;letter-spacing:-.02em}
header .dot{width:10px;height:10px;border-radius:50%;background:var(--accent);display:inline-block;margin-right:8px}
header p{margin:0;color:var(--mute);font-size:13px}
main{padding:24px 32px 48px}
section{margin-bottom:40px}
.bh{display:flex;align-items:center;gap:10px}
h2{font-size:17px;font-weight:600;margin:0;text-transform:capitalize}
.tag{font-size:11px;font-weight:500;padding:2px 8px;border-radius:99px;background:var(--col);color:var(--mute)}
.about{color:var(--mute);font-size:12.5px;max-width:820px;margin:6px 0 14px}
.cols{display:flex;gap:14px;overflow-x:auto;padding-bottom:4px}
.col{flex:1 0 240px;max-width:360px;background:var(--col);border-radius:14px;padding:12px;border-top:3px solid var(--open)}
.col.mid{border-top-color:var(--mid)}.col.ok{border-top-color:var(--done)}.col.no{border-top-color:var(--no)}
h3{font-size:11.5px;font-weight:600;text-transform:uppercase;letter-spacing:.06em;margin:2px 4px 10px;color:var(--mute);display:flex;justify-content:space-between}
h3 span{background:var(--card);border-radius:99px;padding:0 8px;color:var(--fg)}
.card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:10px 12px;margin-bottom:10px;box-shadow:0 1px 2px rgba(0,0,0,.04);transition:transform .12s,box-shadow .12s}
.card:hover{transform:translateY(-1px);box-shadow:0 4px 14px rgba(0,0,0,.08)}
.card[open]{box-shadow:0 6px 20px rgba(0,0,0,.1)}
summary{cursor:pointer;list-style:none}summary::-webkit-details-marker{display:none}
.t{display:block;font-weight:500;margin-bottom:8px}
.m{display:flex;align-items:center;gap:6px;color:var(--mute);font-size:12px;flex-wrap:wrap}
.av{width:20px;height:20px;border-radius:50%;background:var(--accent);color:#fff;font-size:10px;font-weight:600;display:inline-flex;align-items:center;justify-content:center;text-transform:uppercase}
.pill{background:var(--col);border-radius:99px;padding:0 7px}
.card p{margin:10px 0 0;font-size:13px;word-break:break-word}
.src{color:var(--mute);font-size:12px}
.cm{background:var(--col);border-radius:8px;padding:6px 10px}
.empty{color:var(--mute);font-size:12px;margin:4px;font-style:italic}
</style></head><body>
<header><h1><span class="dot"></span>${esc(project)}</h1><p>sharedthink boards · updated ${new Date().toLocaleString()} · click a card to open it</p></header>
<main>${html}</main></body></html>`;

const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "sharedthink-board-")), "board.html"); // a private folder of its own
fs.writeFileSync(out, page, { mode: 0o600 });
console.log(out);
execFile(process.platform === "darwin" ? "open" : process.platform === "win32" ? "explorer" : "xdg-open", [out]);
