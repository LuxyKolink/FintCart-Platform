import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';

import {
  BadgeComponent,
  BannerComponent,
  ButtonComponent,
  InputComponent,
  ModuleBoxComponent,
} from '../../../shared/ui';
import { Category } from '../../learning/learning.types';

import { AdminApiService, AdminError } from '../admin-api.service';

type LoadState = 'loading' | 'ready' | 'error';
type Busy = 'create' | 'update' | 'deactivate' | null;

/**
 * Administración del catálogo de categorías (US1, T058 — FR-032…FR-035).
 *
 * Alta, edición (incluido el reordenamiento por posición) y desactivación lógica.
 * La lista consume `/admin/categories`, que SÍ incluye las desactivadas — la pantalla
 * debe poder verlas para no perder de vista el orden histórico, pero no puede ofrecer
 * editarlas: el repositorio de Aprendizaje rechaza editar una categoría inactiva y no
 * existe RPC de reactivación en US1 (FR-033).
 *
 * El desenlace de FR-035 (desactivar con artículos publicados) llega como un `409` con
 * `published_count` traducido por `AdminError` a un mensaje que dice CUÁNTOS artículos
 * hay que reasignar — nunca un «no se puede» seco.
 */
@Component({
  selector: 'fc-admin-categories',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    ModuleBoxComponent,
    InputComponent,
    ButtonComponent,
    BadgeComponent,
    BannerComponent,
  ],
  templateUrl: './categories.component.html',
  styles: `
    :host {
      display: block;
    }

    /*
      Ritmo vertical de la pantalla: contenedor raíz en columna con 'gap'.

      POR QUÉ HACE FALTA AQUÍ Y NO LO APORTA 'fc-module-box': su plantilla no tiene
      regla ':host', así que el elemento '<fc-module-box>' es un bloque de altura
      colapsada y dos bloques hermanos quedaban a CERO píxeles de separación. Eso es
      lo que hacía que «Categorías activas» pareciera pegado a «Nueva categoría»: la
      cabecera del segundo bloque se leía como parte del primero. La separación no
      puede venir de márgenes del bloque (el hueco lo necesita la pantalla, no el
      componente), así que la pone el contenedor y solo aquí.
    */
    .fc-cat {
      display: flex;
      flex-direction: column;
      gap: var(--space-6);
    }

    /* La cabecera de página tiene su propio margen inferior: el título de la pantalla
       no es el título del primer bloque, y con solo el 'gap' del contenedor quedaban
       a la misma distancia que dos bloques cualesquiera. */
    .fc-cat__head {
      margin: 0 0 var(--space-2);
    }
    .fc-cat__title {
      margin: 0;
    }

    .fc-cat__avisos {
      display: flex;
      flex-direction: column;
      gap: var(--space-2);
    }

    .fc-cat__form {
      display: flex;
      flex-direction: column;
      gap: var(--space-3);
    }
    .fc-cat__campos {
      display: flex;
      gap: var(--space-3);
      flex-wrap: wrap;
      align-items: flex-start;
    }
    .fc-cat__campo {
      flex: 1 1 200px;
      min-width: 0;
    }
    /* Posición es un entero corto: no necesita media fila. */
    .fc-cat__campo--corto {
      flex: 0 1 8rem;
    }

    .fc-cat__lista {
      display: flex;
      flex-direction: column;
    }
    /*
      Una fila es una fila, no una tarjeta: el separador es una línea de un píxel y el
      aire lo pone el relleno, para que la lista se lea como un solo objeto. ':first-child'
      y ':last-child' recortan el relleno del borde para que el contenido arranque
      alineado con el título del bloque y no flote a 12 px de él.
    */
    .fc-cat__fila {
      display: flex;
      align-items: center;
      gap: var(--space-3);
      flex-wrap: wrap;
      padding: var(--space-3) 0;
      border-bottom: var(--border-hairline) solid var(--border-subtle);
    }
    .fc-cat__fila:not(.fc-cat__fila--edicion):first-child {
      padding-top: 0;
    }
    .fc-cat__fila:not(.fc-cat__fila--edicion):last-child {
      border-bottom: 0;
    }
    /* El formulario de edición se distingue del dato que va a sustituir con la barra de
       acento a la izquierda —el mismo recurso que la cabecera de un bloque— y un relleno
       propio, sin fondo distinto: el texto de ayuda de los campos vive mejor sobre el
       blanco de la tarjeta. ('--text-faint' ya cumple AA sobre las superficies hundidas
       —4,59:1 tras recalibrar el token—, pero aquí no hace falta probarlo.) */
    .fc-cat__fila--edicion {
      flex-direction: column;
      align-items: stretch;
      gap: var(--space-3);
      padding: var(--space-3) 0 var(--space-3) var(--space-3);
      border-left: var(--border-accent) solid var(--brand-primary);
    }
    .fc-cat__fila-main {
      flex: 1 1 16rem;
      min-width: 0;
    }
    .fc-cat__nombre {
      font-weight: var(--fw-semibold);
    }
    .fc-cat__meta {
      margin: var(--space-1) 0 0;
      color: var(--text-muted);
      font-size: var(--fs-sm);
    }
    .fc-cat__acciones {
      display: flex;
      gap: var(--space-2);
      flex-wrap: wrap;
    }
    .fc-cat__nota {
      margin: 0;
      color: var(--text-muted);
    }

    /* 479.98 px (--bp-sm, tokens/breakpoints.css): un campo por fila. Dos columnas de
       200 px no caben y, si caben a la fuerza, se comprimen hasta partir las etiquetas. */
    @media (max-width: 479.98px) {
      .fc-cat__campo,
      .fc-cat__campo--corto {
        flex-basis: 100%;
      }
    }
  `,
})
export class CategoriesComponent implements OnInit {
  private readonly fb = inject(FormBuilder);
  private readonly api = inject(AdminApiService);

