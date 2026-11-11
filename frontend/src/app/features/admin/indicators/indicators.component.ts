import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';

import {
  BadgeComponent,
  BannerComponent,
  ButtonComponent,
  EmptyStateComponent,
  ErrorStateComponent,
  InputComponent,
  ModuleBoxComponent,
  SkeletonComponent,
} from '../../../shared/ui';
import { AdminApiService, AdminError } from '../admin-api.service';
import {
  coversToday,
  describeValidTo,
  normalizeIndicatorValue,
  todayIso,
  validateIndicatorName,
  validateIndicatorValue,
  validateValidity,
} from './indicator-form';
import { formatIndicatorValue } from './indicator-format';
import { CalendarStatus, Indicator } from './indicator.types';

type LoadState = 'loading' | 'ready' | 'error';
type Busy = 'create' | 'update' | null;

/**
 * Carga anual de indicadores financieros (US4, T108 — FR-055…FR-062).
 *
 * ## Para qué es esta pantalla
 *
 * Cada año cambian el salario mínimo, la UVT, la UVR, el IPC y la tasa de usura, y las
 * calculadoras los leen por nombre (`@UVT`). Cargar el valor del año es lo que mantiene
 * los resultados al día, y **olvidarlo no rompe nada de inmediato**: la calculadora que
 * usa `@UVT` sigue funcionando con el valor del año anterior hasta que alguien mira una
 * cifra mal. Por eso la pantalla abre con el estado del procedimiento —qué se quedó sin
 * vigencia y qué está por vencer— y no solo con el formulario.
 *
 * ## Lo que se decide aquí y lo que no
 *
 * El VALOR se captura y se envía como texto y pasa por `decimal.js` a través de
 * `indicator-form.ts`, nunca por `number` (Principio VIII). El SERVIDOR vuelve a
 * validarlo todo: esto son los avisos que evitan perder el formulario, no la garantía.
 *
 * Corregir una vigencia NO crea una nueva —es una errata de transcripción, no una
 * versión de la ley— y el nombre no se puede cambiar: es el vínculo con las fórmulas que
 * lo referencian. Las dos reglas viven en el Simulador y aquí solo se explican.
 */
