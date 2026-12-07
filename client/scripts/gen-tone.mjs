/**
 * Gera um arquivo de áudio WAV REAL (PCM 16-bit mono, tom de 440Hz, 3s)
 * para validar a cadeia de música da Fase 8 de ponta a ponta.
 * Uso: node scripts/gen-tone.mjs [destino]
 *
 * Não é áudio simulado: o navegador precisa decodificar o PCM de verdade.
 */
import { writeFileSync, statSync } from "node:fs";

const dest =
  process.argv[2] ?? "C:/Users/fonse/AppData/Local/Temp/jarvis-tone-test.wav";

const sr = 22050;
const dur = 3;
const n = sr * dur;
const freq = 440;

const data = Buffer.alloc(n * 2);
for (let i = 0; i < n; i++) {
  const t = i / sr;
  const env = Math.min(1, i / 2000, (n - i) / 2000); // fade in/out
  data.writeInt16LE(Math.round(Math.sin(2 * Math.PI * freq * t) * 0.4 * 32767 * env), i * 2);
}

const h = Buffer.alloc(44);
h.write("RIFF", 0);
h.writeUInt32LE(36 + data.length, 4);
h.write("WAVE", 8);
h.write("fmt ", 12);
h.writeUInt32LE(16, 16);
h.writeUInt16LE(1, 20); // PCM
h.writeUInt16LE(1, 22); // mono
h.writeUInt32LE(sr, 24);
h.writeUInt32LE(sr * 2, 28);
h.writeUInt16LE(2, 32);
h.writeUInt16LE(16, 34);
h.write("data", 36);
h.writeUInt32LE(data.length, 40);

writeFileSync(dest, Buffer.concat([h, data]));
console.log(`WAV real gravado: ${dest} (${statSync(dest).size} bytes)`);
