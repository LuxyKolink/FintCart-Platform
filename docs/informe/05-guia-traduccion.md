# Guía de traducción del informe (inglés → español)

> Artefacto de trabajo, no un capítulo. Responde a la propuesta que el autor trajo el 2026-11-17
> (guardada tal cual en `refs/propuesta-traduccion-externa.md`): **se puede trabajar con ella,
> pero la mitad de su fontanería aquí ya está hecha o no aplica**, y la otra mitad ya está montada
> en este repositorio. Este documento dice qué se usa, qué se descarta, qué decide el autor y en
> qué orden se ejecuta. Estado del andamiaje: verificado el 2026-11-17 (`--selftest` en verde,
> `./build.sh` en 92 páginas, `./build.sh es` compila las 92 páginas con el mismo contenido).

## 1. Veredicto

La idea central de la propuesta — **partir el documento en unidades, traducir de una en una y
verificar cada par con un programa que compara estructura, comandos, claves, matemáticas y
números** — es la correcta, y es la única forma de traducir 37 000 palabras sin que se pierda un
`\cite` en silencio. Se adopta entera.

Lo que **no** se adopta es su fontanería, porque esta tesis no es un `thesis.tex` monolítico:

| La propuesta pide | Aquí ya existe | Consecuencia |
|---|---|---|
| `split_tex.py`: partir el documento en trozos | `chapters/*.tex`, 16 archivos, cada uno con `% TRANSLATION UNIT` | **No se parte nada.** La unidad de traducción ya está definida y versionada. |
| `preamble_es.tex`: traducir el preámbulo a mano | `preamble/packages.tex:19` ya carga `[spanish, es-noshorthands, main=english]`; el front matter ya es español (`preamble/upb-strings.tex`) | **No se traduce el preámbulo.** Cero. Solo cambia qué lengua selecciona el cuerpo. |
| `babel` con `spanish` «reemplazando la opción inglesa» | Las dos lenguas están cargadas; `main-es.tex` solo elige | Un `\newcommand`. |
| `assemble.py`: pegar los trozos en `main_es.tex` | `main-body.tex` + `\include` + `main-es.tex` | El build ES sale del mismo preámbulo, sin pegar texto. |
| `glossary.md` generado por el modelo y revisado | `00-glosario-y-estilo.md` §2 fija término y «do not use» en inglés; falta la columna española | Se añade `05-glosario-es.md` (borrador mío, el autor lo revisa). |
| `AGENTS.md` con las reglas en el proyecto | `CLAUDE.md` ya se carga en cada sesión | Las reglas viven en la skill (`.agents/skills/translate-chapter/SKILL.md`), que es donde se leen. |
| Python + pytest para el verificador | Los verificadores del informe ya son `.mjs` (`prose-barrier`, `verify-citations`, `design-debt`) y corren en `barriers.yml` | Se escribe en Node: un solo lenguaje de verificación, cero dependencias nuevas. |
| `latexmk -pdf` local | `docs/informe/build.sh` compila en Docker `texlive/texlive:latest` | `./build.sh es`. Nada de instalar TeX Live. |

Lo que la propuesta acierta a señalar y hay que respetar igual: **el verificador compara
estructura, no significado**; las tablas y los `lstlisting` son donde una traducción se rompe; y
el resumen, la introducción y las conclusiones hay que leerlas a mano porque nadie más las va a
leer.

## 2. Qué se ha construido (y por qué así)