@Component({
  selector: 'fc-admin-indicators',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    ModuleBoxComponent,
    InputComponent,
    ButtonComponent,
    BadgeComponent,
    BannerComponent,
    EmptyStateComponent,
    ErrorStateComponent,
    SkeletonComponent,
  ],
  templateUrl: './indicators.component.html',
  styles: `
    :host {
      display: block;
    }

    /*
      Ritmo vertical de la pantalla: contenedor raíz en columna con 'gap'.

      POR QUÉ HACE FALTA AQUÍ Y NO LO APORTA 'fc-module-box': su plantilla no tiene
      regla ':host', así que el elemento '<fc-module-box>' es un bloque de altura
      colapsada y dos bloques hermanos quedaban a CERO píxeles de separación. La
      cabecera de página, el panel de estado, los avisos, el formulario y la lista
      pasaban a leerse como un solo bloque continuo. El hueco lo pone la pantalla,
      no el componente: 'fc-module-box' no sabe qué hay encima ni debajo de él.
    */
    .fc-ind {
      display: flex;
      flex-direction: column;
      gap: var(--space-6);
    }

    /* La cabecera de página tiene su propio margen: el título de la pantalla no es el
       título del primer bloque. */
    .fc-ind__head {
      margin: 0 0 var(--space-2);
    }
    .fc-ind__eyebrow {
      margin: 0 0 var(--space-1);
      font-size: var(--fs-2xs);
      font-weight: var(--fw-bold);
      letter-spacing: var(--ls-caps);
      text-transform: uppercase;
      color: var(--text-muted);
    }
    .fc-ind__title {
      margin: 0;
    }

    .fc-ind__avisos,
    .fc-ind__estado {
      display: flex;
      flex-direction: column;
      gap: var(--space-2);
    }
    /* Dentro de un aviso, los párrafos no arrastran el margen del reset. */
    .fc-ind__texto {
      margin: 0;
    }
    .fc-ind__estado-lista {
      margin: 0;
      padding-left: var(--space-4);
      display: flex;
      flex-direction: column;
      gap: var(--space-1);
    }
    .fc-ind__estado-titulo {
      margin: 0 0 var(--space-1);
      font-weight: var(--fw-semibold);
    }

    /*
      Aviso del bloque de carga: dos frases, no un ensayo en la cabecera.

      Se pinta con los tokens del tono informativo pero NO con 'fc-banner': la prueba
      de extremo a extremo localiza el panel de vencimientos por
      '.fc-banner[data-tone="info"]', y un segundo banner del mismo tono haría ese
      localizador ambiguo. El aviso es del formulario, no del estado del calendario.
    */
    .fc-ind__aviso {
      margin: 0 0 var(--space-4);
      padding: var(--space-2) var(--space-3);
      background: var(--info-soft);
      border-left: var(--border-accent) solid var(--info);
      color: var(--text-body);
      font-size: var(--fs-sm);
      line-height: var(--lh-normal);
    }
    .fc-ind__aviso code {
      color: var(--text-strong);
    }

    .fc-ind__form {
      display: flex;
      flex-direction: column;
      gap: var(--space-3);
    }
    .fc-ind__fila {
      display: flex;
      gap: var(--space-3);
      flex-wrap: wrap;
      align-items: flex-start;
    }
    .fc-ind__campo {
      flex: 1 1 190px;
      min-width: 0;
    }
    /* Aire propio entre el último campo y la acción que lo envía. */
    .fc-ind__acciones {
      display: flex;
      gap: var(--space-2);
      flex-wrap: wrap;
      margin-top: var(--space-3);
    }
    .fc-ind__atajos {
      display: flex;
      flex-direction: column;
      gap: var(--space-2);
    }
    .fc-ind__atajos .fc-ind__acciones {
      margin-top: 0;
    }

    /* Etiqueta pequeña en versalitas: mismo recurso para el rango de fechas y para el
       rótulo de los atajos, que así dejan de ser texto suelto. */
    .fc-ind__etiqueta {
      font-size: var(--fs-2xs);
      font-weight: var(--fw-bold);
      letter-spacing: var(--ls-caps);
      text-transform: uppercase;
      color: var(--text-muted);
    }

    .fc-ind__error {
      margin: 0;
      color: var(--danger);
      font-size: var(--fs-sm);
    }

    .fc-ind__cargando {
      display: flex;
      flex-direction: column;
      gap: var(--space-2);
    }

    .fc-ind__grupo + .fc-ind__grupo {
      margin-top: var(--space-5);
    }
    .fc-ind__grupo-titulo {
      display: flex;
      align-items: center;
      gap: var(--space-2);
      margin: 0 0 var(--space-2);
      font-size: var(--fs-md);
      font-weight: var(--fw-semibold);
    }
    .fc-ind__lista {
      display: flex;
      flex-direction: column;
    }

    /*
      Cada vigencia es una ficha, no una fila de tabla sin columnas.

      La rejilla tiene CUATRO pistas fijas para que las cifras queden en columna de una
      ficha a la siguiente: el valor (a la derecha, alineado por su borde derecho), el
      rango de fechas, la insignia y la acción. Con pistas 'auto' cada fila mediría lo
      suyo y las cifras no se podrían comparar de un vistazo, que es lo único que se
      hace en esta lista.
    */
    .fc-ind__vigencia {
      display: grid;
      grid-template-columns: minmax(11rem, max-content) minmax(0, 1fr) 7rem max-content;
      grid-template-areas: 'valor detalle estado acciones';
      align-items: center;
      column-gap: var(--space-4);
      padding: var(--space-3) 0;
      border-bottom: var(--border-hairline) solid var(--border-subtle);
    }
    .fc-ind__vigencia:first-child {
      padding-top: 0;
    }
    .fc-ind__vigencia:last-child {
      border-bottom: 0;
    }

    /* La cifra es la protagonista y NUNCA se trunca (N-15): sin 'text-overflow', sin
       'line-clamp' y sin 'overflow: hidden'. Si no cabe, crece la pista —la rejilla usa
       'max-content'— antes que recortar el dato. */
    .fc-ind__vigencia-valor {
      grid-area: valor;
      margin: 0;
      justify-self: end;
      text-align: right;
      font-size: var(--fs-lg);
      font-weight: var(--fw-semibold);
      color: var(--text-strong);
    }

    /* El rango va agrupado y rotulado: dos fechas sueltas se leen como dos datos sin
       relación, cuando lo que describen es un solo intervalo. */
    .fc-ind__vigencia-detalle {
      grid-area: detalle;
      display: flex;
      align-items: baseline;
      flex-wrap: wrap;
      gap: var(--space-2);
      margin: 0;
      min-width: 0;
    }
    .fc-ind__vigencia-fechas {
      color: var(--text-body);
      font-size: var(--fs-sm);
    }
    .fc-ind__flecha {
      color: var(--text-muted);
    }

    /* Pista fija: la insignia cae siempre en el mismo eje, esté o no presente. */
    .fc-ind__vigencia-estado {
      grid-area: estado;
      justify-self: end;
    }

    /* La acción se separa del dato con una línea vertical: corregir una cifra no es
       leerla, y un botón pegado al importe se pulsa por error. */
    .fc-ind__vigencia-acciones {
      grid-area: acciones;
      justify-self: end;
      padding-left: var(--space-4);
      border-left: var(--border-hairline) solid var(--border-subtle);
    }

    /* 479.98 px (--bp-sm, tokens/breakpoints.css): los campos pasan a una columna. Dos
       columnas de 190 px no caben y, forzadas, parten las etiquetas. */
    @media (max-width: 479.98px) {
      .fc-ind__campo {
        flex-basis: 100%;
      }
    }

    /* 767.98 px (--bp-md, tokens/breakpoints.css): la ficha de vigencia se apila. Cuatro
       pistas no caben en un móvil, y una cifra a la derecha con la acción a la
       izquierda se lee peor que la cifra arriba y la acción debajo. */
    @media (max-width: 767.98px) {
      .fc-ind__vigencia {
        grid-template-columns: minmax(0, 1fr) auto;
        grid-template-areas:
          'valor estado'
          'detalle detalle'
          'acciones acciones';
        row-gap: var(--space-2);
      }
      .fc-ind__vigencia-valor {
        justify-self: start;
        text-align: left;
      }
      .fc-ind__vigencia-acciones {
        justify-self: start;
        padding-left: 0;
        border-left: 0;
      }
    }
  `,
})
export class IndicatorsComponent implements OnInit {
  private readonly fb = inject(FormBuilder);
  private readonly api = inject(AdminApiService);

