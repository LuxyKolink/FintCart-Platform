import { Component, ElementRef, OnInit, computed, inject, signal } from '@angular/core';
import { FormArray, FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { Location } from '@angular/common';
import { ActivatedRoute } from '@angular/router';
import { debounceTime, distinctUntilChanged } from 'rxjs';

import {
  BadgeComponent,
  BadgeTone,
  BannerComponent,
  ButtonComponent,
  CheckboxComponent,
  ErrorStateComponent,
  InputComponent,
  LinkButtonComponent,
  ModuleBoxComponent,
  SelectComponent,
  SkeletonComponent,
} from '../../../shared/ui';
import { CalculatorError, CalculatorsApiService } from '../calculators-api.service';
import {
  Calculator,
  CalculatorInputType,
  DefinitionIssue,
  calculatorStateHelp,
  calculatorStateLabel,
  calculatorStateTone,
} from '../calculator.types';
import { FORMULA_HELP } from './formula-help';
import {
  CalculatorDraft,
  INPUT_TYPE_OPTIONS,
  UNIT_SUGGESTIONS,
  draftFrom,
  emptyDraft,
  emptyInput,
  emptyResult,
  emptyRule,
  issueControlPath,
  toWriteBody,
} from './builder.types';

type LoadState = 'loading' | 'ready' | 'error';
type SaveState = 'idle' | 'saving' | 'saved';

/** Cuánto se espera tras la última tecla antes de preguntarle al servidor (FR-046). */
const LIVE_VALIDATION_MS = 400;

/**
 * Cómo se nombra un tipo de dato en el resumen del panel, en singular y en plural.
 *
 * El vocabulario del contrato (`monto`, `tasa`, `entero`) no se enseña nunca tal cual al autor:
 * lo que lee es «2 montos y 1 tasa», que es lo que le diría un colega.
 */
const TIPO_EN_PROSA: Record<CalculatorInputType, [string, string]> = {
  monto: ['monto', 'montos'],
  tasa: ['tasa', 'tasas'],
  entero: ['entero', 'enteros'],
};

/**
 * El resumen en castellano de lo que la calculadora es: «Pide 3 datos — 2 montos y 1 tasa.
 * Devuelve 2 resultados.»
 *
 * Se cuenta lo que tiene CLAVE, no lo que tiene fila: el constructor nace con una fila de cada
 * lista para que haya dónde escribir, y contarla daría un «pide 1 dato» que nadie ha pedido. Y se
 * cuenta por tipo porque dos montos y una tasa describen una calculadora y tres datos no.
 */
function resumirDefinicion(draft: CalculatorDraft): string {
  const datos = draft.inputs.filter((fila) => fila.key.trim() !== '');
  const salidas = draft.outputs.filter((fila) => fila.key.trim() !== '');
  const reglas = draft.validations.filter((fila) => fila.expression.trim() !== '');

  const partes: string[] = [];

  if (datos.length === 0) {
    partes.push('Todavía no pide ningún dato.');
  } else {
    const cuenta = new Map<CalculatorInputType, number>();
    for (const fila of datos) {
      cuenta.set(fila.type, (cuenta.get(fila.type) ?? 0) + 1);
    }
    const porTipo = [...cuenta.entries()].map(([tipo, total]) => {
      const [singular, plural] = TIPO_EN_PROSA[tipo];
      return `${total} ${total === 1 ? singular : plural}`;
    });
    const detalle =
      porTipo.length === 1
        ? porTipo[0]
        : `${porTipo.slice(0, -1).join(', ')} y ${porTipo[porTipo.length - 1]}`;
    partes.push(`Pide ${datos.length} ${datos.length === 1 ? 'dato' : 'datos'} — ${detalle}.`);
  }

  partes.push(
    salidas.length === 0
      ? 'Todavía no devuelve ningún resultado.'
      : `Devuelve ${salidas.length} ${salidas.length === 1 ? 'resultado' : 'resultados'}.`,
  );

  if (reglas.length > 0) {
    partes.push(`Impone ${reglas.length} ${reglas.length === 1 ? 'regla' : 'reglas'}.`);
  }

  return partes.join(' ');
}

/**
 * Constructor visual de calculadoras (T097, FR-043…FR-046).
 *
 * ## Qué se decide aquí y qué se decide en el servidor
 *
 * Aquí no se decide si una definición es válida. El analizador vive en el Simulador, y **esta
 * pantalla pregunta**: manda la definición a `POST /calculators/validate` y enseña lo que
 * responde, con la ubicación de cada problema resaltando su campo. Duplicar aquí las reglas
 * —qué funciones existen, qué referencias son válidas, si una tasa puede ser negativa— sería
 * tener dos analizadores que se desincronizan, y el del cliente siempre sería el equivocado.
 *
 * ## Por qué la comprobación en vivo va con retardo
 *
 * Cada tecla es un cambio de definición, y validar en cada una mandaría una petición por pulsación
 * —escribir «presupuesto» son once—. Con 400 ms de retardo se manda una sola vez, cuando el autor
 * se detiene, y `distinctUntilChanged` evita repetir la misma consulta si vuelve al estado
 * anterior. El retardo no cambia QUÉ se pregunta, solo cuándo.
 *
 * ## Guardar no publica
 *
 * Una calculadora nace `privada` (FR-051) y editar una publicada **no cambia lo que el catálogo
 * sirve**: crea una versión nueva que sigue privada hasta que un coordinador la apruebe
 * (FR-052). La pantalla lo dice en el sitio donde importa —al guardar una que ya está
 * publicada—, porque es lo que evita el malentendido de creer que se acaba de cambiar el
 * catálogo.
 */
@Component({
  selector: 'fc-calculator-builder',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    BadgeComponent,
    BannerComponent,
    ButtonComponent,
    ErrorStateComponent,
    InputComponent,
    LinkButtonComponent,
    ModuleBoxComponent,
    SelectComponent,
    SkeletonComponent,
    CheckboxComponent,
  ],
  templateUrl: './builder.component.html',
  styles: `
    :host {
      display: block;
    }

    /* Dos zonas: la definición a la izquierda y el panel que la acompaña a la derecha.
       El panel NO es un adorno lateral: es donde vive lo que el autor necesita mientras
       escribe —el resumen de lo que está definiendo, el veredicto del servidor y las
       claves que puede insertar—, así que se queda pegado al scroll en vez de quedarse
       al final de una pantalla larga, que es donde ya no se lee. */
    .fc-build__marco {
      display: grid;
      grid-template-columns: minmax(0, 1fr) minmax(18rem, 22rem);
      align-items: start;
      gap: var(--space-4);
      max-width: var(--content-max);
    }

    .fc-build__definicion {
      display: flex;
      flex-direction: column;
      gap: var(--space-4);
      min-width: 0;
    }

    .fc-build__lateral {
      position: sticky;
      top: var(--space-4);
      display: flex;
      flex-direction: column;
      gap: var(--space-3);
      align-self: start;
      min-width: 0;
    }

    /* --bp-lg (1024px): una sola columna. El panel deja de ser pegajoso y pasa a ir
       DESPUÉS de la definición, a todo el ancho — nunca más estrecho que el formulario,
       que es lo que lo haría ilegible en una tableta. */
    @media (max-width: 1023.98px) {
      .fc-build__marco {
        grid-template-columns: minmax(0, 1fr);
      }
      .fc-build__lateral {
        position: static;
        top: auto;
      }
    }

    /* El resumen en castellano de lo que la calculadora es. Va sobre el panel y no dentro
       de una caja: fc-module-box se usa en las pruebas como ámbito de búsqueda por su
       título, y un texto suelto ahí dentro cambiaría el ámbito de «Resultados». */
    .fc-build__resumen {
      margin: 0;
      padding: var(--space-3);
      border-left: var(--border-accent) solid var(--brand-accent);
      border-radius: var(--radius-md);
      background: var(--surface-sunken);
      color: var(--text-body);
      font-size: var(--fs-sm);
      line-height: var(--lh-normal);
    }

    .fc-build__rejilla {
      display: grid;
      gap: var(--space-3);
      grid-template-columns: repeat(auto-fit, minmax(14rem, 1fr));
    }

    .fc-build__lista {
      display: flex;
      flex-direction: column;
      gap: var(--space-3);
    }

    /* El alta de una fila va al pie de su lista: es donde se acaba de leer la última ficha. */
    .fc-build__alta {
      margin-top: var(--space-3);
    }

    /* Una fila repetida es una FICHA, no una rejilla de siete campos sueltos: se lee como
       una entidad —un dato, una regla, un resultado— con su cabecera y sus grupos. */
    .fc-build__ficha {
      display: flex;
      flex-direction: column;
      gap: var(--space-3);
      padding: var(--space-3);
      border: var(--border-hairline) solid var(--border-subtle);
      border-left: var(--border-accent) solid var(--border-strong);
      border-radius: var(--radius-md);
      background: var(--surface-sunken);
    }

    /* La ficha donde se está escribiendo la fórmula se marca con el acento de marca: es el
       destino de las claves que se insertan desde el panel. */
    .fc-build__ficha--activa {
      border-left-color: var(--brand-primary);
      background: var(--surface-card);
    }

    .fc-build__ficha-cabecera {
      display: flex;
      align-items: baseline;
      gap: var(--space-2);
      flex-wrap: wrap;
    }

    .fc-build__ficha-titulo {
      margin: 0;
      font-size: var(--fs-sm);
      font-weight: var(--fw-bold);
      color: var(--text-strong);
    }

    /* La clave que hay escrita ahora mismo, en mono: es el nombre que usan las fórmulas y
       el que aparece en el panel, así que conviene verlo en la cabecera. */
    .fc-build__ficha-pista {
      font-family: var(--font-mono);
      font-size: var(--fs-xs);
      color: var(--text-muted);
    }

    .fc-build__ficha-quitar {
      margin-left: auto;
    }

    /* Sub-bloques semánticos dentro de la ficha: identidad del dato / rango. Las etiquetas
       cortas de cada control siguen siendo las del formulario; esto solo dice a qué
       pertenece el grupo, sin repetir la misma palabra siete veces. */
    .fc-build__grupo {
      display: grid;
      gap: var(--space-2);
      grid-template-columns: repeat(auto-fit, minmax(9rem, 1fr));
      align-items: end;
    }

    .fc-build__grupo-titulo {
      grid-column: 1 / -1;
      margin: 0;
      font-size: var(--fs-2xs);
      font-weight: var(--fw-bold);
      letter-spacing: var(--ls-caps);
      text-transform: uppercase;
      color: var(--text-muted);
    }

    .fc-build__obligatorio {
      align-self: end;
    }

    /* La fórmula es el objeto importante de la ficha de un resultado: ocupa la línea entera
       y las claves se insertan justo debajo, donde está el foco. */
    .fc-build__formula {
      display: flex;
      flex-direction: column;
      gap: var(--space-2);
    }

    .fc-build__claves {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: var(--space-1);
    }

    .fc-build__claves-titulo {
      font-size: var(--fs-2xs);
      font-weight: var(--fw-bold);
      letter-spacing: var(--ls-caps);
      text-transform: uppercase;
      color: var(--text-muted);
    }

    .fc-build__clave-mono {
      font-family: var(--font-mono);
    }

    /* Lo que dice el nombre accesible y no se ve. Mismo patrón que el campo de archivo del
       editor: el texto existe para quien usa un lector y no ocupa sitio para quien no. */
    .fc-build__solo-lectores {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip-path: inset(50%);
      white-space: nowrap;
    }

    .fc-build__validacion {
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      gap: var(--space-2);
    }

    .fc-build__validacion-texto {
      color: var(--text-body);
      font-size: var(--fs-sm);
      line-height: var(--lh-normal);
    }

    .fc-build__avisos {
      display: flex;
      flex-direction: column;
      gap: var(--space-2);
      margin: 0;
      padding: 0;
      list-style: none;
    }

    .fc-build__aviso {
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      gap: var(--space-1);
      padding: var(--space-2);
      border-radius: var(--radius-sm);
      background: var(--surface-sunken);
      font-size: var(--fs-sm);
      line-height: var(--lh-normal);
      color: var(--text-body);
    }

    /* La ruta es la del contrato —outputs[0].expression— y va en mono: es lo que el autor
       pega en un informe, y lo que el servidor señala. */
    .fc-build__ubicacion {
      font-family: var(--font-mono);
      font-size: var(--fs-xs);
      color: var(--danger);
    }

    .fc-build__panel-titulo {
      margin: 0;
      font-size: var(--fs-2xs);
      font-weight: var(--fw-bold);
      letter-spacing: var(--ls-caps);
      text-transform: uppercase;
      color: var(--text-muted);
    }

    .fc-build__claves-lista {
      display: flex;
      flex-direction: column;
      gap: var(--space-1);
      margin: 0;
      padding: 0;
      list-style: none;
    }

    .fc-build__clave {
      display: flex;
      align-items: center;
      gap: var(--space-2);
    }

    .fc-build__clave-origen {
      color: var(--text-faint);
      font-size: var(--fs-2xs);
    }

    .fc-build__funciones {
      display: flex;
      flex-direction: column;
      gap: var(--space-2);
      margin: 0;
      padding: 0;
      list-style: none;
    }

    .fc-build__funcion {
      display: flex;
      flex-direction: column;
      gap: var(--space-1);
      color: var(--text-body);
      font-size: var(--fs-sm);
      line-height: var(--lh-normal);
    }

    .fc-build__firma {
      font-family: var(--font-mono);
      font-weight: var(--fw-semibold);
      color: var(--text-strong);
    }

    .fc-build__advertencia {
      color: var(--text-faint);
    }

    .fc-build__nota {
      margin: 0;
      color: var(--text-muted);
      font-size: var(--fs-sm);
      line-height: var(--lh-normal);
    }

    .fc-build__acciones {
      display: flex;
      gap: var(--space-2);
      flex-wrap: wrap;
      align-items: center;
    }

    .fc-build__estado {
      display: flex;
      gap: var(--space-2);
      align-items: center;
      flex-wrap: wrap;
    }

    .fc-build__estado-nota {
      color: var(--text-muted);
      font-size: var(--fs-sm);
    }
  `,
})
export class CalculatorBuilderComponent implements OnInit {
  private readonly api = inject(CalculatorsApiService);
  private readonly route = inject(ActivatedRoute);
  private readonly location = inject(Location);
  /** Para llevar la vista al campo que señala un problema, sin tocar su valor. */
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  protected readonly state = signal<LoadState>('ready');
  protected readonly save = signal<SaveState>('idle');
  protected readonly issues = signal<DefinitionIssue[]>([]);
  protected readonly valid = signal<boolean | null>(null);
  protected readonly errorMessage = signal<string | null>(null);
  protected readonly notice = signal<string | null>(null);
  /** La calculadora que se edita, o `null` si es nueva. */
  protected readonly editing = signal<Calculator | null>(null);
  /** Se guardó y ya tiene identificador: es lo que permite ofrecer «ver y ejecutar». */
  protected readonly savedId = signal<string | null>(null);

