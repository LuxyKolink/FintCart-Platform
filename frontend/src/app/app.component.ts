import { Component, signal, inject } from '@angular/core';
import { Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';

import { AuthService } from './core/auth/auth.service';
import { BrandLogoComponent, ButtonComponent, IconComponent } from './shared/ui';

/**
 * Armazón de la aplicación — barra superior, navegación por rol y cierre de sesión.
 *
 * Es la vigésima superficie y se ve en el 100 % de las vistas (research D-30), así
 * que su estética no puede quedarse atrás mientras se migran las 19 pantallas: un
 * marco viejo alrededor de contenido nuevo se nota en todas.
 *
 * SEIS DECISIONES QUE NO SON EVIDENTES:
 *
 * 1. La navegación se sigue derivando del ROL (`auth.hasRole(...)`), nunca de una
 *    comprobación de autorización hecha en la vista. La vista decide qué enlaces
 *    mostrar; quién puede entrar lo decide el guard (Principio VII).
 * 2. El logotipo pasa a `BrandLogo` en lugar del `<img>` suelto: era la última
 *    referencia a mano a `assets/logo/`, y el componente es el único dueño de esa
 *    ruta (FR-090).
 * 3. El botón que despliega el menú móvil es un `<button>` nativo y no `fc-button`.
 *    El control de divulgación necesita `aria-expanded`/`aria-controls` EN el propio
 *    botón, y esos atributos escritos sobre `<fc-button>` acaban en el elemento
 *    anfitrión, no en el `<button>` interior: un lector de pantalla los ignoraría.
 *    La accesibilidad manda sobre la uniformidad estética.
 * 4. Los enlaces se agrupan en tres bloques —principal, trabajo por rol y cuenta—,
 *    NO se recortan. Un menú que esconde la mitad de las páginas «para que quepa»
 *    cambia un problema de jerarquía por un problema de navegabilidad, y aquí el
 *    criterio de éxito es que no se pierda ninguna página a ningún ancho (FR-124).
 *    «Mis calculadoras» va con «Calculadoras» y no con el bloque de trabajo: no está
 *    detrás de ningún rol —la ve cualquier usuario— y el catálogo publicado y el
 *    taller propio son la misma familia. El bloque de trabajo queda entonces para lo
 *    que sí depende de un rol, y así no aparece vacío nunca.
 * 5. El estado activo lo decide `RouterLinkActive` y no una comparación a mano contra
 *    `router.url`: la directiva escucha las navegaciones, contempla las redirecciones
 *    y expone `aria-current` (`ariaCurrentWhenActive`), y una comparación propia se
 *    quedaría obsoleta en el primer `redirectTo`. `routerLinkActiveOptions` se usa
 *    SOLO donde un enlace es prefijo de otro (`/calculadoras` de `/calculadoras/mis`,
 *    `/editorial` de `/editorial/revision`): sin `exact`, al entrar en la hija se
 *    encendían los dos enlaces y el indicador dejaba de decir dónde estás.
 * 6. El bloque de cuenta NO finge saber quién eres. `AuthService` no expone nombre ni
 *    correo —el access token solo lleva `sub`, `roles` y `scopes`, ver
 *    `services/auth-server/internal/token/claims.go`—, así que unas iniciales
 *    calculadas a partir de `sub` serían basura con forma de dato: dos letras de un
 *    UUID presentadas como si identificaran a alguien. Se descartó ese camino y el
 *    hueco lo ocupa el icono neutro `user`, decorativo, con «Tu perfil» al lado
 *    diciendo lo que hay detrás. Cero peticiones nuevas y cero identificadores
 *    derivados.
 */
@Component({
  selector: 'fc-root',
  standalone: true,
  imports: [
    RouterOutlet,
    RouterLink,
    RouterLinkActive,
    BrandLogoComponent,
    ButtonComponent,
    IconComponent,
  ],
  templateUrl: './app.component.html',
  styleUrl: './app.component.css',
})
export class AppComponent {
  protected readonly auth = inject(AuthService);
  private readonly router = inject(Router);

  /** Solo tiene efecto por debajo de `--bp-xl`; encima, el menú es siempre horizontal. */
  protected readonly menuOpen = signal(false);

  protected toggleMenu(): void {
    this.menuOpen.update((open) => !open);
  }

  protected closeMenu(): void {
    this.menuOpen.set(false);
  }

  protected onLogout(): void {
    this.auth.logout().subscribe(() => {
      void this.router.navigateByUrl('/iniciar-sesion');
    });
  }
}