  protected readonly state = signal<LoadState>('loading');
  protected readonly indicators = signal<Indicator[]>([]);
  protected readonly calendar = signal<CalendarStatus>({ missing_names: [], expiring: [] });
  protected readonly errorMessage = signal<string | null>(null);
  protected readonly successMessage = signal<string | null>(null);
  protected readonly busy = signal<Busy>(null);
  /** `indicator_id` de la vigencia en edición, o `null`. */
  protected readonly editingId = signal<string | null>(null);
  /** Errores de los campos, que calcula `indicator-form`. */
  protected readonly valueError = signal<string | null>(null);
  protected readonly nameError = signal<string | null>(null);
  protected readonly validityError = signal<string | null>(null);
  /** Vigencias que ya existían cuando el borde rechazó por solapamiento (FR-059). */
  protected readonly solapadas = signal<Indicator[]>([]);

  protected readonly today = todayIso();

  /**
   * Nombres ya registrados, como atajos para rellenar el campo.
   *
   * Un nombre con una errata crea un indicador **invisible**: existiría en la tabla y
   * ninguna fórmula podría leerlo, que es exactamente el fallo que el `CHECK` de formato
   * existe para impedir. Por eso los conocidos se ofrecen a un clic. Escribir uno nuevo
   * sigue siendo posible —el campo es de texto libre—, pero deja de ser el camino por
   * defecto.
   */
  protected readonly knownNames = computed<string[]>(() =>
    [...new Set(this.indicators().map((i) => i.name))].sort(),
  );