  protected readonly typeOptions = INPUT_TYPE_OPTIONS.map((option) => ({
    value: option.value,
    label: option.label,
  }));
  protected readonly unitOptions = UNIT_SUGGESTIONS.map((unit) => ({ value: unit, label: unit }));

  /**
   * La ayuda del lenguaje, para el módulo de resultados (T160).
   *
   * Es la mitad que más se equivoca quien escribe una fórmula: `pot` y `potd` se parecen en el
   * nombre y no en lo que hacen, y elegir la segunda «por si acaso» cambia una cuenta exacta por
   * una aproximada sin que nada lo advierta. El texto sale de `formula-help.ts`, y su coherencia
   * con `Function::help()` del Simulador la comprueba `scripts/formula-help.mjs` en `npm run lint`.
   */
  protected readonly formulaHelp = FORMULA_HELP;
  protected readonly canSave = computed(() => this.save() !== 'saving' && this.state() === 'ready');

  protected readonly form = new FormGroup({
    name: new FormControl('', { nonNullable: true, validators: [Validators.required] }),
    description: new FormControl('', { nonNullable: true }),
    inputs: new FormArray<FormGroup>([]),
    validations: new FormArray<FormGroup>([]),
    outputs: new FormArray<FormGroup>([]),
  });

  /**
   * El latido del formulario.
   *
   * `computed` memoriza, y `FormGroup.getRawValue()` no es una señal: sin algo que cambie, el
   * resumen del panel se quedaría con los datos de la primera pulsación. Este contador sube con
   * cada emisión de `valueChanges` y es de lo único que depende lo que se calcula leyendo el
   * formulario.
   */
  private readonly latido = signal(0);

