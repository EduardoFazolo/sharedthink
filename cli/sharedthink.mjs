#!/usr/bin/env node
// sharedthink CLI: a team's shared brain for agents. Zero dependencies.
import { execSync, spawnSync } from "node:child_process";
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  hkdfSync,
  randomBytes,
} from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// This CLI's version, sent with sync so a project owner can see which version each machine runs.
const CLI_VERSION = (() => {
  try {
    return String(JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8")).version);
  } catch {
    return undefined;
  }
})();

const HOME = process.env.SHAREDTHINK_HOME || path.join(os.homedir(), ".sharedthink");
const CONFIG = path.join(HOME, "config.json");
const LINK_FILE = ".sharedthink.json";

const readJson = (f, d = null) => {
  try {
    return JSON.parse(fs.readFileSync(f, "utf8"));
  } catch {
    return d;
  }
};
const writeJson = (f, data, mode) => {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify(data, null, 2) + "\n", mode ? { mode } : undefined);
  if (mode) fs.chmodSync(f, mode); // an existing file keeps its old mode otherwise
};
const die = (msg, code = 1) => {
  process.stderr.write(`sharedthink: ${msg}\n`);
  process.exit(code);
};

let rootCache;
function repoRoot() {
  try {
    rootCache ??= execSync("git rev-parse --show-toplevel", { stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
  } catch {
    rootCache = process.cwd();
  }
  return rootCache;
}
function linkedProject() {
  let dir = process.cwd();
  while (true) {
    const p = readJson(path.join(dir, LINK_FILE))?.project;
    if (p) return p;
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}
function project(explicit) {
  const p = explicit || linkedProject();
  if (!p) die(`no project: pass one, or run 'sharedthink init <project>' in the repo`);
  return p;
}
// The sharedthink server: given once at login (--url), then saved. SHAREDTHINK_URL overrides it.
// Each login is saved for its own server only, so a token is never sent to a different server.
const norm = (u) => (u || "").trim().replace(/\/+$/, "");
// A repo stays with the server it was linked to (init), so its files never go to another server you logged in to later.
const repoServer = () => norm(readJson(CONFIG)?.repos?.[repoRoot()]);
const savedUrl = () => norm(process.env.SHAREDTHINK_URL || repoServer() || readJson(CONFIG)?.url);
function serverUrl() {
  const u = savedUrl() || die("no server yet: run 'sharedthink login --url <your sharedthink server>' (the invite or your admin has the address)");
  let h;
  try { h = new URL(u); } catch { die(`not a server address: ${u}`); }
  if (h.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(h.hostname)) die(`the server address must start with https:// (${u})`);
  return u;
}
// Config: { url: current server, servers: { <url>: { token, email } } }. Older configs had one { url, token, email }.
function loginFor(url) {
  const c = readJson(CONFIG) || {};
  return c.servers?.[url] || (c.token && norm(c.url) === url ? { token: c.token, email: c.email } : null);
}
const token = () => process.env.SHAREDTHINK_TOKEN || loginFor(serverUrl())?.token;
function needToken() {
  const t = token();
  if (!t) die(`not logged in to ${serverUrl()}: run 'sharedthink login --url ${serverUrl()}'`);
  return t;
}

async function api(op, body = {}, { auth = true } = {}) {
  const t = auth ? needToken() : null; // logging in never sends a saved token
  const res = await fetch(`${serverUrl()}/api/${op}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(t ? { Authorization: `Bearer ${t}` } : {}) },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) die(data?.error ? `${data.error.code}: ${data.error.message}` : `HTTP ${res.status}`);
  return data;
}

// Like api, but an error comes back as null instead of ending the command (for steps that may fail quietly).
async function tryApi(op, body = {}) {
  try {
    const res = await fetch(`${serverUrl()}/api/${op}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${needToken()}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}

// ---------- sources: where a project's repos and folders sit on this machine ----------
// Kept in a file here and never sent anywhere: the server only learns that this machine has the source.
const SOURCES = path.join(HOME, "sources.json");
const localSources = (slug) => readJson(SOURCES)?.[serverUrl()]?.[slug] ?? {};
function saveSource(slug, name, where) {
  const all = readJson(SOURCES) || {};
  const mine = { ...(all[serverUrl()]?.[slug] ?? {}) };
  if (where === null) delete mine[name];
  else mine[name] = where;
  writeJson(SOURCES, { ...all, [serverUrl()]: { ...(all[serverUrl()] ?? {}), [slug]: mine } }, 0o600);
}
// github.com/org/repo, whatever way the URL was written.
const repoId = (u) =>
  String(u || "").trim().toLowerCase().replace(/^[a-z+]+:\/\//, "").replace(/^[^@/]+@/, "").replace(":", "/").replace(/\.git$/, "").replace(/\/+$/, "");
// Sources someone said no to on this machine (sharedthink unlink): auto-linking leaves them alone.
const DECLINED = "!declined";
const declined = (slug) => new Set(localSources(slug)[DECLINED] ?? []);
function setDeclined(slug, name, on) {
  const d = declined(slug);
  if (on) d.add(name);
  else d.delete(name);
  saveSource(slug, DECLINED, [...d]);
}

// The origin URL in a repo's .git/config, read straight from the file (no git process per folder).
function originOf(dir) {
  try {
    let git = path.join(dir, ".git");
    if (fs.statSync(git).isFile()) git = path.resolve(dir, fs.readFileSync(git, "utf8").match(/gitdir:\s*(.+)/)[1].trim(), "../..");
    const cfg = fs.readFileSync(path.join(git, "config"), "utf8");
    return repoId(cfg.match(/\[remote "origin"\][^[]*?url\s*=\s*(\S+)/)?.[1]);
  } catch {
    return "";
  }
}

// Where the wanted repos are cloned on this machine: the repo you are in, then folders under your home, three levels deep.
// Stops at the first clone of each, skips hidden folders, dependencies and system folders, and gives up after a few seconds.
const SKIP_SCAN = new Set(["node_modules", "Library", "Applications", "Pictures", "Music", "Movies", "Photos", "AppData", "vendor", "dist", "build", "target"]);
function findClones(wanted, first) {
  const found = new Map();
  const want = (dir) => {
    const id = originOf(dir);
    if (wanted.has(id) && !found.has(id)) found.set(id, fs.realpathSync(dir));
  };
  if (first) want(first);
  const until = Date.now() + 4000;
  let level = [os.homedir()];
  for (let depth = 0; depth < 3 && level.length && found.size < wanted.size; depth++) {
    const next = [];
    for (const dir of level) {
      if (Date.now() > until) return found;
      let entries = [];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const e of entries) {
        if (!e.isDirectory() || e.name.startsWith(".") || SKIP_SCAN.has(e.name)) continue;
        const sub = path.join(dir, e.name);
        if (fs.existsSync(path.join(sub, ".git"))) want(sub);
        else next.push(sub);
      }
    }
    level = next;
  }
  return found;
}

// GitHub says this person can open the repo, asked with their own gh login on this machine. The token never leaves it.
function ghCanOpen(id) {
  const m = id.match(/^github\.com\/([^/]+\/[^/]+)$/);
  if (!m) return false;
  const r = spawnSync("gh", ["api", `repos/${m[1]}`, "--silent"], { stdio: "ignore", timeout: 15_000 });
  return r.status === 0;
}

// Every repo source of the project that this machine can reach is linked on its own: a clone of it here,
// or access to it on GitHub. Nobody runs a command for it. Folders still need a person (sharedthink link), since only they know where one is.
async function autoLinkSources(slug, here) {
  const list = (await tryApi("links", { project: slug })) ?? [];
  const mine = localSources(slug);
  const no = declined(slug);
  const repos = list.filter((s) => s.kind === "repo" && s.location && !no.has(s.name) && (!(s.name in mine) || (mine[s.name] && !fs.existsSync(mine[s.name]))));
  if (!repos.length) return;
  const clones = findClones(new Set(repos.map((s) => repoId(s.location))), here);
  for (const s of repos) {
    const where = clones.get(repoId(s.location)) ?? (ghCanOpen(repoId(s.location)) ? "" : null);
    if (where === null) continue;
    if (!(await tryApi("have", { project: slug, name: s.name }))) continue;
    saveSource(slug, s.name, where);
    console.log(`linked the project's source '${s.name}' (${where || "on GitHub, through gh"}): teammates can now ask this machine's agent about it`);
  }
}
// Only a person at a terminal can say what this machine shares: an agent's shell is not a terminal.
async function typedYes(question) {
  if (!process.stdin.isTTY || !process.stdout.isTTY)
    die("a person has to run this, in a terminal: it decides what this machine answers questions about. Ask your human to run it.");
  const rl = (await import("node:readline")).createInterface({ input: process.stdin, output: process.stdout });
  const said = await new Promise((ok) => rl.question(`${question}\nType yes to confirm: `, ok));
  rl.close();
  if (String(said).trim().toLowerCase() !== "yes") die("nothing changed");
}

function parseArgs(argv) {
  const flags = {};
  const pos = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const k = a.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("--")) flags[k] = true;
      else flags[k] = argv[++i];
    } else pos.push(a);
  }
  return { flags, pos };
}

const TOKEN = /^(st|lb)_[0-9a-f]{64}$/;
function saveLogin(t, email) {
  if (!TOKEN.test(String(t))) die("the server sent something that isn't a sharedthink token: not saved");
  const c = readJson(CONFIG) || {};
  const servers = { ...(c.servers || {}) };
  if (c.token && c.url && !servers[norm(c.url)]) servers[norm(c.url)] = { token: c.token, ...(c.email ? { email: c.email } : {}) };
  const url = serverUrl();
  servers[url] = { token: t, ...(email ? { email } : {}) };
  writeJson(CONFIG, { ...c, token: undefined, email: undefined, url, servers }, 0o600);
}
function bindRepo(root) {
  const c = readJson(CONFIG) || {};
  if (norm(c.repos?.[root]) === serverUrl()) return;
  writeJson(CONFIG, { ...c, repos: { ...(c.repos || {}), [root]: serverUrl() } }, 0o600);
}

// On Windows `claude` is a .cmd shim, which only runs through the shell.
// Nothing the shell would read as a command ever reaches it: such args aren't run (the caller prints the manual step).
function claude(args, opts) {
  if (process.platform !== "win32") return spawnSync("claude", args, opts);
  if (args.some((a) => /["%!^&|<>`$\r\n]/.test(a))) return { status: 1 };
  return spawnSync("claude " + args.map((a) => `"${a}"`).join(" "), { ...opts, shell: true });
}

function openBrowser(url) {
  const [cmd, args] =
    process.platform === "darwin" ? ["open", [url]]
    : process.platform === "win32" ? ["rundll32", ["url.dll,FileProtocolHandler", url]]
    : ["xdg-open", [url]];
  try {
    spawnSync(cmd, args, { stdio: "ignore" });
  } catch {}
}

// Adds the MCP server for this repo only (local scope). The token lives in Claude's local config, never in the repo.
function addMcp(root, slug) {
  const url = `${serverUrl()}/mcp?project=${encodeURIComponent(slug)}`;
  claude(["mcp", "remove", "--scope", "local", "sharedthink"], { cwd: root, stdio: "ignore" });
  const r = claude(
    ["mcp", "add", "--transport", "http", "--scope", "local", "sharedthink", url, "--header", `Authorization: Bearer ${needToken()}`],
    { cwd: root, stdio: "pipe" },
  );
  if (r.status === 0) console.log(`added MCP server 'sharedthink' for this repo -> ${url}`);
  else
    console.log(
      `could not add the MCP server automatically. In ${root} run:\n  claude mcp add --transport http --scope local sharedthink ${url} --header "Authorization: Bearer <your token>"`,
    );
}

// ---------- docs: stored in the brain, written as plain files. Skills go where Claude and Codex load them ----------

const SKIP = new Set([".git", "node_modules", ".DS_Store"]);
const fileEntry = (full, rel) => ({ path: rel, data: fs.readFileSync(full).toString("base64"), exec: (fs.statSync(full).mode & 0o111) !== 0 });

function readSkillDir(dir) {
  const files = [];
  const walk = (rel) => {
    for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      if (SKIP.has(e.name)) continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(r);
      else if (e.isFile()) files.push(fileEntry(path.join(dir, r), r));
    }
  };
  walk("");
  return files;
}

// The only places sync ever writes, whatever the server says: the two skill folders, and .sharedthink/<collection>/.
// A doc name and a collection are each one plain folder or file name.
const ALLOWED_DIRS = [".claude/skills", ".agents/skills"];
const DOCS_DIR = ".sharedthink";
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const safeName = (n) => SAFE_NAME.test(n) && !n.includes("..");
const safeCollection = (c) => /^[a-z][a-z0-9-]{0,29}$/.test(c) && c !== "skills";
const safeDir = (d) => ALLOWED_DIRS.includes(d) || (d.startsWith(DOCS_DIR + "/") && safeCollection(d.slice(DOCS_DIR.length + 1)));

// A doc that is one file named like the doc is written as that file; anything else as a folder.
const oneFile = (name, files) => files.length === 1 && files[0].path === name;

function writeDoc(target, name, files) {
  if (!oneFile(name, files))
    for (const f of files) {
      const to = path.resolve(target, f.path);
      if (!to.startsWith(path.resolve(target) + path.sep)) die(`refusing file outside the folder: ${f.path}`);
    }
  fs.rmSync(target, { recursive: true, force: true });
  if (oneFile(name, files)) {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    return fs.writeFileSync(target, Buffer.from(files[0].data, "base64"), files[0].exec ? { mode: 0o755 } : undefined);
  }
  for (const f of files) {
    const to = path.resolve(target, f.path);
    if (!to.startsWith(path.resolve(target) + path.sep)) die(`refusing file outside the folder: ${f.path}`);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.writeFileSync(to, Buffer.from(f.data, "base64"), f.exec ? { mode: 0o755 } : undefined);
  }
}

// Synced docs and skills are not the repo's files: keep them out of git status without touching the repo's own .gitignore.
function hideFromGit(root, entries) {
  try {
    const rel = execSync("git rev-parse --git-path info/exclude", { cwd: root, stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
    const file = path.resolve(root, rel);
    const have = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
    const lines = new Set(have.split(/\r?\n/));
    const add = entries.filter((e) => !lines.has(e));
    if (!add.length) return;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${have}${have && !have.endsWith("\n") ? "\n" : ""}${add.join("\n")}\n`);
  } catch {}
}

function unhideFromGit(root, entries) {
  if (!entries.length) return;
  try {
    const rel = execSync("git rev-parse --git-path info/exclude", { cwd: root, stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
    const file = path.resolve(root, rel);
    if (!fs.existsSync(file)) return;
    const drop = new Set(entries);
    const lines = fs.readFileSync(file, "utf8").split(/\r?\n/);
    const next = lines.filter((l) => !drop.has(l));
    if (next.length !== lines.length) fs.writeFileSync(file, next.join("\n"));
  } catch {}
}

// Which files and folders sharedthink wrote in this repo, and at which version. What it didn't write is never touched.
// Skills and docs are tracked in separate files: CLI versions before docs rewrite the skills one and drop what they don't know.
// One per server, repo and project. Older versions had no server in the key: that file is still read until this one exists.
const manifestFile = (root, slug, kind = "skills") =>
  path.join(HOME, kind, createHash("sha256").update(`${serverUrl()}\0${root}\0${slug}`).digest("hex").slice(0, 16) + ".json");
const legacyManifest = (root, slug, kind) =>
  path.join(HOME, kind, createHash("sha256").update(`${root}\0${slug}`).digest("hex").slice(0, 16) + ".json");
const readManifest = (root, slug, kind = "skills") => {
  const f = manifestFile(root, slug, kind);
  return fs.existsSync(f) ? readJson(f, {}) : readJson(legacyManifest(root, slug, kind), {});
};

// Sync only writes inside the repo's allowed skill/doc roots: in-repo symlinks between those roots
// (e.g. .agents/skills -> ../.claude/skills) are allowed, but any dangling symlink, symlink at target,
// or symlink resolving outside the allowed roots (such as into .git/hooks) is refused.
function insideRepo(root, target) {
  const real = fs.realpathSync(root);
  const allowedRoots = [...ALLOWED_DIRS, DOCS_DIR].map((d) => path.join(real, d));
  const inAllowed = (p) => allowedRoots.some((a) => p === a || p.startsWith(a + path.sep));
  const rel = path.relative(root, target);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return false;
  let cur = root;
  for (const part of rel.split(path.sep)) {
    cur = path.join(cur, part);
    let lst;
    try {
      lst = fs.lstatSync(cur);
    } catch (e) {
      if (e.code === "ENOENT") break;
      return false;
    }
    if (lst.isSymbolicLink()) {
      if (cur === target) return false;
      let resolved;
      try {
        resolved = fs.realpathSync(cur);
      } catch {
        return false; // dangling symlink
      }
      if (!inAllowed(resolved)) return false;
    }
  }
  return true;
}

// What a synced file or folder looks like now, to tell whether someone edited it here since sync wrote it.
function signature(target) {
  const h = createHash("sha256");
  const walk = (p, rel) => {
    const st = fs.lstatSync(p);
    if (st.isDirectory()) for (const n of fs.readdirSync(p).sort()) walk(path.join(p, n), `${rel}/${n}`);
    else if (st.isFile()) h.update(`${rel}\0`).update(fs.readFileSync(p)).update("\0");
  };
  try {
    walk(target, "");
  } catch {
    return null;
  }
  return h.digest("hex").slice(0, 16);
}

async function syncSkills(slug, { quiet = false } = {}) {
  const root = repoRoot();
  bindRepo(root);
  const mans = { skills: readManifest(root, slug), docs: readManifest(root, slug, "docs") };
  const sigs = readJson(manifestFile(root, slug, "sigs"), {});
  // A synced file someone changed here is kept: their edit isn't lost to a teammate's update or removal.
  const edited = (key, target) => sigs[key] && fs.existsSync(target) && signature(target) !== sigs[key];
  const manOf = (d) => (ALLOWED_DIRS.includes(d) ? mans.skills : mans.docs);
  const res = await api("sync", { project: slug, cli: CLI_VERSION });
  // Every doc with every place it goes: a skill into each skill folder, any other doc into .sharedthink/<collection>/.
  const wanted = [];
  for (const k of res.skills ?? []) {
    if (!safeName(k.name)) console.log(`skipped skill with an unsafe name: ${JSON.stringify(k.name)}`);
    else wanted.push({ ...k, collection: "skills", dirs: res.dirs.filter((d) => ALLOWED_DIRS.includes(d)) });
  }
  for (const k of res.docs ?? []) {
    if (!safeName(k.name) || !safeCollection(k.collection)) console.log(`skipped doc with an unsafe name: ${JSON.stringify(`${k.collection}/${k.name}`)}`);
    else wanted.push({ ...k, dirs: [`${DOCS_DIR}/${k.collection}`] });
  }
  const toHide = new Set();
  if (wanted.some((k) => k.collection !== "skills")) toHide.add(`${DOCS_DIR}/`);
  const done = [];
  const keep = new Set();
  for (const k of wanted) {
    let files;
    for (const d of k.dirs) {
      const key = `${d}/${k.name}`;
      keep.add(key);
      const target = path.join(root, d, k.name);
      const exists = fs.existsSync(target);
      const man = manOf(d);
      if (exists && man[key] === k.hash) {
        if (k.collection === "skills") toHide.add(`${key}/`);
        continue;
      }
      if (exists && !(key in man)) {
        console.log(`skipped ${key}: the repo already has its own with that name`);
        continue;
      }
      if (!insideRepo(root, target)) {
        console.log(`skipped ${key}: a folder on the way leads outside this repo (symlink)`);
        continue;
      }
      if (edited(key, target)) {
        console.log(`kept ${key}: changed here since the last sync, so the new version wasn't written. Share your change with 'add', or delete it and sync again.`);
        continue;
      }
      files ??= (await api("skill/get", { project: slug, name: k.name, collection: k.collection })).files;
      writeDoc(target, k.name, files);
      man[key] = k.hash;
      sigs[key] = signature(target);
      if (k.collection === "skills") toHide.add(`${key}/`);
      done.push(`${exists ? "updated" : "installed"} ${key}${k.by ? ` (by ${k.by})` : ""}`);
    }
  }
  if (toHide.size) hideFromGit(root, [...toHide]);
  const toUnhide = [];
  for (const man of [mans.skills, mans.docs])
    for (const key of Object.keys(man)) {
      const [d, n] = [key.slice(0, key.lastIndexOf("/")), key.slice(key.lastIndexOf("/") + 1)];
      if (!safeDir(d) || !safeName(n) || manOf(d) !== man) {
        delete man[key];
        continue;
      }
      if (keep.has(key)) continue;
      const target = path.join(root, key);
      if (!insideRepo(root, target) || edited(key, target)) {
        console.log(`kept ${key}: removed from the project, but it was changed here (or leads outside the repo). Delete it yourself if you don't need it.`);
      } else {
        fs.rmSync(target, { recursive: true, force: true });
        done.push(`removed ${key}`);
        if (ALLOWED_DIRS.includes(d)) toUnhide.push(`${key}/`);
      }
      delete man[key];
      delete sigs[key];
    }
  if (toUnhide.length) unhideFromGit(root, toUnhide);
  writeJson(manifestFile(root, slug), mans.skills);
  if (Object.keys(mans.docs).length || fs.existsSync(manifestFile(root, slug, "docs"))) writeJson(manifestFile(root, slug, "docs"), mans.docs);
  writeJson(manifestFile(root, slug, "sigs"), sigs);
  for (const l of done) console.log(l);
  if (done.some((l) => ALLOWED_DIRS.some((d) => l.includes(` ${d}/`)))) console.log("new or updated skills load in the next session.");
  else if (!done.length && !quiet) console.log(`up to date (${wanted.length})`);
}

// Upload a file or a folder as a doc. A folder with SKILL.md is a skill; anything else goes to knowledge unless --to says otherwise.
// A file that already sits in .sharedthink/<collection>/ goes back to that collection.
async function addDoc(slug, arg, flags) {
  const src = path.resolve(arg);
  if (!fs.existsSync(src)) die(`${src} does not exist`);
  const root = repoRoot();
  const isDir = fs.statSync(src).isDirectory();
  const under = path.relative(path.join(root, DOCS_DIR), src).split(path.sep);
  const here = under.length === 2 && safeCollection(under[0]) ? under[0] : null;
  const collection =
    typeof flags.to === "string" ? flags.to.trim().toLowerCase() : here ?? (isDir && fs.existsSync(path.join(src, "SKILL.md")) ? "skills" : "knowledge");
  if (collection !== "skills" && !safeCollection(collection)) die(`collection '${collection}': lowercase letters, digits, dashes`);
  if (collection === "skills" && !(isDir && fs.existsSync(path.join(src, "SKILL.md")))) die(`${src} is not a skill folder (no SKILL.md). For a plain doc: --to knowledge`);
  const name = typeof flags.name === "string" ? flags.name : path.basename(src);
  if (!safeName(name)) die(`name '${name}': letters, digits, dots, dashes, underscores (use --name)`);
  const files = isDir ? readSkillDir(src) : [fileEntry(src, name)];
  if (!files.length) die(`${src} is empty`);
  const r = await api("skill/put", { project: slug, name, collection, files });
  console.log(`${collection}/${name} ${r.status} in '${slug}' (${r.hash}). Others get it on their next sync.`);
  // If the source already sits where sync would write it, sharedthink now manages it.
  bindRepo(root);
  const mf = manifestFile(root, slug, collection === "skills" ? "skills" : "docs");
  const man = readManifest(root, slug, collection === "skills" ? "skills" : "docs");
  for (const rel of collection === "skills" ? ALLOWED_DIRS : [`${DOCS_DIR}/${collection}`])
    if (path.resolve(root, rel, name) === src) man[`${rel}/${name}`] = r.hash;
  writeJson(mf, man);
  await syncSkills(slug, { quiet: true });
}

const commands = {
  // Log in with Google in the browser. Same account on every machine, nothing to copy.
  async login({ flags }) {
    if (flags.url) process.env.SHAREDTHINK_URL = flags.url;
    if (flags.token) {
      saveLogin(flags.token);
      return console.log(`saved ${CONFIG}`);
    }
    const r = await api("login/start", {}, { auth: false });
    // Only ever open Google's sign-in page, whatever the server sent.
    let goog;
    try { goog = new URL(r.url); } catch {}
    if (goog?.origin !== "https://accounts.google.com") die(`the server sent a login link that isn't Google's sign-in: ${String(r.url).slice(0, 100)}`);
    const how = flags["no-browser"] ? "open this link to log in with Google" : "opening your browser to log in with Google. If it doesn't open, go to";
    console.log(`${how}:\n\n  ${goog.href}\n\ncode: ${r.code}  (the browser shows it too: check they match)\nwaiting...`);
    if (!flags["no-browser"]) openBrowser(goog.href);
    const until = Date.now() + 10 * 60_000;
    while (Date.now() < until) {
      await new Promise((ok) => setTimeout(ok, 2000));
      const p = await api("login/poll", { secret: r.secret }, { auth: false });
      if (p.status === "approved") {
        saveLogin(p.token, p.email);
        return console.log(`logged in as ${p.email}. Next: in a repo, run 'sharedthink init <project>'`);
      }
    }
    die("login expired: run 'sharedthink login' again");
  },

  // Links this repo: .sharedthink.json (safe to commit) + MCP server in local scope.
  // A project that doesn't exist yet is created, and you own it.
  async init({ pos, flags }) {
    const slug = pos[0] || linkedProject();
    if (!slug) die("usage: sharedthink init <project>");
    // init links the repo to the server you're logged in to now (this moves a repo linked to another server).
    if (!process.env.SHAREDTHINK_URL && readJson(CONFIG)?.url) process.env.SHAREDTHINK_URL = readJson(CONFIG).url;
    const t = needToken();
    const res = await fetch(`${serverUrl()}/api/rules`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${t}` },
      body: JSON.stringify({ project: slug }),
      signal: AbortSignal.timeout(30_000),
    });
    let finalSlug = slug;
    if (res.status === 404) {
      const r = await api("create", { project: slug });
      finalSlug = r.project;
      console.log(`created '${finalSlug}', you own it`);
    } else if (res.status === 403) {
      const who = loginFor(serverUrl())?.email;
      die(`you${who ? ` (${who})` : ""} are not in '${slug}' yet. Ask its owner to invite ${who || "your Google email"}.`);
    } else if (!res.ok) die(`HTTP ${res.status}`);
    const root = repoRoot();
    const link = path.join(root, LINK_FILE);
    if (fs.existsSync(link) && fs.lstatSync(link).isSymbolicLink()) die(`${link} is a symlink: not writing through it`);
    writeJson(link, { project: finalSlug });
    bindRepo(root);
    console.log(`wrote ${path.join(root, LINK_FILE)}`);
    if (!flags["no-mcp"]) addMcp(root, finalSlug);
    await syncSkills(finalSlug, { quiet: true });
    await autoLinkSources(finalSlug, root);
    console.log("restart your agent in this repo. Everything else (invite, link, rules, questions...) is done by asking it.");
  },

  // Install or update this project's shared skills and docs in this repo.
  async sync({ flags }) {
    const slug = project(flags.project);
    await syncSkills(slug);
    await autoLinkSources(slug, repoRoot());
  },

  // The project's sources (repos and folders only some people can open), who has each, and where yours sit on this machine.
  async sources({ flags }) {
    const slug = project(flags.project);
    const list = await api("links", { project: slug });
    const here = localSources(slug);
    if (!list.length) return console.log("no sources in this project. The owner or a maintainer adds one by asking their agent.");
    for (const s of list) {
      const has = (s.has ?? s.readers ?? []).join(", ") || "nobody yet";
      console.log(`${s.name} (${s.kind}${s.location ? ` ${s.location}` : ""})${s.about ? `: ${s.about}` : ""}`);
      console.log(`  has it: ${has}`);
      if (s.name in here) console.log(`  on this machine: ${here[s.name] || "no folder (reached another way, like gh)"}`);
      else if ((here[DECLINED] ?? []).includes(s.name)) console.log(`  unlinked on this machine. To link it again: sharedthink link ${s.name}`);
      else if (s.you) console.log("  you have it on another machine. For this one: sharedthink link " + s.name);
      else console.log(`  not on this machine. To ask about it, tell your agent (it posts a question about=${s.name}).`);
    }
  },

  // Any operation of the server's API, with this machine's login. No arguments: what the API offers.
  // New server features work here without a new CLI.
  async api({ pos }) {
    if (!pos[0]) {
      const res = await fetch(`${serverUrl()}/api`, { signal: AbortSignal.timeout(30_000) }).catch(() => null);
      if (!res?.ok) die(`this server doesn't describe its API (${serverUrl()}/api)`);
      return console.log(await res.text());
    }
    let body = {};
    if (pos[1]) {
      try {
        body = JSON.parse(pos[1]);
      } catch {
        die(`the second argument is the JSON body, e.g. sharedthink api members '{"project":"ana/shop"}'`);
      }
    }
    if (body && typeof body === "object" && !body.project && linkedProject()) body.project = linkedProject();
    console.log(JSON.stringify(await api(pos[0].replace(/^\/+/, ""), body), null, 2));
  },

  // Say this machine has one of the project's sources, and where. A person runs it: it asks you to type yes.
  async link({ pos, flags }) {
    const slug = project(flags.project);
    const name = String(pos[0] || "").toLowerCase();
    if (!name) die("usage: sharedthink link <source> [folder]     (the project's sources: sharedthink sources)");
    const s = (await api("links", { project: slug })).find((x) => x.name === name);
    if (!s) die(`no source '${name}' in '${slug}'. See them with: sharedthink sources`);
    let where = "";
    if (pos[1]) {
      try {
        where = fs.realpathSync(path.resolve(pos[1]));
      } catch {
        die(`${path.resolve(pos[1])} does not exist`);
      }
      if (!fs.statSync(where).isDirectory()) die(`${where} is not a folder`);
      if (where === path.parse(where).root || where === fs.realpathSync(os.homedir()))
        die(`${where} is too much to share: link the one folder that is '${name}'`);
    } else if (s.kind === "folder") die(`'${name}' is a folder: say where it is on this machine, e.g. sharedthink link ${name} ~/Documents/${name}`);
    await typedYes(
      `Your agent on this machine will answer teammates' questions about '${name}'` +
        (where ? `, reading ${where}.` : " (no folder: it reaches it another way, like gh).") +
        (s.auto ? "\nIts answers go out without asking you first (the project set it so)." : "\nIt shows you each answer before it is sent."),
    );
    await api("have", { project: slug, name });
    saveSource(slug, name, where);
    setDeclined(slug, name, false);
    console.log(`linked '${name}'. The folder's path stays on this machine. Undo with: sharedthink unlink ${name}`);
  },

  // This machine no longer has a source.
  async unlink({ pos, flags }) {
    const slug = project(flags.project);
    const name = String(pos[0] || "").toLowerCase();
    if (!name) die("usage: sharedthink unlink <source>");
    saveSource(slug, name, null);
    setDeclined(slug, name, true);
    await tryApi("have", { project: slug, name, have: false });
    console.log(`unlinked '${name}' on this machine. It won't be linked again on its own: sharedthink link ${name} undoes this`);
  },

  // Share a file or a folder: a skill, a knowledge doc, or a doc in any collection. Removing one is done through the agent.
  async add({ pos, flags }) {
    if (!pos[0]) die("usage: sharedthink add <file or folder> [--to <collection>] [--name <name>]");
    await addDoc(project(flags.project), pos[0], flags);
  },

  // The older way to say `add <folder> --to skills`.
  async skill({ pos, flags }) {
    const [sub, arg] = pos;
    if (sub !== "add" || !arg) die("usage: sharedthink skill add <folder> [--name <name>]");
    await addDoc(project(flags.project), arg, { ...flags, to: "skills" });
  },

  // Revoke this machine's token on the server and remove it from local config.
  async logout({ flags }) {
    if (flags.url) process.env.SHAREDTHINK_URL = flags.url;
    const url = serverUrl();
    const t = token();
    if (t) {
      let res;
      try {
        res = await fetch(`${url}/api/logout`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${t}` },
          body: "{}",
          signal: AbortSignal.timeout(15_000),
        });
      } catch (e) {
        die(`could not reach ${url} to revoke token (local token kept so you can retry): ${e.message}`);
      }
      if (!res.ok && res.status !== 401) {
        const data = await res.json().catch(() => ({}));
        const msg = data?.error ? `${data.error.code}: ${data.error.message}` : `HTTP ${res.status}`;
        die(`server did not revoke token (${msg}); local token kept so you can retry`);
      }
    }
    const c = readJson(CONFIG) || {};
    const servers = { ...(c.servers || {}) };
    if (c.token && c.url && !servers[norm(c.url)]) servers[norm(c.url)] = { token: c.token, ...(c.email ? { email: c.email } : {}) };
    delete servers[url];
    const nextUrl = norm(c.url) === url ? Object.keys(servers)[0] : c.url;
    writeJson(CONFIG, { ...c, token: undefined, email: undefined, url: nextUrl, servers }, 0o600);
    console.log(`logged out of ${url}. Also remove the MCP entry in linked repos if needed: claude mcp remove --scope local sharedthink`);
  },

  // Show your account, handle, orgs, and projects.
  async whoami() {
    const r = await api("whoami", {});
    console.log(`${r.email}${r.handle ? ` (@${r.handle})` : ""}`);
    if (r.orgs.length) console.log(`orgs: ${r.orgs.map((o) => `${o.slug} (${o.role})`).join(", ")}`);
    if (r.projects.length) console.log(`projects:\n${r.projects.map((p) => `  ${p.role.padEnd(10)} ${p.slug}`).join("\n")}`);
    else console.log("projects: none yet");
  },

  // List projects your account belongs to.
  async projects() {
    const r = await api("whoami", {});
    if (!r.projects.length) return console.log("no projects yet");
    for (const p of r.projects) console.log(`${p.role.padEnd(10)} ${p.slug}`);
  },

  // Claim or change your personal handle (<handle>/<project>).
  async handle({ pos }) {
    if (!pos[0]) die("usage: sharedthink handle <name>");
    const r = await api("handle/set", { handle: pos[0] });
    console.log(`handle set to @${r.handle} (your personal projects: ${r.handle}/<name>)`);
  },

  // Manage organizations: create, list, info, add, rm.
  async org({ pos, flags }) {
    const [sub, org, email] = pos;
    if (sub === "list" || !sub) {
      const r = await api("whoami", {});
      if (!r.orgs.length) return console.log("no orgs yet (create one: sharedthink org create <name>)");
      for (const o of r.orgs) console.log(`${o.role.padEnd(8)} ${o.slug}`);
      return;
    }
    if (sub === "create" && org) {
      const r = await api("org/create", { org });
      return console.log(`created org '${r.org}' (you are ${r.role}). Create projects under it with 'sharedthink init ${r.org}/<name>'.`);
    }
    if (sub === "info" && org) {
      const r = await api("org/info", { org });
      console.log(`org: ${r.org}`);
      console.log(`members:\n${r.members.map((m) => `  ${m.role.padEnd(8)} ${m.email}${m.handle ? ` (@${m.handle})` : ""}`).join("\n")}`);
      console.log(r.projects.length ? `projects:\n${r.projects.map((p) => `  ${p}`).join("\n")}` : "projects: none");
      return;
    }
    if (sub === "add" && org && email) {
      const r = await api("org/add", { org, email, role: flags.owner ? "owner" : "member" });
      return console.log(`${r.status} ${r.email} in org '${r.org}' as ${r.role}`);
    }
    if ((sub === "rm" || sub === "remove") && org && email) {
      const r = await api("org/rm", { org, email });
      return console.log(`removed ${r.removed} from org '${r.org}'`);
    }
    die("usage: sharedthink org <list | create <org> | info <org> | add <org> <email> [--owner] | rm <org> <email>>");
  },

  // Replace this machine's token on the server (the old token stops working immediately).
  async rotate({ flags }) {
    if (process.env.SHAREDTHINK_TOKEN)
      die("SHAREDTHINK_TOKEN is set in your environment: unset it before rotating so you don't invalidate the env token");
    if (flags.url) process.env.SHAREDTHINK_URL = flags.url;
    const url = serverUrl();
    const r = await api("rotate", {});
    saveLogin(r.token, loginFor(url)?.email);
    console.log(`rotated token for ${url}. Re-run 'sharedthink init' in each linked repo to update its MCP config.`);
  },

  // Wait for a file (e.g. a .env) sent from another machine with send-securely. Shows a one-time code for the sender.
  async "receive-securely"({ pos, flags }) {
    const writeTo = (dest, data) => {
      if (fs.existsSync(dest) && fs.lstatSync(dest).isSymbolicLink()) die(`${dest} is a symlink: not writing through it`);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      try {
        fs.writeFileSync(dest, data, { mode: 0o600, flag: flags.force ? "w" : "wx" }); // wx: never replaces a file
      } catch (e) {
        if (e.code === "EEXIST") die(`${dest} already exists (pass --force to replace it)`);
        throw e;
      }
      fs.chmodSync(dest, 0o600);
    };
    if (pos[0] && !flags.force && fs.existsSync(path.resolve(pos[0]))) die(`${path.resolve(pos[0])} already exists (pass --force to replace it)`);
    const code = randomBytes(16).toString("base64url");
    const { id, key } = dropKeys(code);
    const r = await api("drop/open", { id });
    console.log(
      `waiting for a file (15 minutes). On the sending machine run:\n\n  npx -y sharedthink@latest send-securely <file> --code <code>\n\n` +
        `with this code (it works once, for 15 minutes; without it nothing can be sent or read):\n\n  ${code}\n`,
    );
    while (Date.now() < r.expiresAt) {
      await new Promise((ok) => setTimeout(ok, 2000));
      const p = await api("drop/poll", { id });
      if (p.status !== "ready") continue;
      const { filename, data } = decryptDrop(p, key, id);
      // Without a path, the sender's file name is used, in this folder only.
      const name = path.basename(filename);
      if (!pos[0] && !/^[A-Za-z0-9._-]{1,100}$/.test(name)) die(`the sender's file name isn't a plain name: run again with a path, e.g. receive-securely .env`);
      const dest = path.resolve(pos[0] || name);
      writeTo(dest, data);
      return console.log(`received ${dest} (${data.length} bytes) from ${p.senderEmail}`);
    }
    die("nothing arrived in 15 minutes: run 'sharedthink receive-securely' again");
  },

  // Encrypt a file (e.g. a .env) on this machine and send it to a machine waiting in receive-securely.
  // The code comes from the human, who reads it on the receiving machine: giving it is their OK to send.
  async "send-securely"({ pos, flags }) {
    const usage = "usage: sharedthink send-securely <file> --code <the code the receiving machine shows>";
    if (!pos[0]) die(usage);
    const src = path.resolve(pos[0]);
    if (!fs.existsSync(src) || !fs.statSync(src).isFile()) die(`${src} is not a file`);
    const data = fs.readFileSync(src);
    if (data.length > 512 * 1024) die(`file too large (${data.length} bytes; 512 KB at most)`);
    needToken();
    const code = String(typeof flags.code === "string" ? flags.code : pos[1] ?? "").trim();
    if (!code) die(`${usage}\nNo code yet: ask your human for it (the receiving machine shows it after 'receive-securely'), then run this again with --code.`);
    if (!/^[A-Za-z0-9_-]{22}$/.test(code)) die("that isn't a code from receive-securely (22 characters). Nothing was sent.");
    const { id, key } = dropKeys(code);
    const info = await api("drop/info", { id });
    const r = await api("drop/put", { id, ...encryptDrop(data, path.basename(src), key, id) });
    console.log(`sent ${path.basename(src)} (${data.length} bytes, encrypted) to ${r.to ?? info.receiverEmail}`);
  },
};

// The code is the only secret. The server gets an id derived from it (to match the two machines), never the code or the key.
function dropKeys(code) {
  const secret = Buffer.from(code, "base64url");
  const derive = (label, len) => Buffer.from(hkdfSync("sha256", secret, Buffer.alloc(0), Buffer.from(`sharedthink-transfer-v1 ${label}`), len));
  return { id: derive("id", 16).toString("hex"), key: derive("key", 32) };
}
function encryptDrop(fileBuf, filename, key, id) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv, { authTagLength: 16 });
  cipher.setAAD(Buffer.from(`sharedthink-transfer-v1 ${id}`));
  const name = Buffer.from(filename);
  const head = Buffer.alloc(2);
  head.writeUInt16BE(name.length);
  const ciphertext = Buffer.concat([cipher.update(Buffer.concat([head, name, fileBuf])), cipher.final()]);
  return { iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), ciphertext: ciphertext.toString("base64") };
}
function decryptDrop(p, key, id) {
  const iv = Buffer.from(String(p.iv), "base64");
  const tag = Buffer.from(String(p.tag), "base64");
  if (iv.length !== 12 || tag.length !== 16) die("the file arrived damaged: nothing was written");
  const decipher = createDecipheriv("aes-256-gcm", key, iv, { authTagLength: 16 });
  decipher.setAAD(Buffer.from(`sharedthink-transfer-v1 ${id}`));
  decipher.setAuthTag(tag);
  let plain;
  try {
    plain = Buffer.concat([decipher.update(Buffer.from(String(p.ciphertext), "base64")), decipher.final()]);
  } catch {
    die("the file doesn't match this code (damaged or tampered with): nothing was written");
  }
  const n = plain.readUInt16BE(0);
  return { filename: plain.subarray(2, 2 + n).toString(), data: plain.subarray(2 + n) };
}

const [cmd, ...rest] = process.argv.slice(2);
const wantsHelp = rest.includes("--help") || rest.includes("-h");
if (!cmd || !commands[cmd] || wantsHelp) {
  console.log(`sharedthink: a team's shared brain for agents

Start here (once per machine, then once per repo):
  login --url <server>                  log in with Google. Whoever invited you gives you the server address.
                                        (--url only the first time; --no-browser prints the link instead of opening it)
  init <project>                        run it in the repo root. It joins the project you were invited to (this is how
                                        you accept an invite), connects your agent and downloads the shared skills and docs.
                                        A name that doesn't exist yet creates the project, and you own it.
  Then restart your agent. Everything else is done by asking it: boards, cards, questions, invite, roles, rules, members...

Day to day:
  sync                                  install or update the project's shared skills and docs in this repo
  add <file or folder>                  share it with the project (owner/maintainer): a folder with SKILL.md is a skill,
                                        anything else is a knowledge doc (--to <collection> for another one)

Repos and folders only some people can open (the project's sources):
  sources                               the project's sources, who has each, and where yours sit on this machine
  link <source> [folder]                this machine has it: your agent answers teammates' questions about it.
                                        A person runs this, in a terminal. The folder's path never leaves this machine.
                                        (repos link themselves at sync: a clone on this machine, or GitHub access through gh)
  unlink <source>                       this machine no longer has it

Move a secret file (a .env) between machines:
  receive-securely [path] [--force]     on the machine that gets the file: shows a one-time code and waits
  send-securely <file> --code <code>    on the machine that has the file: encrypts it and sends it there

Your account:
  whoami                                your account, handle, orgs and projects
  projects                              the projects you belong to
  handle <name>                         claim or change your handle (your projects are <handle>/<project>)
  org <list|create|info|add|rm>         organizations (their projects are <org>/<project>)

Everything else, without waiting for a new CLI:
  api                                   what the server's API offers (the dashboard and the agent tools use the same one)
  api <operation> ['<json>']            call it with this machine's login, e.g. sharedthink api members
                                        (inside a linked repo the project is filled in for you)

This machine:
  logout [--url <server>]               revoke this machine's login and remove it here
  rotate [--url <server>]               replace this machine's login token now

  server: ${savedUrl() || "not set: sharedthink login --url <server>"}  (override with SHAREDTHINK_URL)`);
  process.exit(cmd && !wantsHelp && cmd !== "help" && cmd !== "--help" && cmd !== "-h" ? 1 : 0);
}
commands[cmd](parseArgs(rest)).catch((e) => die(e.message));