  /** Vigencias agrupadas por nombre, de la más reciente a la más antigua. */
  protected readonly groups = computed(() => {
    const porNombre = new Map<string, Indicator[]>();
    for (const indicador of this.indicators()) {
      const lista = porNombre.get(indicador.name) ?? [];
      lista.push(indicador);
      porNombre.set(indicador.name, lista);
    }

    return [...porNombre.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([name, vigencias]) => ({
        name,
        vigencias: [...vigencias].sort((a, b) => b.valid_from.localeCompare(a.valid_from)),
      }));
  });

  /** La vigencia que se está corrigiendo, para el botón de guardar. */
  protected readonly editingIndicator = computed<Indicator | undefined>(() =>
    this.indicators().find((indicador) => indicador.indicator_id === this.editingId()),
  );

  protected readonly form = this.fb.nonNullable.group({
    name: ['', [Validators.required]],
    value: ['', [Validators.required]],
    validFrom: ['', [Validators.required]],
    validTo: ['', [Validators.required]],
  });

  public ngOnInit(): void {
    this.reload();
  }

  /**
   * El valor de un indicador, listo para imprimir (Principio VIII, N-15).
   *
   * La lista imprimía `{{ indicador.value }}`, la cadena canónica que llega del borde
   * (`12423.000000`, `1600000`). Sin agrupado de miles y sin símbolo, esa cifra no se lee
   * como dinero: se lee como un identificador. La unidad se deduce del NOMBRE —el esquema
   * guarda nombre y valor, no unidad— y el valor fuera de escala se degrada a su cadena en
   * vez de dejar la tabla en blanco. Ver `indicator-format.ts`.
   */
  protected readValue(indicador: { name: string; value: string }): string {
    return formatIndicatorValue(indicador.name, indicador.value);
  }

  /** Rellena el nombre desde un atajo. */
  protected pickName(name: string): void {
    this.form.controls.name.setValue(name);
    this.nameError.set(null);
  }

  protected onCreate(): void {
    if (this.busy() !== null) {
      return;
    }
    const nombre = this.form.controls.name.value;
    const nameError = validateIndicatorName(nombre);
    const valueError = validateIndicatorValue(this.form.controls.value.value);
    const validityError = validateValidity(
      this.form.controls.validFrom.value,
      this.form.controls.validTo.value,
    );

    this.nameError.set(nameError);
    this.valueError.set(valueError);
    this.validityError.set(validityError);
    if (nameError !== null || valueError !== null || validityError !== null) {
      this.form.markAllAsTouched();
      return;
    }

    const body = {
      name: nombre.trim(),
      value: normalizeIndicatorValue(this.form.controls.value.value),
      valid_from: this.form.controls.validFrom.value,
      valid_to: this.form.controls.validTo.value,
    };

    this.busy.set('create');
    this.clearBanners();
    this.api.createIndicator(body).subscribe({
      next: (creado) => {
        this.busy.set(null);
        this.successMessage.set(
          `Vigencia de ${creado.name} cargada: ${creado.value} desde el ${creado.valid_from}.`,
        );
        this.resetForm();
        this.reload();
      },
      error: (err: unknown) => this.onFailure(err),
    });
  }

  protected startEdit(indicador: Indicator): void {
    this.editingId.set(indicador.indicator_id);
    this.clearBanners();
    this.valueError.set(null);
    this.nameError.set(null);
    this.validityError.set(null);
    this.form.setValue({
      name: indicador.name,
      value: indicador.value,
      validFrom: indicador.valid_from,
      validTo: indicador.valid_to,
    });
    // El nombre se DESHABILITA mientras se corrige: es el vínculo con las fórmulas que
    // referencian el indicador, y el servicio rechaza renombrar. Deshabilitarlo en vez
    // de dejarlo editable evita que alguien escriba encima y reciba un rechazo que no
    // puede entender.
    this.form.controls.name.disable();
  }

