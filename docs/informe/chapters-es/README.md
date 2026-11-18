# `chapters-es/` — la traducción al español (en construcción)

Está vacío a propósito. Cada archivo aparece aquí cuando su original en `chapters/` está
traducido y verificado, y **nunca antes**: un capítulo a medias compila un PDF a medias.

- Traducir: `/skill:translate-chapter <nombre>.tex` (ver `05-guia-traduccion.md`).
- Verificar: `node docs/informe/scripts/check-translation.mjs --all`.
- Compilar: `./build.sh es` (raíz `main-es.tex`, cuerpo compartido en `main-body.tex`).

Los nombres son idénticos a los de `chapters/` porque `main-body.tex` incluye
`\fcChapters/<nombre>` con el mismo listado: si un archivo se llama distinto, no compila.

Nada de aquí se toca a mano para «arreglar» el PDF: si el español rompe el LaTeX, se arregla en
el capítulo español, y si rompe la estructura, el verificador lo dice antes.
