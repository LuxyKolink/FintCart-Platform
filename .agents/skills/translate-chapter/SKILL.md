---
name: translate-chapter
description: Traduce un capítulo del informe UPB de inglés a español y lo verifica con check-translation.mjs. Úsala al traducir cualquier archivo de docs/informe/chapters/ hacia docs/informe/chapters-es/.
---

# Traducir un capítulo del informe

Entrada: un nombre de archivo de `docs/informe/chapters/`, por ejemplo `03-objetivos.tex`.
Referencia completa del flujo: `docs/informe/05-guia-traduccion.md`.

## Procedimiento

1. **Lee el contrato, no lo improvises.**
   - `docs/informe/05-glosario-es.md` — equivalencia obligatoria de cada término.
   - `docs/informe/00-glosario-y-estilo.md` §1 — la prosa del cuerpo va en inglés salvo en esta
     traducción; los títulos de `\section{}` **ya están en español canónico y no se traducen**.
   - `docs/informe/chapters/<archivo>` — el original, entero. Los comentarios `%` no se traducen.

2. **Escribe `docs/informe/chapters-es/<archivo>`** — el mismo nombre, sin excepciones.

3. **Verifica:**
   ```bash
   node docs/informe/scripts/check-translation.mjs \
     docs/informe/chapters/<archivo> docs/informe/chapters-es/<archivo>
   ```
   Itera corrigiendo **solo** el archivo español hasta que imprima `OK` (los `WARN` de proporción
   de palabras y de frases en inglés también se corrigen). Si un hallazgo es un falso positivo
   demostrable —un término del glosario que solo aparece dentro de una ruta de código, por
   ejemplo—, déjalo y dilo en la respuesta.

4. **Commit propio:** `docs(informe-es): capítulo <nn>`. Un capítulo, un commit.

5. **Responde en tres líneas como máximo:** archivo escrito · resultado del verificador · términos
   del glosario que no encajaban.

## Reglas duras

- **No toques** `docs/informe/chapters/` (el original), el preámbulo, `main-body.tex`,
  `refs/referencias.bib` ni `05-glosario-es.md`. Si el glosario no sirve, se dice; no se edita.
- **No cambies** comandos, claves de `\cite`/`\ref`/`\label`, rutas de `\includegraphics`/`\input`,
  el contenido de `\fcpath`/`\code`/`\verb`, URLs, matemáticas, números, unidades ni nombres de
  productos. Un `\cite` perdido no se ve en el PDF: se ve en el verificador.
- **No traduzcas** los títulos de `\section{}` / `\subsection{}`: ya están en español y son la
  numeración canónica del índice.
- **Traduce todo el archivo**, incluido el último párrafo y los pies de figura y de tabla.
  Resumir una frase para que «suene mejor» es el error que ningún verificador detecta.
- **Registro:** español colombiano, impersonal («se realizó», «se midió», «se propone»), sin
  voseo, sin primera persona salvo donde el original la tenga.
- **Comillas:** siempre `\enquote{…}`. Nunca comillas rectas: `es-noshorthands` está activo y una
  comilla recta no se convierte en tipográfica.
- **Tablas:** al alargarse las celdas hay que revisar el PDF (`./build.sh es`), no solo el `.tex`.
- **Nada de contenido nuevo.** Ni una nota al pie, ni un ejemplo, ni un «en resumen».

## Cómo probar un capítulo suelto sin compilar los 16

```
% en docs/informe/main-body.tex
\includeonly{\fcChapters/03-objetivos}
```
y `./build.sh es`. Acordarse de volver a comentarlo: con `\includeonly` activo, el PDF que sale
no es el informe.