  protected cancelEdit(): void {
    this.editingId.set(null);
    this.resetForm();
  }

  protected onSaveEdit(indicador: Indicator | undefined): void {
    if (indicador === undefined || this.busy() !== null) {
      return;
    }
    const valueError = validateIndicatorValue(this.form.controls.value.value);
    const validityError = validateValidity(
      this.form.controls.validFrom.value,
      this.form.controls.validTo.value,
    );
    this.valueError.set(valueError);
    this.validityError.set(validityError);
    if (valueError !== null || validityError !== null) {
      this.form.markAllAsTouched();
      return;
    }

    this.busy.set('update');
    this.clearBanners();
    this.api
      .updateIndicator(indicador.indicator_id, {
        // El nombre se envía igual pero no cambia: el servicio rechaza renombrar, y el
        // formulario de edición ni siquiera lo ofrece (está deshabilitado).
        name: indicador.name,
        value: normalizeIndicatorValue(this.form.controls.value.value),
        valid_from: this.form.controls.validFrom.value,
        valid_to: this.form.controls.validTo.value,
      })
      .subscribe({
        next: (guardado) => {
          this.busy.set(null);
          this.editingId.set(null);
          this.resetForm();
          this.successMessage.set(`Vigencia de ${guardado.name} corregida.`);
          this.reload();
        },
        error: (err: unknown) => this.onFailure(err),
      });
  }

  /**
   * Las vigencias por vencer, ya redactadas.
   *
   * La frase se arma aquí y no en la plantilla porque el recuento de días ES un número
   * —un int32 del contrato— y decidir entre «1 día» y «3 días» es una regla de
   * presentación, no una comparación de cifras: convertirlo en la vista deja la
   * aritmética decimal fuera del componente (Principio VIII).
   */
  protected readonly expiringView = computed(() =>
    this.calendar().expiring.map((item) => ({
      name: item.name,
      validTo: item.valid_to,
      quedan: item.days_remaining === 1 ? 'queda 1 día' : `quedan ${item.days_remaining} días`,
    })),
  );

  /** ¿Está esta vigencia en curso? Se marca en la lista para leerla sin hacer cuentas. */
  protected enCurso(indicador: Indicator): boolean {
    return coversToday(indicador.valid_from, indicador.valid_to, this.today);
  }

  protected readonly describeValidTo = describeValidTo;

  protected hayEstadoDelCalendario(): boolean {
    return this.calendar().missing_names.length > 0 || this.calendar().expiring.length > 0;
  }

  private onFailure(err: unknown): void {
    this.busy.set(null);
    const error =
      err instanceof AdminError
        ? err
        : new AdminError('server', 'No pudimos completar la operación. Intenta de nuevo.');
    // Las vigencias que chocan (FR-059) se muestran además en el aviso: sin ellas, «ya
    // existe» obliga a buscarlas a mano en la lista de abajo.
    this.solapadas.set(error.existing ?? []);
    this.errorMessage.set(error.message);
  }

  private resetForm(): void {
    // `enable()` antes de `reset()`: un control deshabilitado no vuelve a habilitarse
    // solo, y sin esto el formulario de carga quedaría con el nombre bloqueado.
    this.form.controls.name.enable();
    this.form.reset();
    this.valueError.set(null);
    this.nameError.set(null);
    this.validityError.set(null);
  }

  private clearBanners(): void {
    this.errorMessage.set(null);
    this.successMessage.set(null);
    this.solapadas.set([]);
  }

  private reload(): void {
    this.state.set('loading');
    this.api.listIndicators().subscribe({
      next: (indicators) => {
        this.indicators.set(indicators);
        this.state.set('ready');
      },
      error: () => this.state.set('error'),
    });

    // El estado del calendario no bloquea la pantalla: es contexto. Si falla, la lista
    // sigue siendo utilizable y el aviso simplemente no aparece — mejor que una pantalla
    // de error por un panel secundario.
    this.api.indicatorCalendarStatus().subscribe({
      next: (calendar) => this.calendar.set(calendar),
      error: () => this.calendar.set({ missing_names: [], expiring: [] }),
    });
  }
}
