import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { LucideDynamicIcon } from '@lucide/angular';

import { ICON_DATA } from './icon-data';

/**
 * The 25 icons the FintCart UI kits use (research D-32 / T033).
 *
 * Los DATOS viven en `icon-data.ts`, generado con `node scripts/gen-icon-data.mjs` a
 * partir del `@lucide/angular` instalado. Antes se importaban aquí las 25 clases del
 * paquete para leer su `static icon`, y eso metía en el chunk inicial las 25
 * plantillas Angular de Lucide (~2,5 KB cada una) que este componente nunca instancia,
 * porque pinta con `LucideDynamicIcon` a partir de los datos. El SVG es el mismo: el
 * generador lo verifica contra las clases.
 *
 * Para añadir un icono: al `NAMES` del generador, ejecutarlo, y aquí no hay nada que
 * tocar — el tipo sale de las claves del registro.
 */
export type IconName = keyof typeof ICON_DATA;

const ICONS = ICON_DATA;

/**
 * FintCart Icon — wraps the 25 registered Lucide icons behind FintCart's own
 * name vocabulary. Lucide is a substitution chosen by the design system, not
 * a FintCart brand asset (design/README.md:98): if a proprietary icon set
 * replaces it, only ICONS above and the kits change.
 */
@Component({
  selector: 'fc-icon',
  standalone: true,
  imports: [LucideDynamicIcon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <svg
      [lucideIcon]="data()"
      [size]="size()"
      [strokeWidth]="strokeWidth()"
      [title]="label() ?? undefined"
      [attr.role]="label() ? 'img' : null"
      class="fc-icon"
    ></svg>
  `,
  styles: `
    .fc-icon {
      display: inline-block;
      vertical-align: middle;
      flex: none;
    }
  `,
})
export class IconComponent {
  readonly name = input.required<IconName>();
  readonly size = input<number | string>(20);
  readonly strokeWidth = input<number | string>(2);
  /**
   * Accessible label. Leave unset for decorative icons (the common case).
   *
   * Con etiqueta se añade `role="img"`, porque un `<svg>` sin rol no expone su
   * `<title>`; sin etiqueta, `LucideDynamicIcon` emite `aria-hidden="true"` y el icono
   * no roba el nombre accesible del texto que acompaña.
   */
  readonly label = input<string | null>(null);

  protected readonly data = computed(() => ICONS[this.name()]);
}
