import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { EMPTY, catchError } from 'rxjs';

import {
  AvatarComponent,
  BadgeComponent,
  BannerComponent,
  ButtonComponent,
  CheckboxComponent,
  ErrorStateComponent,
  InputComponent,
  LinkButtonComponent,
  SelectComponent,
  SkeletonComponent,
  type BadgeTone,
  type SelectOption,
} from '../../shared/ui';
import { formatInteger } from '../../shared/format-number';
import { ProfileError, ProfileService } from './profile.service';
import {
  ActivityReport,
  PREF_LOCALE,
  PREF_NOTIF_EMAIL,
  PREF_NOTIF_INAPP,
  Profile,
} from './profile.types';

type LoadState = 'loading' | 'ready' | 'error';

/**
 * Estado de la FRANJA DE ACTIVIDAD, deliberadamente aparte del de la pantalla.
 *
 * POR QUÉ DOS ESTADOS Y NO UNO: los cuatro conteos viven en `/me/report`, que es otro
 * recurso que el perfil. Si compartieran `state()`, un fallo del reporte tumbaría la
 * pantalla entera —formulario incluido— por un adorno, y eso es exactamente lo que la
 * pantalla no puede permitirse: guardar preferencias no depende de las cifras. Por eso
 * `unavailable` NO tiene rama de error visible, no ofrece reintento y no pinta ni un
 * cero inventado: la franja simplemente no aparece (FR-117, Principio VIII).
 */
type ActivityState = 'loading' | 'ready' | 'unavailable';

interface ActivityStat {
  /**
   * La etiqueta nombra la cifra y su unidad a la vez («Puntos acumulados»). No se
   * repite el sustantivo junto al número —«1.250 puntos» bajo «Puntos acumulados»—:
   * el rótulo ya dice de qué cuenta se trata, y repetirlo solo añade ruido.
   */
  readonly label: string;
  /**
   * Conteo entero del contrato (`ActivityReport`), no dinero: no cruza ninguna
   * frontera decimal, así que aquí `number` no viola el Principio VIII. No se opera
   * con él —no se suma, no se promedia, no se redondea—: solo se formatea para leerlo.
   */
  readonly value: number;
}

/**
 * Nombres visibles de `account_status`. El `CHECK` de la tabla solo admite `active` y
 * `anonymized` hoy, pero el catálogo de estados crece con 002 (`pending_deletion`), así
 * que un valor desconocido se muestra TAL CUAL en vez de traducirse a algo que no es.
 */
const STATUS_LABELS: Record<string, string> = {
  active: 'Activa',
  anonymized: 'Anonimizada',
};

/**
 * Pantalla de perfil y preferencias, con confirmación de cambios (T147, FR-017; T055;
 * rediseño FR-111/FR-113, D-28).
 *
 * QUÉ ES ESTA PANTALLA, EN ORDEN DE LECTURA: (1) quién eres —cabecera de identidad con
 * monograma, nombre y las dos insignias de estado—; (2) qué has hecho —franja de
 * actividad, cuatro conteos del reporte existente—; (3) qué puedes ajustar —el
 * formulario, con la acción primaria de la página—; (4) qué puedes hacer con la cuenta
 * —cambiar contraseña y eliminarla, la segunda apartada y explicada—.
 *
 * El `display_name` POR FIN SE USA VISIBLE, y no solo como valor de un campo: encabeza la
 * cabecera y da las iniciales del monograma. Por eso su ayuda en el formulario lo dice.
 */
@Component({
  selector: 'fc-profile',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    AvatarComponent,
    BadgeComponent,
    BannerComponent,
    ButtonComponent,
    CheckboxComponent,
    ErrorStateComponent,
    InputComponent,
    LinkButtonComponent,
    SelectComponent,
    SkeletonComponent,
  ],
  templateUrl: './profile.component.html',
  styleUrl: './profile.component.css',
})
export class ProfileComponent implements OnInit {
  private readonly fb = inject(FormBuilder);
  private readonly api = inject(ProfileService);

  protected readonly state = signal<LoadState>('loading');
  protected readonly profile = signal<Profile | null>(null);
  protected readonly saving = signal(false);
  protected readonly saved = signal(false);
  protected readonly errorMessage = signal<string | null>(null);

  protected readonly activityState = signal<ActivityState>('loading');
  protected readonly activity = signal<ActivityReport | null>(null);
  /** Cuatro huecos de esqueleto: los mismos que cifras hay, para que la franja no salte. */
  protected readonly activitySlots = [0, 1, 2, 3];

  protected readonly localeOptions: SelectOption[] = [
    { value: 'es-CO', label: 'Español (Colombia)' },
    { value: 'es-MX', label: 'Español (México)' },
    { value: 'en-US', label: 'English (US)' },
  ];

  protected readonly form = this.fb.nonNullable.group({
    displayName: ['', [Validators.required, Validators.minLength(2)]],
    locale: ['es-CO', [Validators.required]],
    notifInApp: [true],
    notifEmail: [true],
  });

