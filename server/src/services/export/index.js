import { buildCsv, makeFilename } from "./csv.js";
import { buildPdf } from "./pdf.js";
import { buildText, buildMarkdown } from "./text.js";
import { normalizeRows, splitTitleAndBody } from "./parse.js";

function normalizeFormat(format) {
  const f = String(format || "txt").toLowerCase().trim();
  if (f === "markdown") return "md";
  return f;
}

export function buildExport({ format, filename, content, title, columns, rows, delimiter }) {
  const fmt = normalizeFormat(format);
  const { title: resolvedTitle, body } = splitTitleAndBody(content, title);

  if (fmt === "csv") {
    const dataRows = normalizeRows(Array.isArray(rows) ? { columns, rows } : (content ?? ""));
    const outName = makeFilename({ filename, title: resolvedTitle || title, ext: ".csv" });
    const csv = buildCsv({ title: resolvedTitle || title || "Planilha NexIA", rows: dataRows, delimiter: delimiter || ";" });
    return {
      filename: outName,
      contentType: "text/csv; charset=utf-8",
      body: Buffer.from(csv, "utf8"),
      meta: { format: "csv", rows: Math.max(0, dataRows.length - 1), columns: dataRows[0]?.length || 0 },
    };
  }

  if (fmt === "pdf") {
    const outName = makeFilename({ filename, title: resolvedTitle, ext: ".pdf" });
    const pdf = buildPdf({ title: resolvedTitle, content: body });
    return {
      filename: outName,
      contentType: "application/pdf",
      body: pdf,
      meta: { format: "pdf" },
    };
  }

  if (fmt === "md") {
    const outName = makeFilename({ filename, title: resolvedTitle, ext: ".md" });
    const md = buildMarkdown({ title: resolvedTitle, content: body });
    return {
      filename: outName,
      contentType: "text/markdown; charset=utf-8",
      body: Buffer.from(md, "utf8"),
      meta: { format: "md" },
    };
  }

  // txt default
  const outName = makeFilename({ filename, title: resolvedTitle, ext: ".txt" });
  const txt = buildText({ title: resolvedTitle, content: body });
  return {
    filename: outName,
    contentType: "text/plain; charset=utf-8",
    body: Buffer.from(txt, "utf8"),
    meta: { format: "txt" },
  };
}
