import { humanDateTime } from "./utils.js";
import { normalizeNewlines } from "./utils.js";

function formatBody(text) {
  const lines = normalizeNewlines(text).split("\n");
  const out = [];
  let inList = false;
  for (const raw of lines) {
    const line = raw.replace(/\s+$/g, "");
    if (!line.trim()) {
      if (out.length && out[out.length - 1] !== "") out.push("");
      inList = false;
      continue;
    }
    // normalize markdown headings to plain hierarchy
    const h = line.match(/^(#{1,6})\s+(.*)$/);
    if (h) {
      if (out.length && out[out.length - 1] !== "") out.push("");
      const level = h[1].length;
      const title = h[2].trim();
      if (level === 1) {
        out.push(title.toUpperCase());
        out.push("=".repeat(Math.min(80, Math.max(8, title.length))));
      } else if (level === 2) {
        out.push(title);
        out.push("-".repeat(Math.min(80, Math.max(8, title.length))));
      } else {
        out.push(`${"  ".repeat(Math.max(0, level - 3))}${title}`);
      }
      inList = false;
      continue;
    }
    // bullets
    const b = line.match(/^\s*[-*•]\s+(.*)$/);
    if (b) {
      out.push(`  - ${b[1].trim()}`);
      inList = true;
      continue;
    }
    // numbered
    const n = line.match(/^\s*(\d+)[.)]\s+(.*)$/);
    if (n) {
      out.push(`  ${n[1]}. ${n[2].trim()}`);
      inList = true;
      continue;
    }
    out.push(line);
    inList = false;
  }
  // trim trailing blanks
  while (out.length && out[out.length - 1] === "") out.pop();
  return out.join("\n");
}

export function buildText({ title, content }) {
  const safeTitle = String(title || "Documento JARVIS").trim();
  const generatedAt = humanDateTime(new Date());
  const body = formatBody(content || "");
  const sep = "=".repeat(72);

  return [
    safeTitle.toUpperCase(),
    sep,
    `Gerado por: NexIA`,
    `Gerado em: ${generatedAt}`,
    sep,
    "",
    body || "(sem conteúdo)",
    "",
    sep,
    "Fim do documento",
    "",
  ].join("\n");
}

export function buildMarkdown({ title, content }) {
  const safeTitle = String(title || "Documento JARVIS").trim();
  const generatedAt = humanDateTime(new Date());
  const body = normalizeNewlines(content || "").trim();
  return [
    `# ${safeTitle}`,
    "",
    `> **Gerado por:** NexIA  `,
    `> **Gerado em:** ${generatedAt}`,
    "",
    "---",
    "",
    body || "_(sem conteúdo)_",
    "",
    "---",
    "",
    "*Documento gerado automaticamente pelo NexIA*",
    "",
  ].join("\n");
}
