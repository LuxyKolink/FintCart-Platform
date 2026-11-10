#!/usr/bin/env bash
# ---------------------------------------------------------------------------
#  build.sh — Compila los dos informes de avance (docs/avances).
#
#  Uso:
#    ./build.sh            # compila avance-1 y avance-2
#    ./build.sh 2          # compila solo el avance 2
#    ./build.sh clean      # borra los auxiliares
#
#  No hay biber: estos documentos no citan bibliografía, solo describen lo que
#  está hecho y lo miden. Si algún día citan, se copia la cadena del informe.
#
#  PROPIEDAD DE FICHEROS — no cambiar los flags de docker.
#  Este equipo usa montajes idmapped: el uid 0 del contenedor corresponde al uid
#  1000 del anfitrión. Por eso el contenedor corre como root (el valor por
#  defecto) y NUNCA se pasa `-u $(id -u)`, que produce "Cannot write file *.aux".
# ---------------------------------------------------------------------------
set -euo pipefail

SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DOCS=(avance-1-desplegado avance-2-rediseno)

if [[ "${1:-}" == "clean" ]]; then
  for doc in "${DOCS[@]}"; do
    docker run --rm -v "${SRC_DIR}:/src" -w /src texlive/texlive:latest latexmk -C "${doc}.tex" >/dev/null 2>&1 || true
  done
  rm -f "${SRC_DIR}"/*.bbl "${SRC_DIR}"/*.bcf
  echo "auxiliares borrados"
  exit 0
fi

if [[ "${1:-}" =~ ^[12]$ ]]; then
  DOCS=("avance-${1}-$( [[ "$1" == 1 ]] && echo desplegado || echo rediseno )")
fi

for doc in "${DOCS[@]}"; do
  printf '==> %s\n' "${doc}.tex"
  docker run --rm -v "${SRC_DIR}:/src" -w /src texlive/texlive:latest \
    latexmk -pdf -interaction=nonstopmode -halt-on-error "${doc}.tex" >/tmp/"${doc}".log 2>&1 \
    || { echo "FALLÓ — ver /tmp/${doc}.log"; tail -25 /tmp/"${doc}".log; exit 1; }
  if grep -qE '^! ' "${doc}.log" 2>/dev/null; then
    echo "FALLÓ — errores de LaTeX en ${doc}.log"
    exit 1
  fi
  pages=$(pdfinfo "${SRC_DIR}/${doc}.pdf" 2>/dev/null | awk '/^Pages/{print $2}')
  size=$(stat -c %s "${SRC_DIR}/${doc}.pdf")
  printf '    OK — %s páginas, %s bytes\n' "${pages}" "${size}"
done
