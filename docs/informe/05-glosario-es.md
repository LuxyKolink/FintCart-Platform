# Glosario inglés → español (borrador para la traducción del informe)

> Artefacto de trabajo, no un capítulo. Es la columna española que `00-glosario-y-estilo.md`
> §2 no tiene: allí el término se fija en **inglés** con su definición y su lista «do not use»;
> aquí se fija su **equivalente español** para que la traducción no invente un sinónimo por
> capítulo. Se ejecuta: `node docs/informe/scripts/check-translation.mjs <en.tex> <es.tex>`
> comprueba, para cada fila, que si el capítulo inglés usa el término, el capítulo español
> contiene su equivalente.
>
> **Estado: borrador (2026-11-17).** Las equivalencias son una propuesta mía, no una decisión
> del autor. Revisar la columna 2 antes de traducir el primer capítulo: cambiarla después
> obliga a reescribir los capítulos ya traducidos. Si un término se deja en inglés a propósito,
> la fila se escribe con el mismo valor en las dos columnas y el verificador la ignora.
>
> Las comillas invertidas de la columna 1 marcan comandos o nombres propios: esas filas también
> se ignoran. Los términos van en minúscula; el verificador no distingue mayúsculas.

| English | Español | Nota |
|---|---|---|
| simulator | simulador | El **servicio** Rust. Nunca la calculadora que ejecuta el estudiante. |
| calculator | calculadora | La definición parametrizada que se ejecuta. Nunca «simulador». |
| simulation | simulación | Una corrida guardada, con su `calculator_id` y `calculator_version`. |
| formula engine | motor de fórmulas | Analizador → AST en `JSONB` → evaluador acotado. No «motor de reglas». |
| seed definition | definición semilla | Las diez que trae el producto. No «calculadora por defecto». |
| catalogue entry | entrada del catálogo | Una fila de `calculators` en estado `publicada`. |
| catalogue | catálogo | |
| design token | token de diseño | Propiedad CSS con nombre; la fuente única de un valor. |
| primitive | primitiva | Los 19 componentes de `shared/ui/index.ts`. |
| UI kit | kit de interfaz | Las cinco recreaciones de pantalla de `design/ui_kits/`. |
| student | estudiante | Rol `usuario_final`. No «usuario final» en prosa. |
| editor | editor | La **persona** con rol `editor`. |
| editorial coordinator | coordinador editorial | Rol `coordinador_editorial`; no hereda atribuciones del administrador. |
| administrator | administrador | Rol `administrador`: categorías, indicadores, purga. |
| writing surface | superficie de escritura | La pantalla de redacción (`fc-tiptap-editor`). No «el editor» a secas. |
| quiz | cuestionario | Instrumento con banco de preguntas y umbral de aprobación. |
| quiz session | sesión de cuestionario | Lo que sirve `StartQuizSession`: N preguntas al azar. |
| quiz attempt | intento de cuestionario | Una entrega calificada; `score` es porcentaje sobre 100. |
| simulation history | historial de simulaciones | Las filas que devuelve `ListHistory`. |
| requirement | requisito | `FR-nnn`. |
| criterion | criterio | `SC-nnn`. |
| user story | historia de usuario | `US-n`. |
| gate | barrera | Puerta de calidad que falla en rojo; «puerta» se reserva para el API Gateway. |
| accessibility barrier | barrera de accesibilidad | `frontend/e2e/support/a11y.ts`. |
| design debt | deuda de diseño | Lo que mide `design-debt.mjs`. |
| contract | contrato | Superficie compartida de `contracts/`. |
| migration | migración | Archivo `golang-migrate` emparejado. |
| seed | semilla | Datos iniciales del servicio. |
| deployment | despliegue | |
| evidence | evidencia | |
| measurement | medición | |
| trade-off | compensación | No «trade-off» en prosa española. |
| work package | paquete de trabajo | La unidad en que se repartió el trabajo. |
| end-to-end | de extremo a extremo | Adjetivo de la suite de Playwright. |
| traceability | trazabilidad | |
| formula | fórmula | |
| indicator | indicador | `financial_indicators`: indicador financiero anual. |
| rate limiting | limitación de tasa | Del API Gateway. |
| saga | saga | Patrón de compensación del Orquestador. Se queda en minúscula. |
| gateway | gateway | El API Gateway se escribe «el gateway»; no se traduce. |
| backend | backend | Se queda. |
| frontend | frontend | Se queda. |
| script | script | Se queda: un guion no es un script de shell. |
| linter | linter | Se queda. |
| `build` | compilación; construcción | Como sustantivo, «compilación» cuando nombra la orden (`npm run build`); «construcción» cuando nombra el trabajo de construir el sistema. «Compilar» como verbo. No se comprueba automáticamente: en prosa «build» también es verbo y la barrera acusaría a «builds the images». |
| benchmark | referencia de rendimiento | No «benchmark» en prosa. |