  /** El borrador tal como está escrito ahora mismo, como señal (ver `readDraft`). */
  private readonly borrador = computed<CalculatorDraft>(() => {
    this.latido();
    return this.readDraft();
  });

  /** Lo que la calculadora es, en una frase, para el panel: se recalcula al escribir. */
  protected readonly resumen = computed(() => resumirDefinicion(this.borrador()));

  /**
   * Las claves que una fórmula puede referenciar, con su procedencia.
   *
   * Salen de las dos listas del propio formulario —las claves de los datos y las de los
   * resultados—, así que la lista no puede discrepar de lo que la definición declara: si una
   * clave está aquí, existe.
   */
  protected readonly claves = computed<{ key: string; origen: string }[]>(() => {
    const draft = this.borrador();
    const datos = draft.inputs
      .filter((fila) => fila.key.trim() !== '')
      .map((fila) => ({ key: fila.key.trim(), origen: `dato · ${fila.type}` }));
    const salidas = draft.outputs
      .filter((fila) => fila.key.trim() !== '')
      .map((fila) => ({ key: fila.key.trim(), origen: 'salida' }));
    return [...datos, ...salidas];
  });

  /** Solo las claves de los datos: son las que se insertan junto al campo de la fórmula. */
  protected readonly clavesDeDatos = computed(() =>
    this.claves()
      .filter((clave) => clave.origen !== 'salida')
      .map((clave) => clave.key),
  );

