// A doc's description, taken from the doc itself so nobody has to write one: a `description:` line at the top
// (like a skill's SKILL.md), else its first heading and the first paragraph after it. Plain text, one line.

const MAX = 160;
const MAIN = ["SKILL.md", "README.md", "readme.md", "index.md"];

function fromText(text: string): string {
  let t = text.replace(/^﻿/, "");
  const front = t.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (front) {
    const d = front[1].match(/^description:\s*(.+)$/m);
    if (d) return d[1].trim().replace(/^["']|["']$/g, "");
    t = t.slice(front[0].length);
  }
  const lines = t.replace(/```[\s\S]*?```/g, "").split(/\r?\n/);
  let heading = "";
  const para: string[] = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) {
      if (para.length) break;
      continue;
    }
    const h = line.match(/^#{1,6}\s+(.*)$/);
    if (h) {
      if (para.length) break;
      if (!heading) heading = h[1].trim();
      continue;
    }
    if (/^(<!--|\||!\[|-{3,}|={3,})/.test(line)) continue;
    para.push(line.replace(/^[-*>]\s+/, ""));
  }
  return [heading, para.join(" ")].filter(Boolean).join(": ");
}

const clean = (s: string) => {
  const t = s
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1") // links -> their text
    .replace(/[*_`]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return t.length > MAX ? `${t.slice(0, MAX - 1).replace(/\s+\S*$/, "")}…` : t;
};

// files: the doc's bundle, { path, text } with text null for binary files.
export function aboutOf(files: { path: string; text: string | null }[]): string | undefined {
  const texts = files.filter((f) => f.text !== null);
  const main = MAIN.map((n) => texts.find((f) => f.path === n)).find(Boolean) ?? texts.find((f) => /\.(md|txt)$/i.test(f.path)) ?? texts[0];
  const about = main ? clean(fromText(main.text!)) : "";
  return about || undefined;
}

export function textFiles(files: { path: string; data: string }[]) {
  return files.map((f) => {
    const bytes = Uint8Array.from(atob(f.data), (c) => c.charCodeAt(0));
    return { path: f.path, text: bytes.includes(0) ? null : new TextDecoder().decode(bytes) };
  });
}
