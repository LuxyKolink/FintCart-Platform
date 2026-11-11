import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  input,
} from '@angular/core';

import { ModuleBoxComponent } from '../../../shared/ui';
import { ResultFieldConfig } from '../calculators.config';
import * as resultFormat from '../result-format';

/**
 * Presentación de un resultado de simulación (T046, T126) — puramente de vista: recibe la
 * configuración de campos y el `map<string, string>` decimal tal como llega del borde, y
 * solo formatea para mostrar. **Nunca convierte a `number`** (Principio VIII): el agrupado
 * de miles se hace con una expresión regular sobre la parte entera ya canónica, porque un
 * monto puede exceder `Number.MAX_SAFE_INTEGER` sin dejar de ser un `NUMERIC(19,2)` válido.
 *
 * LA PRIMERA FILA ES LA PRINCIPAL y se pinta más grande. Por eso importa el ORDEN de
 * `resultFields` en `calculators.config.ts`: el campo que resume el cálculo va primero, y
 * `us2-simuladores.spec.ts` comprueba que el primer `dd.fc-num` de la pantalla lleve el
 * símbolo del peso. Invertir el orden no rompería la maquetación: rompería la afirmación.
 *
 * NINGUNA CIFRA SE RECORTA (nota N-15, T049): las filas son una rejilla cuya columna de la
 * cifra se mide por contenido, así que una cifra que no cabe **empuja la etiqueta** en lugar
 * de encogerse, y no hay `text-overflow`, ni `line-clamp`, ni `overflow: hidden` en ninguna
 * regla de dinero. Un importe cortado no es texto incompleto: es otro importe.
 *
 * EL RESULTADO APARECE ANTE LOS OJOS (FR-119, y el punto 3 del rediseño). Calcular puede
 * dejar la tarjeta por debajo del pliegue —el formulario es más alto que la pantalla—, así
 * que el propio componente comprueba, ya renderizado, si está entero a la vista y, solo si
 * no lo está, se desplaza hasta sí mismo. **El foco no se mueve**: quien navega con lector
 * de pantalla se entera por la región `aria-live` del formulario, no por un salto de foco
 * que le haría perder el sitio donde estaba escribiendo.
 */
@Component({
  selector: 'fc-simulation-result',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ModuleBoxComponent],
  templateUrl: './result.component.html',
  styleUrl: './result.component.css',
})
export class ResultComponent {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);

  public readonly fields = input.required<ResultFieldConfig[]>();
  public readonly result = input.required<Record<string, string>>();
  /** Moneda de las cifras; el borde solo admite `COP` hoy, pero se declara igual. */
  public readonly currency = input('COP');

  constructor() {
    /**
     * Se mira el resultado en vez de hacerlo una sola vez al construir por una razón
     * concreta: al recalcular NO se crea un componente nuevo —el resultado anterior se
     * sustituye en el sitio, que es lo que permite pulsar «Actualizar resultado» sin
     * perder de vista lo que había—, así que una comprobación de una sola vez dejaría sin
     * traer a la vista justo el caso más frecuente: cambiar un parámetro y volver a
     * calcular. `afterNextRender` y no el momento de recibir el `input`: cuando llegan las
     * cifras, medir es imposible todavía —la tarjeta no está en el DOM—, y `afterNextRender`
     * espera al render que sí las pinta.
     */
    effect((): void => {
      // Leer el input es lo que engancha el efecto a la llegada de un resultado nuevo.
      this.result();
      afterNextRender((): void => this.revealIfOffscreen(), { injector: this.injector });
    });
  }

  /**
   * Trae el resultado a la vista solo si no lo está, y sin robar el foco.
   *
   * La condición es «enteramente visible», no «existe»: si el usuario ya lo tiene delante
   * —una pantalla alta, o un resultado anterior que ya se trajo— desplazar sería moverle el
   * suelo bajo los pies. Se mide contra el viewport real, que es lo único que sabe si el
   * bloque está por debajo del pliegue.
   */
  private revealIfOffscreen(): void {
    const element = this.host.nativeElement;
    if (typeof element.scrollIntoView !== 'function') {
      return;
    }
    const rect = element.getBoundingClientRect();
    const visible = rect.top >= 0 && rect.bottom <= window.innerHeight;
    if (visible) {
      return;
    }
    const reduceMotion =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    element.scrollIntoView({
      // El desplazamiento suave es una comodidad, no una garantía: con «movimiento
      // reducido» se salta el trayecto y se aparece directamente en su sitio.
      behavior: reduceMotion ? 'auto' : 'smooth',
      block: 'start',
    });
  }

  protected readonly rows = computed(() =>
    this.fields()
      .filter((field) => field.optional !== true || this.result()[field.key] !== undefined)
      .map((field) => ({ label: field.label, value: this.formatted(field), kind: field.kind })),
  );

  private formatted(field: ResultFieldConfig): string {
    const raw = this.result()[field.key];
    if (raw === undefined) {
      return '—';
    }
    switch (field.kind) {
      case 'money':
        return resultFormat.formatMoney(raw);
      case 'rate':
        return resultFormat.formatRate(raw);
      default:
        return raw;
    }
  }
}
