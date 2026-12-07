import { normalizeNewlines } from "./utils.js";

function parseDelimitedLine(line, delim) {
  const out = [];
  let cur = "";
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) {
      if (ch === "\"" && line[i + 1] === "\"") { cur += "\""; i++; }
      else if (ch === "\"") q = false;
      else cur += ch;
    } else {
      if (ch === "\"") q = true;
      else if (ch === delim) { out.push(cur.trim()); cur = ""; }
      else cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

export function parseTableLike(content) {
  const text = normalizeNewlines(content).trim();
  if (!text) return null;
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);

  // Markdown table
  const pipeLines = lines.filter((l) => l.includes("|"));
  if (pipeLines.length >= 2) {
    const parsed = pipeLines
      .filter((l) => !/^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?$/.test(l))
      .map((l) => l.replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim()));
    if (parsed.length >= 2 && parsed[0].length >= 2) return parsed;
  }

  // CSV/semicolon/TSV
  const counts = (delim) => (lines[0].match(new RegExp("\\" + delim, "g")) || []).length;
  let delim = ",";
  if (counts(";") >= counts(",") && counts(";") > 0) delim = ";";
  if (counts("\t") >= Math.max(counts(","), counts(";")) && counts("\t") > 0) delim = "\t";
  if (lines.length >= 2 && lines[0].includes(delim)) {
    const parsed = lines.map((l) => parseDelimitedLine(l, delim));
    if (parsed.length >= 2 && parsed[0].length >= 2) return parsed;
  }
  return null;
}

function padRows(rows) {
  const width = Math.max(1, ...rows.map((r) => r.length));
  return rows.map((r) => {
    const out = r.slice(0, width);
    while (out.length < width) out.push("");
    return out.map((c) => String(c ?? "").trim());
  });
}

function cleanHeaderCell(cell, index) {
  const c = String(cell ?? "").trim();
  if (c) return c;
  return `Coluna ${index + 1}`;
}

export function normalizeRows(input) {
  // explicit rows/columns
  if (input && typeof input === "object" && Array.isArray(input.rows)) {
    const cols = Array.isArray(input.columns) && input.columns.length ? input.columns.map((c) => String(c ?? "").trim()) : null;
    let rows = input.rows.map((r) => Array.isArray(r) ? r.map((c) => String(c ?? "")) : [String(r ?? "")]);
    if (cols) rows = [cols, ...rows];
    const padded = padRows(rows);
    if (padded.length > 0) padded[0] = padded[0].map(cleanHeaderCell);
    return padded;
  }

  const text = normalizeNewlines(String(input ?? "")).trim();
  const table = parseTableLike(text);
  if (table) {
    const padded = padRows(table.map((r) => r.map((c) => String(c ?? ""))));
    padded[0] = padded[0].map(cleanHeaderCell);
    return padded;
  }

  // fallback: single-column lines
  const lines = text ? text.split("\n").map((l) => l.trimEnd()).filter((l) => l.trim() !== "") : [];
  if (lines.length === 0) return [["Conteúdo"], ["(vazio)"]];
  return [["Item", "Conteúdo"], ...lines.map((l, i) => [String(i + 1), l])];
}

export function splitTitleAndBody(content, explicitTitle) {
  const text = normalizeNewlines(String(content ?? "")).trim();
  if (explicitTitle) return { title: String(explicitTitle).trim(), body: text };
  const lines = text.split("\n");
  const first = (lines[0] || "").trim();
  const m = first.match(/^#{1,3}\s+(.+)/);
  if (m) {
    return { title: m[1].trim(), body: lines.slice(1).join("\n").trim() };
  }
  // use first line as title if short
  if (first && first.length <= 80 && lines.length > 1) {
    return { title: first.replace(/^[-*]\s+/, ""), body: lines.slice(1).join("\n").trim() };
  }
  return { title: "Documento NexIA", body: text };
}