| Archivo | Qué hace |
|---|---|
| `scripts/check-translation.mjs` | Compara un capítulo inglés con su traducción: entornos, secciones, claves de `\cite`/`\ref`/`\label`, carga de `\fcpath`/`\code`/`\verb`, segmentos matemáticos, URLs, números (los separadores se ignoran: `65.01` y `65,01` son el mismo número), llaves desequilibradas, proporción de palabras y **frases que se quedaron en inglés**. Además impone `05-glosario-es.md`. Tiene `--selftest`: un par correcto debe pasar y uno roto debe fallar por cinco razones concretas. |
| `05-glosario-es.md` | La columna española del glosario. **Borrador**: revisarlo antes del primer capítulo. |
| `main-body.tex` | El cuerpo del documento, único. Lo incluyen las dos raíces. |
| `main-es.tex` | Raíz española: `\fcChapters = chapters-es`, `\fcBodyLanguage = spanish`. |
| `main.tex` | Raíz inglesa. Quedó en 3 líneas: `\documentclass` + `\input{main-body}`. Compila idéntico (92 páginas, mismas 3 cajas desbordadas). |
| `build.sh es` | Compila `main-es.tex`. Las banderas se combinan: `./build.sh es force`. |
| `.agents/skills/translate-chapter/SKILL.md` | El procedimiento, para que cada capítulo se traduzca con el mismo contrato. |

Verificado hoy: `--selftest` OK; `--all` informa «0 de 16 traducidos»; el build inglés sigue en 92
páginas con las mismas tres cajas desbordadas; el build español compila las 92 páginas con
`chapters-es/` apuntando a los capítulos ingleses (prueba de que `\include{\fcChapters/…}` expande
y de que babel cambia de lengua), y luego se retiró ese enlace.

## 3. Lo que decide el autor antes de empezar

1. **Coma decimal.** Recomiendo sí: `65,01 \%`, `13,73:1`, miles con punto (`1.472`). El
   verificador tolera las dos formas, así que no bloquea; lo que no tolera es que un número
   desaparezca. Si se decide mantener el punto decimal inglés, hay que decirlo aquí y no
   discutirlo capítulo a capítulo.
2. **Variedad de español.** Recomiendo **español colombiano, registro impersonal** («se realizó»,
   «se propone», «se midió»), sin voseo y sin «vosotros». Es la variedad de la universidad y la del
   resto del informe (portadas, resumen, `upb-strings.tex`). `babel` no cambia de diccionario de
   separación por región: la variedad es una decisión de prosa, no de paquete.
3. **El glosario.** `05-glosario-es.md` es mío y hay 47 filas. Las que importan son las seis
   primeras: `simulator`/`calculator`, `quiz`, `primitive`, `design token`, `student`. Cambiar una
   equivalencia después de traducir seis capítulos es reescribir seis capítulos.

## 4. El flujo, capítulo por capítulo

```bash
# 0. El verificador funciona (una vez)
node docs/informe/scripts/check-translation.mjs --selftest

# 1. Traducir un capítulo (dentro de pi, desde la raíz del repo)
/skill:translate-chapter 03-objetivos.tex

# 2. El verificador, por si acaso (la skill ya lo corre)
node docs/informe/scripts/check-translation.mjs \
  docs/informe/chapters/03-objetivos.tex docs/informe/chapters-es/03-objetivos.tex

# 3. Revisar el par a mano: que no se haya perdido una frase
#    ni una tabla. El verificador no juzga el sentido.

# 4. Ver el español en el PDF, no en el .tex
#    (con \includeonly, ver abajo)
./build.sh es
```

Mientras no estén los 16 capítulos, `main-es.tex` no compila entero. Para ver un capítulo en su
sitio:

```
% en main-body.tex, descomentar y ajustar:
\includeonly{\fcChapters/03-objetivos}
```

y `cp chapters-es/03-objetivos.tex` debe existir. **Acordarse de volver a comentar `\includeonly`
antes de compilar el informe completo**: es el error que deja un PDF de 8 páginas creyéndolo de 92.

## 5. Orden de trabajo (de menor a mayor riesgo)