  protected readonly state = signal<LoadState>('loading');
  protected readonly categories = signal<Category[]>([]);
  protected readonly errorMessage = signal<string | null>(null);
  protected readonly successMessage = signal<string | null>(null);
  protected readonly busy = signal<Busy>(null);
  /** `category_id` de la fila en edición, o `null` si ninguna. */
  protected readonly editingId = signal<string | null>(null);

  protected readonly activeCategories = computed<Category[]>(() =>
    this.categories().filter((category) => category.active),
  );
  protected readonly inactiveCategories = computed<Category[]>(() =>
    this.categories().filter((category) => !category.active),
  );

  protected readonly createForm = this.fb.nonNullable.group({
    name: ['', [Validators.required, Validators.minLength(2)]],
    description: [''],
  });

  protected readonly editForm = this.fb.nonNullable.group({
    name: ['', [Validators.required, Validators.minLength(2)]],
    description: [''],
    position: ['', [Validators.required, Validators.pattern(/^[1-9]\d*$/)]],
  });

  public ngOnInit(): void {
    this.reload();
  }

  protected onCreate(): void {
    if (this.createForm.invalid || this.busy() !== null) {
      this.createForm.markAllAsTouched();
      return;
    }
    this.busy.set('create');
    this.clearBanners();
    const raw = this.createForm.getRawValue();
    // Sin posición: `≤ 0` anexa al final de las activas (semántica del servicio).
    this.api
      .createCategory({ name: raw.name.trim(), description: raw.description.trim() })
      .subscribe({
        next: (created) => {
          this.busy.set(null);
          this.createForm.reset();
          this.successMessage.set(`Categoría «${created.name}» creada.`);
          this.reload();
        },
        error: (err: unknown) => {
          this.busy.set(null);
          this.errorMessage.set(this.messageOf(err));
        },
      });
  }

  protected startEdit(category: Category): void {
    this.editingId.set(category.category_id);
    this.clearBanners();
    this.editForm.setValue({
      name: category.name,
      description: category.description,
      position: String(category.position),
    });
  }

  protected cancelEdit(): void {
    this.editingId.set(null);
    this.editForm.reset();
  }

  protected onSaveEdit(category: Category): void {
    if (this.editForm.invalid || this.busy() !== null) {
      this.editForm.markAllAsTouched();
      return;
    }
    this.busy.set('update');
    this.clearBanners();
    const raw = this.editForm.getRawValue();
    this.api
      .updateCategory(category.category_id, {
        name: raw.name.trim(),
        description: raw.description.trim(),
        position: Number(raw.position),
      })
      .subscribe({
        next: (updated) => {
          this.busy.set(null);
          this.editingId.set(null);
          this.editForm.reset();
          this.successMessage.set(`Categoría «${updated.name}» guardada.`);
          this.reload();
        },
        error: (err: unknown) => {
          this.busy.set(null);
          this.errorMessage.set(this.messageOf(err));
        },
      });
  }

  protected onDeactivate(category: Category): void {
    if (this.busy() !== null) {
      return;
    }
    this.busy.set('deactivate');
    this.clearBanners();
    this.api.deactivateCategory(category.category_id).subscribe({
      next: () => {
        this.busy.set(null);
        this.successMessage.set(
          `Categoría «${category.name}» desactivada: ya no se ofrece al editor.`,
        );
        this.reload();
      },
      error: (err: unknown) => {
        this.busy.set(null);
        this.errorMessage.set(this.messageOf(err));
      },
    });
  }

  private reload(): void {
    this.state.set('loading');
    this.api.listCategories().subscribe({
      next: (categories) => {
        this.categories.set(categories);
        this.state.set('ready');
      },
      error: () => this.state.set('error'),
    });
  }

  private clearBanners(): void {
    this.errorMessage.set(null);
    this.successMessage.set(null);
  }

  private messageOf(error: unknown): string {
    return error instanceof AdminError
      ? error.message
      : 'No pudimos completar la operación. Intenta de nuevo.';
  }
}
