# Avances: los dos informes de seguimiento

Dos documentos LaTeX que responden a dos preguntas distintas —cuál era el sistema y qué cambió— sobre
dos estados concretos del repositorio. No son capítulos del informe de grado y no repiten su
argumentación: son material de seguimiento, con capturas de pantalla y cifras medidas.

| Documento | Qué cubre | Commit | Páginas |
|---|---|---|---|
| `avance-1-linea-base.tex` | El sistema **antes** de las observaciones del 19 de agosto de 2026: cinco calculadoras cerradas, cuestionarios sin muestreo, categoría como texto libre, cuerpo de artículo en un área de texto, tres roles y ninguna pantalla de administración. | `d71e5dd` | 11 |
| `avance-2-cambios.tex` | Las observaciones del 19 de agosto, respondidas y medidas contra esa línea base: sesión de cuestionario con barajado, calculadoras parametrizadas con constructor, indicadores con vigencia, bloques e imágenes en el editor, categorías administrables y cuarto rol. Una queda pendiente y se declara. | `51c2c52` | 9 |

Los dos se leen juntos: el primero fija la referencia, el segundo la diferencia. Cualquier cifra del
avance 2 se puede contrastar contra la pantalla correspondiente del avance 1.

## Cómo se compilan

```sh
./build.sh          # los dos
./build.sh 1        # solo el 1
./build.sh 2        # solo el 2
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
contenedores de `dev/`, migrada y sembrada por el propio repositorio. Las cuentas de prueba son las
del arnés de e2e (`*@fintcart.test`, contraseña `Dem0stracion!2026`), no cuentas de personas reales.

- `figuras/b1-*.png`: la línea base, commit `d71e5dd`, levantada como pila aparte
  (`COMPOSE_PROJECT_NAME=fc001`, volúmenes nuevos, porque sus migraciones son anteriores a las
  actuales).
- `figuras/a2-*.png`: el árbol actual, commit `51c2c52`.

Se tomaron con Playwright iniciando sesión por la interfaz, a 1440×900 (y 390×844 en móvil), con
`deviceScaleFactor: 2` y locale `es-CO`, y luego se redujeron a 1600 px de ancho. La pila de la línea
base tiene una particularidad que conviene recordar si hay que repetirla: `dev/migrate` de esa fecha
fija el nombre de la red de Compose (`fintcart_fintcart`), así que con otro nombre de proyecto hay que
hacer que lo lea del entorno o el script no encuentra la red.

Un detalle que conviene saber al leerlas: los campos de fecha de la pantalla de indicadores muestran
`mm/dd/yyyy`. Lo pinta el navegador con el que se capturó, no la aplicación.

## Decisiones de armado

- **Idioma**: español, sin cursivas ni comillas tipográficas importadas del inglés.
- **Lo pendiente se dice**: el avance 2 declara explícitamente que el periodo de gracia de las
  cuentas eliminadas (FR-077/078/079) está diseñado y no construido, y que la consulta profesional no
  existe. No se cuentan entre lo hecho.
- **Cifras**: solo se afirma lo que se midió. El avance 1 evita recuentos de pruebas —no se midieron
  en ese commit—; el avance 2 los da, con el comando que los reproduce.
- **Comparaciones legibles**: los pares antes/después van apilados a ancho completo y no en dos
  columnas. A media página las capturas de escritorio no se leen y la comparación —el orden de las
  opciones de un cuestionario, la categoría como lista— deja de ser una prueba.
- **Tamaño de las figuras**: las capturas de escritorio se acotan por altura porque una captura alta,
  sin tope, desborda la caja de texto y su pie acaba fuera de la página. Las de móvil usan macros
  propias (`\fcMovil`) por ser verticales.

## Nota de historia

Una versión anterior de este directorio contenía otros dos documentos: el que describía lo
desplegado en `104b41d` y el que describía un rediseño del sistema visual, descartado después. El
primero contaba ya el sistema posterior a las observaciones, no el anterior; el segundo documentaba
un diseño que el repositorio ya no tiene y sus capturas «después» se habían tomado contra una imagen
de contenedor anterior al código. Ambos se retiraron en lugar de corregirse, porque su pregunta era
otra. La lección quedó anotada en `.memory/`: antes de capturar, comprobar que la imagen de contenedor
y el commit son el mismo.
