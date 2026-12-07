import { buildExport as buildExportImpl } from "./export/index.js";

// Compat wrapper (mantém import antigo) + reexporta implementação organizada.
export function buildExport(args) {
  return buildExportImpl(args);
}

export { parseTableLike } from "./export/parse.js";
