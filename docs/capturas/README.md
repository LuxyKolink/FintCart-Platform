# Capturas de la interfaz

Archivo de pantallas del estado entregado del producto: la aplicación corriendo de verdad contra la
pila completa (`dev/up`: Gateway, ocho servicios, bases de datos), no maquetas ni reconstrucciones.

## Qué documenta

El árbol de trabajo al cierre del feature de diseño: la identidad cálida con un solo acento, la capa
de tokens, y las pantallas ya reparadas por la vuelta de trece observaciones —navegación agrupada con
estado activo, catálogo en filas con miniatura 2:1, constructor de calculadoras en dos columnas con
panel de resumen, cuestionario de una pregunta por paso, perfil en cuatro bloques y marco editorial
de una sola superficie de escritura.

No documenta el despliegue. La compilación de producción de este árbol es
`main-GKIAFM3R.js` (77 468 B); el sitio `fintcart.bucaramanga.upb.edu.co` sirve todavía el bundle
anterior, porque no se ha vuelto a desplegar desde la vuelta de diseño. Comparar la aplicación
desplegada con estas capturas es trabajo del capítulo de despliegue, y hasta entonces la diferencia
es un dato, no un defecto de este archivo.

## Qué hay

| Carpeta | Qué es | Cuántas |
|---|---|---|
| `escritorio/` | Una captura por pantalla y por rol, 1440×900 | 18 |
| `movil/` | Las mismas pantallas clave a 390×844, página completa | 3 |
| `anchos/` | La rejilla que genera la propia suite e2e a 360, 480, 768, 1024 y 1280 px, página completa | 115 |

Las imágenes están a **factor 2** (2880×1800 en escritorio): miden el doble de píxeles que su
tamaño en CSS, que es lo que las hace legibles al imprimirlas o al hacer zoom.

Roles cubiertos: anónimo (acceso), estudiante (catálogo, artículo, cuestionario, simuladores,
resultado, progreso, perfil, notificaciones), editor (editorial, borradores, mis calculadoras,
constructor), coordinador editorial (revisión, curaduría) y administrador (categorías,
indicadores).

## Cómo se regeneran

Con la pila levantada (`./dev/up`, `./dev/migrate`, `./dev/seed`) y desde la raíz del repo:

```bash
node docs/capturas/capturar.mjs docs/capturas/pantallas.json
```

`pantallas.json` es la lista de pantallas —ruta, rol, tamaño, pasos previos—, así que añadir una
pantalla es añadir una entrada, no reescribir un script. Las capturas de `anchos/` no las produce
este script sino la suite:

```bash
cd frontend && npm run e2e
# deja las imágenes en frontend/test-results/visual/ y de ahí se copian a anchos/
```

Dos trampas del arnés, ambas ya resueltas en `capturar.mjs` y ambas capaces de mentir:

- **La página completa y `position: sticky` no se llevan.** El cosido pinta la capa pegajosa una sola
  vez y sigue desplazando el documento debajo, así que el panel lateral del constructor salía
  cortado arriba y abajo. Medido en el navegador, el panel estaba entero: 749 px de alto, todos sus
  hijos dentro. El defecto era del instrumento. Antes de cada captura el script neutraliza
  `position: sticky` y `position: fixed` con una clase temporal, que es lo único del archivo que no
  es la aplicación.
- **Cada corrida de Playwright vacía `test-results/`.** Si se ejecuta un solo spec después de la
  suite completa, las 115 imágenes de la rejilla se pierden: hay que correr la suite entera y copiar
  inmediatamente.

## Cuentas

Las de los arneses de prueba, que viven en `frontend/e2e/`:

| Rol | Correo |
|---|---|
| estudiante | `e2e-simvisual-1793567398974@fintcart.test` |
| editor | `e2e-edvisual-1793499048195@fintcart.test` |
| coordinador editorial | `e2e-coord-1793563916425@fintcart.test` |
| administrador | `e2e-admin-1789679498794@fintcart.test` |

La contraseña está en el spec y en los propios tests: es una credencial de desarrollo.

## Cuatro cosas que conviene saber al mirarlas

- **Los campos de fecha muestran `mm/dd/yyyy`.** Eso lo dibuja el control nativo del navegador que
  captura, no la aplicación: el navegador va con `locale: es-CO`, pero el aspecto interno del
  `<input type="date">` lo decide el sistema, no la página.
- **El catálogo enseña los siete artículos de la semilla.** La suite e2e crea artículos con nombre
  `Artículo …` y los deja en la base; se borraron antes de capturar para que la carpeta no enseñe
  basura de pruebas.
- **Ningún artículo sembrado tiene portada**, así que las miniaturas 2:1 de las filas son la
  invención de categoría —tinte más inicial—, que es justamente el caso que el diseño tenía que
  resolver sin parecer una imagen rota. La única captura con portada real es la del editor, cuando
  se sube una.
- **El cuestionario sirve una pregunta por paso**, con la posición anunciada y un repaso antes de
  enviar; el progreso es una barra y no una lista de preguntas, así que la captura de una sola
  pantalla no deja ver el total. El total sí está escrito: «Pregunta 1 de 3».
