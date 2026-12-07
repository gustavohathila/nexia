import { humanDateTime, normalizeNewlines } from "./utils.js";

function latin1Safe(text) {
  return String(text ?? "")
    .replace(/\u2022/g, "-")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/\u2013|\u2014/g, "-")
    .replace(/\u00A0/g, " ")
    .replace(/[^\x09\x0A\x0D\x20-\xFF]/g, (ch) => {
      const n = ch.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
      // eslint-disable-next-line no-control-regex
      return /^[\x20-\xFF]+$/.test(n) ? n : "?";
    });
}

function escapePdfText(text) {
  return latin1Safe(text).replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

function wrapText(text, maxChars = 92) {
  const out = [];
  const paras = normalizeNewlines(text).split("\n");
  for (const para of paras) {
    if (para === "") { out.push(""); continue; }
    const indentMatch = para.match(/^(\s*(?:[-*] |\d+[.)] ))/);
    const indent = indentMatch ? " ".repeat(Math.min(indentMatch[1].length, 6)) : "";
    let line = "";
    const words = para.split(/(\s+)/);
    for (const w of words) {
      if (!w) continue;
      if ((line + w).length > maxChars && line.trim()) {
        out.push(line.replace(/\s+$/, ""));
        line = indent + w.trimStart();
      } else {
        line += w;
      }
    }
    if (line.length) out.push(line.replace(/\s+$/, ""));
  }
  return out;
}

function normalizeBody(content) {
  // keep markdown structure but make it readable as plain hierarchy
  const raw = normalizeNewlines(String(content ?? "")).trim();
  const out = [];
  for (const line of raw.split("\n")) {
    const h = line.match(/^(#{1,6})\s+(.*)$/);
    if (h) {
      const level = h[1].length;
      const t = h[2].trim();
      if (level <= 2) {
        if (out.length && out[out.length - 1] !== "") out.push("");
        out.push(t.toUpperCase());
        out.push("");
      } else {
        out.push(`${"  ".repeat(level - 3)}${t}`);
      }
      continue;
    }
    out.push(line);
  }
  return out.join("\n").trim();
}

function paginate(lines, linesPerPage = 46) {
  const pages = [];
  for (let i = 0; i < Math.max(1, lines.length); i += linesPerPage) {
    pages.push(lines.slice(i, i + linesPerPage));
  }
  if (pages.length === 0) pages.push([""]);
  return pages;
}

export function buildPdf({ title, content }) {
  const safeTitle = String(title || "Documento JARVIS").trim().slice(0, 140) || "Documento JARVIS";
  const generatedAt = humanDateTime(new Date());
  const bodyText = normalizeBody(content || "(sem conteúdo)");
  const bodyLines = wrapText(bodyText, 92);
  const pages = paginate(bodyLines, 46);

  const objects = [];
  const add = (s) => { objects.push(s); return objects.length; }; // 1-based
  const fontObj = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  const fontBoldObj = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>");

  const contentObjIds = [];
  const pageObjIds = [];
  const pagesId = add(null); // placeholder

  for (let p = 0; p < pages.length; p++) {
    const pageLines = pages[p];
    const parts = [];

    // Header band
    parts.push("q 0.08 0.10 0.16 rg 0 802 595 40 re f Q");
    parts.push("BT /F2 13 Tf 50 818 Td (" + escapePdfText("NexIA") + ") Tj ET");
    parts.push("BT /F1 9 Tf 430 818 Td (" + escapePdfText("Documento exportado") + ") Tj ET");

    // Title block
    parts.push("BT /F2 16 Tf 50 770 Td (" + escapePdfText(safeTitle) + ") Tj ET");
    parts.push("BT /F1 9 Tf 50 754 Td (" + escapePdfText("Gerado por NexIA em " + generatedAt) + ") Tj ET");
    parts.push("0.75 0.78 0.82 RG 50 744 m 545 744 l S");

    // Body
    let y = 724;
    parts.push("BT /F1 10 Tf 50 " + y + " Td 14 TL");
    let first = true;
    for (const line of pageLines) {
      const txt = "(" + escapePdfText(line) + ") Tj";
      if (first) { parts.push(txt); first = false; }
      else { parts.push("T* " + txt); }
      y -= 14;
    }
    parts.push("ET");

    // Footer
    parts.push("0.85 0.87 0.90 RG 50 40 m 545 40 l S");
    parts.push("BT /F1 8 Tf 50 28 Td (" + escapePdfText("NexIA - Exportacao") + ") Tj ET");
    parts.push("BT /F1 8 Tf 500 28 Td (" + escapePdfText(`Pagina ${p + 1}/${pages.length}`) + ") Tj ET");

    const stream = parts.join("\n");
    const contentId = add(`<< /Length ${Buffer.byteLength(stream, "latin1")} >>\nstream\n${stream}\nendstream`);
    contentObjIds.push(contentId);
  }

  for (let p = 0; p < pages.length; p++) {
    const pageId = add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ${fontObj} 0 R /F2 ${fontBoldObj} 0 R >> >> /Contents ${contentObjIds[p]} 0 R >>`);
    pageObjIds.push(pageId);
  }

  objects[pagesId - 1] = `<< /Type /Pages /Kids [${pageObjIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageObjIds.length} >>`;
  const catalogId = add(`<< /Type /Catalog /Pages ${pagesId} 0 R >>`);

  let pdf = "%PDF-1.4\n%\xFF\xFF\xFF\xFF\n";
  const xref = [0];
  for (let i = 0; i < objects.length; i++) {
    xref.push(Buffer.byteLength(pdf, "latin1"));
    pdf += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
  }
  const xrefStart = Buffer.byteLength(pdf, "latin1");
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += "0000000000 65535 f \n";
  for (let i = 1; i < xref.length; i++) {
    pdf += String(xref[i]).padStart(10, "0") + " 00000 n \n";
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefStart}\n%%EOF`;
  return Buffer.from(pdf, "latin1");
}
