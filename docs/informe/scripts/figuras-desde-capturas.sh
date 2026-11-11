#!/usr/bin/env bash
# Re-corta las figuras de pantalla del informe desde el archivo de capturas.
#
# El archivo de `docs/capturas` lo produce la suite de e2e (`@visual`) a cinco anchos, más
# las tomas de escritorio del arnés `capturar.mjs`; las figuras del PDF no son más que un
# recorte de la parte alta de esas capturas, para que una figura del informe y una captura
# del archivo no puedan decir cosas distintas.
#
# Uso:  docs/informe/scripts/figuras-desde-capturas.sh
# Requisitos: ImageMagick (`magick`) y el archivo ya regenerado. Si falta una fuente, el
# script falla: una figura vieja mezclada con texto nuevo es peor que un error.
set -euo pipefail

aqui="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
raiz="$(cd "$aqui/../../.." && pwd)"
anchos="$raiz/docs/capturas/anchos"
escritorio="$raiz/docs/capturas/escritorio"
destino="$raiz/docs/informe/figures"

mkdir -p "$destino"

# Recortes de la rejilla de anchos: ya vienen a la escala final (DPR 1), así que el recorte
# es literal — x alto + 0 + 0 sobre la esquina superior izquierda.
#
#   fuente (bajo anchos/)                      ancho  alto  figura
recortes=(
  "auth/iniciar-sesion-1280.png               1280   996  fig-login-1280.png"
  "auth/iniciar-sesion-480.png                 480   900  fig-login-480.png"
  "learner/catalogo-1280.png                  1280  1000  fig-catalogo-1280.png"
  "editorial/editor-1280.png                  1280   780  fig-editorial-1280.png"
  "simulators/formulario-resultado-1280.png   1280  1000  fig-resultado-1280.png"
)

for recorte in "${recortes[@]}"; do
  read -r fuente ancho alto imagen <<<"$recorte"
  origen="$anchos/$fuente"
  if [[ ! -f "$origen" ]]; then
    echo "falta la captura $origen" >&2
    exit 1
  fi
  magick "$origen" -crop "${ancho}x${alto}+0+0" +repage "$destino/$imagen"
  printf 'ok %-42s → %s (%sx%s)\n' "$fuente" "$imagen" "$ancho" "$alto"
done

# Las tomas de escritorio vienen a DPR 2 (2880 px de ancho), así que primero se reduce a
# 1280 px —el ancho del que hablan las figuras del capítulo— y luego se recorta igual.
#
#   fuente (bajo escritorio/)     figura                      ancho  alto
escritorio_recortes=(
  "editor-constructor.png       fig-constructor-1280.png    1280  1000"
  # El cuestionario del arnés e2e es un simulacro de UNA pregunta; la figura del informe usa
  # la toma de escritorio del cuestionario sembrado (tres preguntas), que es el caso real.
  "estudiante-cuestionario.png  fig-cuestionario-1280.png   1280   520"
)

for recorte in "${escritorio_recortes[@]}"; do
  read -r fuente imagen ancho alto <<<"$recorte"
  origen="$escritorio/$fuente"
  if [[ ! -f "$origen" ]]; then
    echo "falta la captura $origen" >&2
    exit 1
  fi
  magick "$origen" -resize "${ancho}x" -crop "${ancho}x${alto}+0+0" +repage "$destino/$imagen"
  printf 'ok %-42s → %s (%sx%s, DPR 2 reducido)\n' "$fuente" "$imagen" "$ancho" "$alto"
done
