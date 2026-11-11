import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';

import { ProfileError, ProfileService } from './profile.service';
import { ProfileComponent } from './profile.component';

/**
 * T060 / FR-118: la pantalla de perfil declara su carga y su error, y **no limpia** el
 * formulario cuando el guardado falla (Edge Cases de 001: lo que el usuario escribió sigue
 * ahí para reintentar).
 *
 * EL DOBLE SE PONE AL DÍA, EL COMPONENTE NO SE DISCULPA. La pantalla lee cuatro cifras de
 * `/me/report` con `getActivityReport` (la misma lectura que `/perfil/reporte`), así que el
 * doble la declara igual que declara `getProfile`. Lo que NO se hace es defender el
 * componente con un `typeof api.getActivityReport === 'function'`: en producción el método
 * existe siempre, así que esa guarda no protege a nadie y sí deja código muerto —una
 * defensa que existe solo para un mock desactualizado—. El contrato del servicio es el
 * contrato del servicio; el mock lo cumple o se corrige.
 *
 * ESAS CIFRAS SON CONTEO, NO DINERO: `points`, `articles_viewed`, `quizzes_attempted` y
 * `simulations_run` son enteros del contrato, así que aquí no hay escala decimal que perder.
 */
describe('ProfileComponent', () => {
  let api: {
    getProfile: jasmine.Spy;
    updateProfile: jasmine.Spy;
    getActivityReport: jasmine.Spy;
  };

  const profile = {
    user_id: 'u1',
    email: 'mariana@correo.com',
    display_name: 'Mariana López',
    email_verified: true,
    account_status: 'active',
    preferences: { locale: 'es-CO', notif_inapp: 'true', notif_email: 'true' },
    roles: ['usuario'],
  };

  /**
   * Cifras conocidas y NO redondas: 1250 obliga a que el agrupado de miles se vea (1.250),
   * que es la única transformación que la pantalla hace sobre el dato. Cualquier otra
   * —redondear, abreviar, inventar— la delata una aserción de igualdad exacta.
   */
  const report = {
    user_id: 'u1',
    points: 1250,
    articles_viewed: 12,
    quizzes_attempted: 4,
    simulations_run: 7,
  };

  beforeEach(() => {
    api = {
      getProfile: jasmine.createSpy('getProfile').and.returnValue(of(profile)),
      updateProfile: jasmine.createSpy('updateProfile').and.returnValue(of({})),
      getActivityReport: jasmine.createSpy('getActivityReport').and.returnValue(of(report)),
    };
  });

  async function render(): Promise<ComponentFixture<ProfileComponent>> {
    await TestBed.configureTestingModule({
      imports: [ProfileComponent],
      providers: [provideRouter([]), { provide: ProfileService, useValue: api }],
    }).compileComponents();

    const fixture = TestBed.createComponent(ProfileComponent);
    fixture.detectChanges();
    return fixture;
  }

  it('shows the account facts including the real state, not a hardcoded one', async () => {
    const host = (await render()).nativeElement as HTMLElement;

    expect(host.textContent).toContain('mariana@correo.com');
    expect(host.textContent).toContain('Activa');
    expect(host.textContent).toContain('Verificado');
  });

  it('does not translate an account state it does not know', async () => {
    api.getProfile.and.returnValue(of({ ...profile, account_status: 'pending_deletion' }));
    const host = (await render()).nativeElement as HTMLElement;

    // 002 añadirá estados nuevos; inventarles una traducción sería peor que enseñarlos.
    expect(host.textContent).toContain('pending_deletion');
  });

  it('shows an error state with retry and reloads on demand', async () => {
    api.getProfile.and.returnValue(throwError(() => new Error('boom')));
    const fixture = await render();
    const host = fixture.nativeElement as HTMLElement;

    expect(host.textContent).toContain('No pudimos cargar tu perfil');

    api.getProfile.and.returnValue(of(profile));
    (host.querySelector('fc-error-state button') as HTMLButtonElement).click();
    fixture.detectChanges();

    expect(host.textContent).toContain('mariana@correo.com');
  });

  it('fills the form from the server preferences', async () => {
    const fixture = await render();
    const form = (fixture.componentInstance as unknown as { form: { getRawValue(): Record<string, unknown> } })
      .form;

    expect(form.getRawValue()).toEqual({
      displayName: 'Mariana López',
      locale: 'es-CO',
      notifInApp: true,
      notifEmail: true,
    });
  });

  it('keeps what the user typed when the save fails', async () => {
    api.updateProfile.and.returnValue(
      throwError(() => new ProfileError('offline', 'Parece que perdiste la conexión.')),
    );
    const fixture = await render();
    const internals = fixture.componentInstance as unknown as {
      form: { patchValue(value: object): void };
      onSubmit(): void;
    };

    internals.form.patchValue({ displayName: 'Nombre nuevo' });
    internals.onSubmit();
    fixture.detectChanges();

    const host = fixture.nativeElement as HTMLElement;
    expect(host.textContent).toContain('Parece que perdiste la conexión');
    expect(internals.form).toBeDefined();
    // El dato escrito sigue en el formulario.
    expect((fixture.componentInstance as unknown as { form: { getRawValue(): { displayName: string } } })
      .form.getRawValue().displayName).toBe('Nombre nuevo');
  });

  it('confirms the save, which is the whole point of the screen', async () => {
    const fixture = await render();
    const internals = fixture.componentInstance as unknown as { onSubmit(): void };
    internals.onSubmit();
    fixture.detectChanges();

    expect((fixture.nativeElement as HTMLElement).textContent).toContain(
      'Tus cambios se guardaron correctamente',
    );
  });

  /**
   * FR-113: la franja de actividad pinta las cuatro cifras TAL COMO llegan del servidor.
   *
   * La única transformación admitida es el agrupado de miles local (`formatInteger`), que
   * es formato y no valor. Por eso se compara la lista completa de cifras: una que falte
   * —un cero escrito a mano, una cifra inventada— o una redondeada rompen la igualdad.
   */
  it('paints the four activity figures exactly as they arrive, only grouped', async () => {
    const host = (await render()).nativeElement as HTMLElement;

    const figures = Array.from(host.querySelectorAll('.fc-perfil__stat-value')).map((node) =>
      (node.textContent ?? '').trim(),
    );

    expect(figures).toEqual(['1.250', '12', '4', '7']);
    expect(host.textContent).toContain('Puntos acumulados');
    expect(host.textContent).toContain('Artículos leídos');
    expect(host.textContent).toContain('Cuestionarios intentados');
    expect(host.textContent).toContain('Simulaciones ejecutadas');
    // El acceso al reporte completo sigue en la franja, que es donde está su dato.
    const reportLinks = Array.from(host.querySelectorAll('a')).filter(
      (link) => (link.textContent ?? '').trim() === 'Ver reporte de actividad',
    );
    expect(reportLinks.length).toBe(1);
  });

  /**
   * LA GARANTÍA QUE IMPORTA: el fallo de un adorno nunca puede tumbar la pantalla.
   *
   * El reporte vive en otro recurso (`/me/report`) y no alimenta ni la identidad ni el
   * formulario ni las acciones de cuenta, así que su error se captura en la propia franja
   * —su `error`, no el de la pantalla— y la deja FUERA del DOM. Dos cosas se afirman aquí:
   *  *  que no queda en «cargando» para siempre (silencio, no esqueleto eterno);
   *  *  que no se dibuja ni un cero de relleno: una cifra que no vino del servidor es un
   *     dato falso (Principio VIII, nota N-15).
   */
  it('renders the whole screen when the activity report fails, without a strip or a skeleton', async () => {
    api.getActivityReport.and.returnValue(throwError(() => new Error('report down')));
    const fixture = await render();
    const host = fixture.nativeElement as HTMLElement;
    const internals = fixture.componentInstance as unknown as { activityState(): string };

    // La franja no existe: ni cifras, ni ceros, ni un mensaje de error por un adorno.
    expect(host.querySelector('.fc-perfil__stats')).toBeNull();
    expect(host.textContent).not.toContain('Puntos acumulados');
    // Silencio, no esqueleto eterno.
    expect(internals.activityState()).toBe('unavailable');
    expect(host.querySelectorAll('fc-skeleton').length).toBe(0);

    // Y el resto de la pantalla está entero: identidad, ajustes y acciones de cuenta.
    expect(host.querySelector('h1')?.textContent).toContain('Mariana López');
    expect(host.textContent).toContain('Tu perfil');
    expect(host.textContent).toContain('Datos y preferencias');
    expect(host.textContent).toContain('Guardar cambios');
    expect(host.textContent).toContain('Cambiar contraseña');
    expect(host.textContent).toContain('Eliminar mi cuenta');
    expect(host.querySelector('form input')).not.toBeNull();
  });
});