| Orden | Archivo | Por qué ahí |
|---|---|---|
| 1 | `15-referencias.tex` | 20 líneas, sin prosa. Valida la tubería. |
| 2 | `03-objetivos.tex` | Prosa corta con `\cite` y listas. Valida claves y entornos. |
| 3 | `01-planteamiento.tex` | Prosa larga sin tablas. Valida el registro. |
| 4 | `13-evaluacion.tex` y `14-conclusiones.tex` | Los lee el evaluador primero. |
| 5 | `06`, `07`, `08` | Densos en tablas y en vocabulario del glosario. |
| 6 | `09`, `10`, `11`, `12` | Largos, con figuras y cifras que no pueden cambiar. |
| 7 | `16-anexos.tex` | Formulario de consentimiento: tiene los `\todo` pendientes del autor. |

Cada capítulo: commit propio (`docs(informe-es): capítulo 03`) para que un desastre se pueda
revertir sin arrastrar los demás.

## 6. Qué no se toca al traducir

- **Títulos de `\section{}`**: ya están en español canónico (`00-glosario-y-estilo.md` §1). Si se
  «traducen», se cambian por sinónimos y se rompe la numeración del índice respecto del inglés.
- **El preámbulo, el glosario inglés, `refs/referencias.bib`** y los títulos de obras citadas.
- **`\fcpath`, `\code`, `\verb`**: código. Si el verificador dice que cambió, se cambió mal.
- **Cifras, unidades, `\%`** y todo lo que esté en matemáticas.
- **Los comentarios `%`**: el verificador los ignora, y `% TRANSLATION UNIT` debe sobrevivir para
  que se sepa qué archivo era.
- **Las capturas de pantalla**: la interfaz ya está en español; no hay que regenerar nada.

## 7. Riesgos conocidos, con su antídoto

| Riesgo | Antídoto |
|---|---|
| Una frase se acorta «para que suene mejor» y el verificador no lo ve | Leer a mano resumen, introducción y conclusiones. Es el 20 % que se evalúa. |
| Una tabla se desalinea al alargarse las celdas | Revisar el PDF: `grep -c "Overfull" main-es.log` y comparar con el inglés (hoy: 3). |
| Comillas: `es-noshorthands` está activo, así que `"` no es una comilla tipográfica | Usar `\enquote{}` siempre; con `spanish` produce «», que es lo correcto en español. |
| Palabras dentro de `\mathrm{}` no se comprueban (solo se ignoran las de `\text{}`) | Revisar a ojo los bloques de fórmula del capítulo 07. |
| El glosario marca como error un término que solo aparece dentro de una ruta de código | Es un falso positivo del verificador: se anota y se sigue; si se repite, se ajusta el glosario. |
| Traducir en una sola sesión larga deriva el registro | Un capítulo por sesión, commit por capítulo, `/reload` si el agente empieza a mezclar términos. |

## 8. Estimación honesta

37 000 palabras, 16 archivos. La traducción en sí es la parte rápida; lo caro es revisar tablas y
cifras. Por capítulo: ~10-15 min de traducción asistida y ~10 min de lectura comparada. Total del
agente: 4-6 h. Revisión humana del autor: 2-3 días de trabajo real, que es exactamente lo que
`00-plan.md:342` estimó («3-4 días de trabajo del autor»). **Nada de esto acorta la validación
humana pendiente del capítulo 13**: son cosas distintas y la segunda sigue vacía.

## 9. Cierre

```bash
node docs/informe/scripts/check-translation.mjs --all   # 16 de 16, 0 hallazgos
node docs/informe/scripts/prose-barrier.mjs             # glosario y estilo del inglés
./build.sh es                                           # 92 páginas
grep -c "Overfull" main-es.log                          # 3, como el inglés
grep -c "??" /dev/null; pdftotext main-es.log 2>/dev/null | head -0
node docs/informe/scripts/check-translation.mjs --selftest
```

Y a mano: resumen, portada, título, índice, primeras páginas de cada capítulo, y las cinco
conclusiones. **El verificador no aprueba la traducción; solo demuestra que no perdió nada por el
camino.**