  /**
   * Los indicadores que la calculadora ya usa, sin la arroba.
   *
   * `indicators_used` viene con la calculadora y es lo único que el cliente sabe de indicadores
   * sin preguntar por ellos: el catálogo de vigencias no llega al constructor por ningún endpoint.
   * Por eso la lista se ofrece como memoria de lo ya usado y no como catálogo: inventar nombres
   * de indicadores sería peor que decir cómo se escriben.
   */
  protected readonly indicadores = computed(() =>
    (this.editing()?.indicators_used ?? []).map((nombre) => nombre.replace(/^@/, '')),
  );

  /**
   * En qué fórmula se insertan las claves del panel.
   *
   * Es un control propio y NO forma parte del formulario: no viaja al servidor ni entra en la
   * definición, es el puntero de la herramienta de inserción. Se mueve al enfocar una ficha de
   * resultado y al elegir en el desplegable «Insertar en».
   */
  protected readonly insertTarget = new FormControl('0', { nonNullable: true });
  private readonly destino = signal(0);

  protected readonly opcionesDestino = computed(() => {
    const salidas = this.borrador().outputs;
    return salidas.map((fila, index) => ({
      value: String(index),
      label:
        fila.key.trim() === ''
          ? `Resultado ${index + 1}`
          : `Resultado ${index + 1} — ${fila.key.trim()}`,
    }));
  });

