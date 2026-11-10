# Avances: los dos informes de seguimiento

Dos documentos LaTeX que responden a la misma pregunta —qué hay hecho y cómo se sabe— sobre dos
estados distintos del repositorio. No son capítulos del informe de grado y no repiten su
argumentación: son material de seguimiento, con capturas de pantalla y cifras medidas.

| Documento | Qué cubre | Commit | Páginas |
|---|---|---|---|
| `avance-1-desplegado.tex` | Lo que está desplegado en `fintcart.bucaramanga.upb.edu.co`: plataforma base (001) y constructor de calculadoras con administración de contenido (002), bajo el diseño visual anterior. | `104b41d` (rama `staging`) | 9 |
| `avance-2-rediseno.tex` | El trabajo nuevo: el rediseño del sistema de diseño (003) y los defectos que solo aparecieron midiendo (render, accesibilidad, rendimiento), con pares antes/después. | `331eccc` (rama `development`) | 8 |

## Cómo se compilan

```sh
./build.sh          # los dos
./build.sh 1        # solo el 1
./build.sh clean    # borra los artefactos de latexmk
```

Compila dentro de Docker (`texlive/texlive:latest`), igual que `docs/informe/build.sh`. **El
contenedor debe correr como root**: esta máquina usa *idmapped mounts* (uid 0 del contenedor →
uid 1000 del anfitrión), así que pasar `-u $(id -u)` hace fallar la escritura de los `.aux` con
«Cannot write file». No hay biber ni bibliografía en estos documentos.

Los PDF resultantes no se versionan (ver `.gitignore`): se generan al compilar, como el del
informe.

## De dónde salen las capturas

Ninguna captura es un montaje ni un *mockup*: cada una es una pantalla real, arrancada con los
contenedores de `dev/` y las mismas bases de datos sembradas para las dos versiones, de modo que
lo único que cambia entre «antes» y «después» es el código de la interfaz.

- `figuras/a1-*.png`: rama `staging`, commit `104b41d`.
- `figuras/a2-*.png`: rama `development`, commit `331eccc`.

Se tomaron con Playwright iniciando sesión por la interfaz, a 1440×900 (y 390×844 en móvil), con
`deviceScaleFactor: 2` y locale `es-CO`, y luego se redujeron a 1600 px de ancho. Las cuentas de
prueba son las del arnés de e2e (`*@fintcart.test`, contraseña `Dem0stracion!2026`), no cuentas
de personas reales.

Un detalle que conviene saber al leerlas: los campos de fecha de la pantalla de indicadores
muestran `mm/dd/yyyy`. Lo pinta el navegador con el que se capturó, no la aplicación, y aparece
igual en las dos versiones.

## Decisiones de armado

- **Idioma**: español, sin cursivas ni comillas tipográficas importadas del inglés.
- **Cifras**: solo se afirma lo que se midió. `avance-1` evita recuentos de pruebas porque no se
  midieron en `104b41d`; `avance-2` los da, con el comando que los reproduce (§«Cómo se reproduce
  lo afirmado aquí»).
- **Tamaño de las figuras**: las capturas de escritorio se acotan por altura
  (`0.82\textheight`, `0.40\textheight` por mitad en los pares) porque una captura alta, sin tope,
  desborda la caja de texto y su pie acaba fuera de la página. Las de móvil usan macros propias
  (`\fcMovil`, `\fcMovilPar`) por ser verticales.
