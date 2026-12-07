import { buildExport } from "../services/exportFile.js";

const MAX_CONTENT = 200000; // 200k chars

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (chunk) => {
      data += chunk;
      if (data.length > MAX_CONTENT + 5000) {
        reject(Object.assign(new Error("Conteúdo grande demais."), { code: "PAYLOAD_TOO_LARGE" }));
        req.destroy();
      }
    });
    req.on("end", () => resolve(data));
    req.on("error", reject);
  });
}

export async function handleExport(req, res) {
  if (req.method !== "POST") {
    res.writeHead(405, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: { code: "METHOD_NOT_ALLOWED", message: "Use POST." } }));
    return;
  }
  try {
    const raw = await readBody(req);
    let body;
    try {
      body = JSON.parse(raw || "{}");
    } catch {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { code: "INVALID_JSON", message: "JSON inválido." } }));
      return;
    }

    const format = String(body.format || "txt").toLowerCase();
    const allowed = new Set(["csv", "txt", "md", "markdown", "pdf"]);
    if (!allowed.has(format)) {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { code: "INVALID_FORMAT", message: "Formato inválido. Use csv, txt, md ou pdf." } }));
      return;
    }

    const content = body.content ?? "";
    const rows = body.rows;
    const hasContent = (typeof content === "string" && content.trim().length > 0) || (Array.isArray(rows) && rows.length > 0);
    if (!hasContent) {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { code: "EMPTY_CONTENT", message: "Conteúdo vazio para exportar." } }));
      return;
    }
    if (typeof content === "string" && content.length > MAX_CONTENT) {
      res.writeHead(413, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { code: "PAYLOAD_TOO_LARGE", message: "Conteúdo muito grande para exportar." } }));
      return;
    }

    const result = buildExport({
      format,
      filename: body.filename || body.title || "nexia_export",
      title: body.title,
      content,
      columns: body.columns,
      rows,
      delimiter: body.delimiter,
    });

    res.writeHead(200, {
      "Content-Type": result.contentType,
      "Content-Disposition": `attachment; filename="${encodeURIComponent(result.filename)}"; filename*=UTF-8''${encodeURIComponent(result.filename)}`,
      "Content-Length": result.body.length,
      "Cache-Control": "no-store",
    });
    res.end(result.body);
  } catch (err) {
    const status = err?.code === "PAYLOAD_TOO_LARGE" ? 413 : 500;
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: { code: err?.code || "EXPORT_ERROR", message: err?.message || "Falha ao gerar arquivo." } }));
  }
}
