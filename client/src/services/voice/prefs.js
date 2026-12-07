/**
 * Preferência global "Resposta por voz" (Fase 7).
 * localStorage no padrão já usado pelo projeto (nexia:model → nexia:voice).
 * Armazenamento indisponível não quebra nada: voz começa desativada.
 */

const KEY = "nexia:voice";
const LEGACY_KEY = "nexia:voice";

function safeStorage(storage) {
  if (storage !== undefined) return storage;
  try {
    return globalThis.localStorage;
  } catch {
    return null;
  }
}

/** @returns {boolean} true somente quando a preferência é explicitamente "true". */
export function readVoicePref(storage) {
  try {
    const s = safeStorage(storage);
    if (!s) return false;
    const v = s.getItem(KEY);
    if (v !== null) return v === "true";
    return s.getItem(LEGACY_KEY) === "true";
  } catch {
    return false;
  }
}

/** Grava a preferência; falha silenciosa (modo privado/sem storage). */
export function writeVoicePref(value, storage) {
  try {
    safeStorage(storage)?.setItem(KEY, value ? "true" : "false");
  } catch {
    /* armazenamento indisponível */
  }
}