  /** El índice de la fórmula que recibe las claves, o `-1` si todavía no hay ninguna. */
  protected readonly destinoActivo = computed(() => {
    const total = this.borrador().outputs.length;
    if (total === 0) {
      return -1;
    }
    const index = this.destino();
    return index >= 0 && index < total ? index : total - 1;
  });

  /**
   * El estado de la comprobación, en el vocabulario del panel (FR-046).
   *
   * `checking` existe porque una petición tarda: sin él, la pantalla sigue afirmando el veredicto
   * anterior mientras el servidor ya está leyendo otra definición. Solo afecta a la etiqueta del
   * panel: el texto del veredicto NO cambia con «Comprobando», para que la región viva que lo
   * anuncia no hable en cada pausa de la escritura.
   */
  protected readonly checking = signal(false);

  protected readonly validationLabel = computed(() => {
    if (this.checking()) {
      return 'Comprobando';
    }
    const veredicto = this.valid();
    if (veredicto === null) {
      return 'Sin comprobar';
    }
    if (veredicto) {
      return 'Correcta';
    }
    const total = this.issues().length;
    return total === 1 ? '1 aviso' : `${total} avisos`;
  });

  protected readonly validationTone = computed<BadgeTone>(() => {
    if (this.checking()) {
      return 'info';
    }
    const veredicto = this.valid();
    if (veredicto === null) {
      return 'neutral';
    }
    return veredicto ? 'success' : 'warning';
  });

