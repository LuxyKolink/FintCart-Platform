# Cambios de la traducción — lo que se lee y se corrige

El informe español se compone con `./build.sh es` y queda en `main-es.pdf`. Lo que
está traducido hasta hoy: **capítulos 1, 2 y 3** (páginas 8–19) y el **capítulo 15**
de referencias (página 19). Los demás siguen sin traducir.

Para pedir un cambio no hace falta formato: basta con la palabra y su reemplazo,
una por línea. Las filas de la tabla de abajo se pueden llenar a mano mientras se
lee; quien tradujo las aplica al glosario y rehace los capítulos ya traducidos.

| Palabra que aparece | Palabra que prefiero | Dónde la vi (opcional) |
| ------------------- | -------------------- | ---------------------- |
| artefacto           | producto             | (fila de ejemplo: no es una propuesta) |
|                     |                      |                        |
|                     |                      |                        |

## Qué es caro y qué es barato

- **Una palabra del glosario** cambia en todos los capítulos ya traducidos. Hoy son
  tres capítulos: minutos. Con dieciséis: una tarde. Si algo suena mal, decirlo
  pronto es lo único que abarata el trabajo.
- **Una frase suelta** («esto suena a traducción») se arregla cuando sea, sin
  rehacer nada. Pegarla entre comillas y decir qué chirría basta.

## Lo que el verificador ya comprueba, para no gastar tiempo ahí

`node scripts/check-translation.mjs chapters/xx.tex chapters-es/xx.tex` compara
estructura, claves `\cite`/`\ref`/`\label`, cargas de `\code` y `\fcpath`, fórmulas,
URLs y cifras, y avisa de frases que se quedaron en inglés. No juzga si la prosa
suena a un colombiano: eso es exactamente lo que se pide en este documento.
