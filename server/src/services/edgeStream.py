"""
Driver progressivo do Edge-TTS para o J.A.R.V.I.S. (otimização de latência).

Protocolo com o Node (`ttsEdge.js`):
- o TEXTO chega pelo STDIN em UTF-8 — nunca argv/env (nada de texto de
  conversa em listas de processos, logs do SO ou depuração);
- a VOZ chega por argv[1] (nome público da voz, não é dado privado);
- o ÁUDIO MP3 sai no STDOUT progressivamente: cada fragmento que
  `Communicate.stream()` entrega é escrito e liberado na hora — o Node
  faz pipe ao navegador desde o PRIMEIRO byte (síntese progressiva);
- falhas vão para STDERR com código de saída != 0 (sem vazar o texto).

Escolha justificada no relatório: `Communicate.stream()` por processo novo
(medido ~0,9 s até o 1º byte vs 2,4–6,2 s da CLI `--write-media`), SEM
processo Python persistente (zero RAM fixa, isolamento, sem IPC próprio).

Windows: stdin/stdout em modo binário (sem tradução CRLF, que corromperia o
MP3) e leitura UTF-8 explícita (o locale do Windows não é UTF-8 por padrão).
"""

import asyncio
import sys

import edge_tts


def _modo_binario(fd):
    """Impede a tradução CRLF do CRT no Windows (no mais, inofensivo)."""
    try:
        import msvcrt
        import os

        msvcrt.setmode(fd, os.O_BINARY)
    except ImportError:
        pass  # não-Windows: nada a fazer


async def _sintetizar(texto, voz):
    try:
        comunicado = edge_tts.Communicate(texto, voz)
        async for parte in comunicado.stream():
            if parte.get("type") == "audio" and parte.get("data"):
                sys.stdout.buffer.write(parte["data"])
                sys.stdout.buffer.flush()
    except Exception as exc:  # noqa: BLE001 — qualquer falha vira exit != 0
        # Apenas o TIPO do erro: nunca o texto falado nem dados privados.
        sys.stderr.write("edge-tts: " + type(exc).__name__)
        return 1
    return 0


def main():
    _modo_binario(sys.stdin.fileno())
    _modo_binario(sys.stdout.fileno())

    voz = sys.argv[1] if len(sys.argv) > 1 else "pt-BR-AntonioNeural"
    try:
        # Binário + decode UTF-8 explícito: preserva acentos e nova linha.
        texto = sys.stdin.buffer.read().decode("utf-8")
    except Exception:
        sys.stderr.write("edge-tts: stdin invalido")
        return 2
    if not texto.strip():
        sys.stderr.write("edge-tts: texto vazio")
        return 2

    return asyncio.run(_sintetizar(texto, voz))


if __name__ == "__main__":
    sys.exit(main())