  protected readonly validationText = computed(() => {
    const veredicto = this.valid();
    if (veredicto === true) {
      return 'La definición se puede analizar: los datos, las reglas y las fórmulas están bien escritos.';
    }
    if (veredicto === false) {
      return 'Hay algo que corregir antes de guardar. Cada problema señala dónde está.';
    }
    return 'Todavía no se ha comprobado. Se comprueba sola al dejar de escribir.';
  });

  public constructor() {
    // El desplegable y el puntero son la misma cosa vista de dos maneras: quien elige «Resultado
    // 2» en el panel está moviendo el destino, y quien enfoca la fórmula del 2 también.
    this.insertTarget.valueChanges.subscribe((value) => {
      this.destino.set(parseInt(value, 10) || 0);
    });
  }

  public ngOnInit(): void {
    const id = this.route.snapshot.paramMap.get('calculatorId');

    if (id === null || id === '') {
      this.applyDraft(emptyDraft());
      this.watchForChanges();
      return;
    }

    this.state.set('loading');
    this.api.get(id).subscribe({
      next: (calculator) => {
        this.editing.set(calculator);
        this.savedId.set(calculator.calculator_id);
        this.applyDraft(draftFrom(calculator));
        this.state.set('ready');
        this.watchForChanges();
      },
      error: (err: unknown) => {
        this.state.set('error');
        this.errorMessage.set(
          err instanceof CalculatorError ? err.message : 'No pudimos cargar la calculadora.',
        );
      },
    });
  }

  protected get inputs(): FormArray<FormGroup> {
    return this.form.controls.inputs;
  }

  protected get validations(): FormArray<FormGroup> {
    return this.form.controls.validations;
  }

  protected get outputs(): FormArray<FormGroup> {
    return this.form.controls.outputs;
  }

  protected addInput(): void {
    this.inputs.push(this.inputGroup(emptyInput()));
  }

  protected addRule(): void {
    this.validations.push(this.ruleGroup(emptyRule()));
  }

  protected addOutput(): void {
    this.outputs.push(this.resultGroup(emptyResult()));
  }

  protected removeInput(index: number): void {
    this.inputs.removeAt(index);
  }

  protected removeRule(index: number): void {
    this.validations.removeAt(index);
  }

  protected removeOutput(index: number): void {
    this.outputs.removeAt(index);
  }

  /** El grupo de una fila, para el `[formGroup]` de la plantilla. */
  protected groupAt(array: FormArray<FormGroup>, index: number): FormGroup {
    return array.at(index);
  }

  protected label(state: string): string {
    return calculatorStateLabel(state);
  }

  protected tone(state: string): ReturnType<typeof calculatorStateTone> {
    return calculatorStateTone(state);
  }

  protected help(state: string): string {
    return calculatorStateHelp(state);
  }

  /**
   * El texto de un problema, con su ubicación delante.
   *
   * Se compone en la plantilla a partir de las dos mitades para poder separarlas —la ruta en
   * mono, el mensaje en prosa—, pero el conjunto es el mismo que describía `describeIssue`.
   */
  protected rutaDe(issue: DefinitionIssue): string {
    return issue.location.trim() === '' ? 'definición' : issue.location.trim();
  }

  /**
   * Si un problema se puede señalar en un campo de esta pantalla.
   *
   * El servidor manda la ruta del contrato (`outputs[0].expression`); `issueControlPath` la
   * traduce a la del `FormArray`, y solo entonces tiene sentido ofrecer «ir al campo». Un problema
   * sin ruta traducible —o de la definición entera— no se puede resaltar en ningún sitio, y
   * llevaría a un campo al azar, que es peor que no llevar a ninguno.
   */
  protected tieneCampo(issue: DefinitionIssue): boolean {
    return issueControlPath(issue.location) !== null;
  }

  /** Lleva el foco —y la vista— al campo que el servidor señaló. */
  protected irAlCampo(issue: DefinitionIssue): void {
    const path = issueControlPath(issue.location);
    if (path === null) {
      return;
    }
    const [lista, index] = path.split('.');
    const fila = this.host.nativeElement.querySelector<HTMLElement>(
      `[data-fila="${lista}.${index}"]`,
    );
    if (fila === null) {
      return;
    }
    fila.scrollIntoView({ block: 'center', behavior: 'smooth' });
    // El primer control de la ficha es el que el autor quiere corregir; el foco lo pone en el
    // campo, que es lo que hace falta para teclear. No se escribe en el DOM: se enfoca.
    fila.querySelector<HTMLElement>('input, select')?.focus();
  }