  /**
   * Lo que encabeza el perfil. Es el `display_name`, y si no lo hay —cuenta antigua, o
   * nombre solo de espacios— el correo: la cabecera necesita ALGO que decir, y un
   * titular vacío sería una cabecera sin identidad. El monograma se deriva de esta misma
   * cadena, así que nunca hay inicial de un nombre y titular de otro.
   */
  protected readonly identityName = computed<string>(() => {
    const profile = this.profile();
    const name = (profile?.display_name ?? '').trim();
    return name !== '' ? name : (profile?.email ?? '');
  });

  protected readonly stats = computed<ActivityStat[]>(() => {
    const report = this.activity();
    if (report === null) {
      return [];
    }
    return [
      { label: 'Puntos acumulados', value: report.points },
      { label: 'Artículos leídos', value: report.articles_viewed },
      { label: 'Cuestionarios intentados', value: report.quizzes_attempted },
      { label: 'Simulaciones ejecutadas', value: report.simulations_run },
    ];
  });

  public ngOnInit(): void {
    this.load();
    this.loadActivity();
  }

  protected retry(): void {
    this.state.set('loading');
    this.load();
    this.reloadActivity();
  }

  protected statusLabel(): string {
    const status = this.profile()?.account_status ?? '';
    return STATUS_LABELS[status] ?? status;
  }

  protected statusTone(): BadgeTone {
    return this.profile()?.account_status === 'active' ? 'success' : 'warning';
  }

  /**
   * El conteo con el agrupado de miles local, igual que en el reporte. La cifra no se
   * toca: solo se escribe como se escribe aquí (a partir de mil, «1.250» y no «1250»).
   */
  protected display(value: number): string {
    return formatInteger(value);
  }

  private load(): void {
    this.api.getProfile().subscribe({
      next: (profile) => {
        this.profile.set(profile);
        this.form.patchValue({
          displayName: profile.display_name,
          locale: profile.preferences[PREF_LOCALE] ?? 'es-CO',
          notifInApp: profile.preferences[PREF_NOTIF_INAPP] !== 'false',
          notifEmail: profile.preferences[PREF_NOTIF_EMAIL] !== 'false',
        });
        this.state.set('ready');
      },
      error: () => this.state.set('error'),
    });
  }

  private reloadActivity(): void {
    this.activityState.set('loading');
    this.loadActivity();
  }

  /**
   * La franja reutiliza la MISMA lectura que la pantalla hermana de reporte
   * (`ProfileService.getActivityReport` → `GET /me/report`): ni endpoint nuevo, ni
   * cálculo local, ni caché compartida que haya que inventar. Es UNA petición, en
   * paralelo con el perfil, y su fallo es silencioso a propósito.
   *
   * EL FRACASO SE CAZA AQUÍ, con el `catchError` de la propia franja: sin banner, sin
   * reintento, sin ceros de relleno y sin dejarla en «cargando» para siempre —silencio, no
   * esqueleto eterno—. El `EMPTY` cierra el flujo sin emitir, así que el estado se queda
   * en `unavailable` y la franja no se pinta. El resto de la pantalla —identidad,
   * formulario y acciones de cuenta— no depende de estas cifras y sigue funcionando igual.
   */
  private loadActivity(): void {
    this.api
      .getActivityReport()
      .pipe(
        catchError(() => {
          this.activityState.set('unavailable');
          return EMPTY;
        }),
      )
      .subscribe((report) => {
        this.activity.set(report);
        this.activityState.set('ready');
      });
  }

  protected onSubmit(): void {
    if (this.form.invalid || this.saving()) {
      this.form.markAllAsTouched();
      return;
    }
    this.saving.set(true);
    this.saved.set(false);
    this.errorMessage.set(null);

    const { displayName, locale, notifInApp, notifEmail } = this.form.getRawValue();
    this.api
      .updateProfile({
        display_name: displayName,
        preferences: {
          [PREF_LOCALE]: locale,
          [PREF_NOTIF_INAPP]: String(notifInApp),
          [PREF_NOTIF_EMAIL]: String(notifEmail),
        },
      })
      .subscribe({
        next: () => {
          this.saving.set(false);
          // La confirmación es la razón de ser de T147: sin ella, el usuario no
          // tiene forma de saber si el PATCH se guardó o si el clic no llegó.
          this.saved.set(true);
          // La cabecera es ahora donde se ve el nombre, así que el guardado tiene que
          // alcanzarla sin recargar: sin esto, el titular seguiría diciendo el nombre
          // anterior mientras el banner afirma que los cambios se guardaron.
          const current = this.profile();
          if (current !== null) {
            this.profile.set({ ...current, display_name: displayName });
          }
        },
        error: (err: unknown) => {
          this.saving.set(false);
          // El formulario NUNCA se limpia ante un error (Edge Cases, T152): lo
          // que el usuario escribió sigue en pantalla para reintentar.
          this.errorMessage.set(err instanceof ProfileError ? err.message : 'No pudimos guardar los cambios.');
        },
      });
  }
}
