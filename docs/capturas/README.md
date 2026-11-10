# Capturas de la interfaz

Archivo de pantallas del estado actual del producto: **el diseño original**, restaurado en el
commit que revierte el rediseño. Son capturas de la aplicación corriendo de verdad contra la pila
completa (`dev/up`: Gateway, ocho servicios, bases de datos), no maquetas ni reconstrucciones.

## Por qué estas y no otras

El rediseño se revirtió porque no estaba a la altura. Lo que se conserva aquí es el aspecto que
tiene hoy el producto, y hay una prueba de que es exactamente el desplegado: la compilación de
producción de este árbol produce `main-PFA4HJWB.js` (72 465 B), el mismo bundle que sirve
`fintcart.bucaramanga.upb.edu.co`. Si el hash coincide, la interfaz coincide.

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

## Cuentas

Las de los arneses de prueba, que viven en `frontend/e2e/`:

| Rol | Correo |
|---|---|
| estudiante | `e2e-simvisual-1793567398974@fintcart.test` |
| editor | `e2e-edvisual-1793499048195@fintcart.test` |
| coordinador editorial | `e2e-coord-1793563916425@fintcart.test` |
| administrador | `e2e-admin-1789679498794@fintcart.test` |

La contraseña está en el spec y en los propios tests: es una credencial de desarrollo.

## Dos cosas que conviene saber al mirarlas

- **Los campos de fecha muestran `mm/dd/yyyy`.** Eso lo dibuja el control nativo del navegador que
  captura, no la aplicación: el navegador va con `locale: es-CO`, pero el aspecto interno del
  `<input type="date">` lo decide el sistema, no la página.
- **El catálogo enseña seis artículos**, los de la semilla. La suite e2e crea artículos con nombre
  `Artículo E2E <marca de tiempo>` y los deja en la base; se borraron antes de capturar para que la
  carpeta no enseñe basura de pruebas.