  /** El error de un campo concreto, si el servidor lo señaló (FR-046). */
  protected fieldError(path: string): string | undefined {
    const issue = this.issues().find((candidate) => issueControlPath(candidate.location) === path);
    return issue?.message;
  }

  /** La clave que hay escrita en una ficha, para su cabecera (en mono). */
  protected claveDe(lista: 'inputs' | 'outputs', index: number): string {
    const grupo = lista === 'inputs' ? this.inputs.at(index) : this.outputs.at(index);
    return String(grupo?.get('key')?.value ?? '').trim();
  }

  /** Marca una ficha de resultado como destino de las claves que se insertan. */
  protected enfocarDestino(index: number): void {
    this.destino.set(index);
    if (this.insertTarget.value !== String(index)) {
      this.insertTarget.setValue(String(index));
    }
  }

  /**
   * Inserta una clave al final de una fórmula.
   *
   * Se escribe en el CONTROL y no en el DOM: el valor del formulario es lo que se manda al
   * servidor y lo que dispara la comprobación en vivo, así que tocar el `<input>` a mano dejaría
   * las dos cosas en desacuerdo. Se añade al final —y no en el cursor— porque mover el cursor
   * exige manipular el elemento, y una fórmula es corta: lo que se inserta se ve.
   */
  protected insertarClave(index: number, token: string): void {
    const grupo = this.outputs.at(index);
    const control = grupo?.get('expression');
    if (!(control instanceof FormControl)) {
      return;
    }
    const actual = String(control.value ?? '');
    const separador = actual === '' || /[\s(+\-*/,]$/.test(actual) ? '' : ' ';
    control.setValue(`${actual}${separador}${token}`);
    control.markAsDirty();
  }

  /** Inserta en la fórmula que esté marcada como destino ahora mismo. */
  protected insertarEnActiva(token: string): void {
    const index = this.destinoActivo();
    if (index >= 0) {
      this.insertarClave(index, token);
    }
  }

  /** Pregunta al servidor ahora mismo, sin esperar al retardo (FR-046). */
  protected onValidate(): void {
    this.askTheServer();
  }

  protected onSave(): void {
    if (this.save() === 'saving') {
      return;
    }

    const body = toWriteBody(this.readDraft());
    this.save.set('saving');
    this.errorMessage.set(null);
    this.notice.set(null);

    const existing = this.editing();
    const request =
      existing === null ? this.api.create(body) : this.api.update(existing.calculator_id, body);

    request.subscribe({
      next: (calculator) => {
        this.save.set('saved');
        this.savedId.set(calculator.calculator_id);
        this.editing.set(calculator);
        this.issues.set([]);
        this.valid.set(true);
        this.notice.set(
          existing === null
            ? `«${calculator.name}» quedó guardada y es privada: solo la ves tú. Ejecútala abajo y, cuando te convenza, propónla para el catálogo.`
            : `Guardada la versión ${calculator.version} de «${calculator.name}».`,
        );
        // La ruta pasa a la de EDICIÓN sin navegar: `Location.replaceState` cambia la dirección
        // del navegador y no toca el componente, y esa diferencia importa dos veces.
        //
        // Una: recargar con F5 sobre `/calculadoras/nueva` después de haber guardado crearía OTRA
        // calculadora —el autor acabaría con dos iguales sin haberlo pedido—.
        //
        // Y dos, que es lo que se aprendió ejecutándolo: con `router.navigate` la navegación
        // DESTRUYE y vuelve a crear este componente —`/nueva` y `/:id/editar` son dos rutas
        // distintas aunque compartan componente—, así que el aviso de «quedó guardada y es
        // privada» desaparecía en el mismo instante en que se mostraba. El autor guardaba, no
        // alcanzaba a leer nada y se quedaba mirando un formulario que parecía no haber hecho
        // nada. `replaceState` deja el estado de la pantalla en su sitio.
        if (existing === null) {
          this.location.replaceState(`/calculadoras/${calculator.calculator_id}/editar`);
        }
      },
      error: (err: unknown) => {
        this.save.set('idle');
        if (err instanceof CalculatorError) {
          this.errorMessage.set(err.message);
          // Un 422 trae la lista de problemas: se enseña en los campos, que es donde el autor
          // puede hacer algo con ella.
          this.issues.set(err.issues);
          this.valid.set(false);
          return;
        }
        this.errorMessage.set('No pudimos guardar la calculadora.');
      },
    });
  }

  protected onRetry(): void {
    this.ngOnInit();
  }

  /**
   * El borrador que hay ahora mismo en el formulario.
   *
   * Se lee del formulario y no de una copia del modelo: el autor puede haber dejado el foco en un
   * campo sin salir de él, y un `signal` actualizado en cada tecla tendría una versión distinta de
   * la que se ve. Lo que se manda es lo que está escrito.
   */
  private readDraft(): CalculatorDraft {
    const raw = this.form.getRawValue();
    return {
      name: raw.name,
      description: raw.description,
      inputs: raw.inputs as CalculatorDraft['inputs'],
      validations: raw.validations as CalculatorDraft['validations'],
      outputs: raw.outputs as CalculatorDraft['outputs'],
    };
  }

  /** Pinta un borrador en el formulario, reemplazando sus listas. */
  private applyDraft(draft: CalculatorDraft): void {
    this.form.controls.name.setValue(draft.name);
    this.form.controls.description.setValue(draft.description);
    this.inputs.clear();
    this.validations.clear();
    this.outputs.clear();
    for (const row of draft.inputs) {
      this.inputs.push(this.inputGroup(row));
    }
    for (const row of draft.validations) {
      this.validations.push(this.ruleGroup(row));
    }
    for (const row of draft.outputs) {
      this.outputs.push(this.resultGroup(row));
    }
  }

  /**
   * La comprobación en vivo (FR-046).
   *
   * Se engancha al formulario ENTERO y no a cada control: un problema puede depender de dos
   * campos a la vez —una expresión que referencia una entrada que se acaba de renombrar—, así que
   * escuchar por campo perdería justo los cambios que más importan.
   */
  private watchForChanges(): void {
    // El resumen y las claves del panel se leen del formulario, así que necesitan saber cuándo
    // cambió: el latido es esa señal (ver el campo `latido`).
    this.form.valueChanges.subscribe(() => {
      this.latido.update((valor) => valor + 1);
    });
    this.form.valueChanges
      .pipe(debounceTime(LIVE_VALIDATION_MS), distinctUntilChanged())
      .subscribe(() => {
        this.askTheServer();
      });
  }

  private askTheServer(): void {
    const body = toWriteBody(this.readDraft());
    this.checking.set(true);
    this.api.validate(body).subscribe({
      next: (report) => {
        this.checking.set(false);
        this.valid.set(report.valid);
        this.issues.set(report.errors);
      },
      error: () => {
        // Un fallo de red no convierte la definición en inválida: se deja el último veredicto y
        // se calla. Afirmar «tiene problemas» cuando el problema es la conexión sería mentir
        // sobre el trabajo del autor, y el aviso de la conexión ya lo da el guardado.
        this.checking.set(false);
        this.valid.set(null);
      },
    });
  }

  private inputGroup(row: ReturnType<typeof emptyInput>): FormGroup {
    return new FormGroup({
      key: new FormControl(row.key, { nonNullable: true }),
      label: new FormControl(row.label, { nonNullable: true }),
      type: new FormControl(row.type, { nonNullable: true }),
      unit: new FormControl(row.unit, { nonNullable: true }),
      min_value: new FormControl(row.min_value, { nonNullable: true }),
      max_value: new FormControl(row.max_value, { nonNullable: true }),
      default_value: new FormControl(row.default_value, { nonNullable: true }),
      required: new FormControl(row.required, { nonNullable: true }),
    });
  }

  private ruleGroup(row: ReturnType<typeof emptyRule>): FormGroup {
    return new FormGroup({
      expression: new FormControl(row.expression, { nonNullable: true }),
      message: new FormControl(row.message, { nonNullable: true }),
    });
  }

  private resultGroup(row: ReturnType<typeof emptyResult>): FormGroup {
    return new FormGroup({
      key: new FormControl(row.key, { nonNullable: true }),
      label: new FormControl(row.label, { nonNullable: true }),
      expression: new FormControl(row.expression, { nonNullable: true }),
      scale: new FormControl(row.scale, { nonNullable: true }),
      when: new FormControl(row.when, { nonNullable: true }),
    });
  }
}
