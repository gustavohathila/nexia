import { humanDateTime, safeFilename, ensureExtension, timestampSlug } from "./utils.js";

function toCsvValue(v) {
  const s = String(v ?? "");
  if (/[",\n\r;]/.test(s)) return `"${s.replace(/"/g, "\"\"")}"`;
  return s;
}

export function makeFilename({ filename, title, ext }) {
  const baseRaw = filename || title || "nexia-export";
  const base = safeFilename(baseRaw, "nexia-export");
  const withStamp = /\d{4}-\d{2}-\d{2}/.test(base) ? base : `${base}-${timestampSlug()}`;
  return ensureExtension(withStamp, ext);
}

export function buildCsv({ title, rows, delimiter = ";" }) {
  const safeTitle = String(title || "Planilha JARVIS").trim();
  const generatedAt = humanDateTime(new Date());
  const data = Array.isArray(rows) && rows.length ? rows : [["Conteúdo"], ["(vazio)"]];
  const width = Math.max(...data.map((r) => r.length));

  const meta = [
    ["Título", safeTitle],
    ["Gerado por", "NexIA"],
    ["Gerado em", generatedAt],
    ["Total de registros", String(Math.max(0, data.length - 1))],
  ];

  const lines = [];
  for (const row of meta) lines.push(row.map(toCsvValue).join(delimiter));
  lines.push(""); // blank line separator
  for (const row of data) {
    const padded = row.slice();
    while (padded.length < width) padded.push("");
    lines.push(padded.map(toCsvValue).join(delimiter));
  }

  // BOM for Excel (pt-BR)
  return "\uFEFF" + lines.join("\n");
}
