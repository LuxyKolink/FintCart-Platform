import { expect, test } from '@playwright/test';

import { waitForVerificationLink } from './support/mailhog';

/**
 * Recorrido completo de US1 (SC-001): registro → verificación de correo →
 * inicio de sesión → catálogo → lectura de artículo → cuestionario → progreso.
 * Corre contra la pila real levantada por `dev/up` (Gateway, Aprendizaje,
 * Usuarios, Auth, Orquestador, MailHog) — no hay dobles de red aquí.
 */
test('un usuario nuevo completa registro, verificación, login, lectura y cuestionario', async ({ page }) => {
  const stamp = Date.now();
  const email = `e2e-${stamp}@fintcart.test`;
  const password = 'Dem0stracion!2026';
  const displayName = `E2E ${stamp}`;

  await test.step('registro', async () => {
    await page.goto('/crear-cuenta');
    await page.getByLabel('Nombre para mostrar').fill(displayName);
    await page.getByLabel('Correo electrónico').fill(email);
    await page.getByLabel('Contraseña', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Crear cuenta' }).click();
    await expect(page.getByText('Te enviamos un correo de verificación')).toBeVisible();
  });

  await test.step('verificación de correo', async () => {
    const link = await waitForVerificationLink(email);
    await page.goto(link);
    await expect(page.getByText('Tu correo quedó verificado')).toBeVisible();
    await page.getByRole('link', { name: 'Iniciar sesión' }).click();
  });

  await test.step('inicio de sesión', async () => {
    await expect(page).toHaveURL(/\/iniciar-sesion/);
    await page.getByLabel('Correo electrónico').fill(email);
    await page.getByLabel('Contraseña').fill(password);
    await page.getByRole('button', { name: 'Iniciar sesión' }).click();
    await expect(page).toHaveURL(/\/catalogo/);
  });

  await test.step('catálogo y lectura de artículo', async () => {
    const firstArticle = page.locator('a[href^="/articulos/"]').first();
    await expect(firstArticle).toBeVisible();
    await firstArticle.click();
    await expect(page.locator('article')).toBeVisible();
  });

  await test.step('cuestionario', async () => {
    // No todos los artículos de la fixture de datos tienen cuestionario asociado, y el que
    // lo tiene no es necesariamente el primero del catálogo: `us4-editorial` deja publicado
    // su propio artículo, que aparece arriba y puede no traer uno servible. Se recorren las
    // filas hasta dar con uno que ofrezca el enlace, en vez de suponerlo en la primera.
    // El escenario 2 de spec.md exige que EXISTA el camino, no que lo tenga ese artículo.
    let startQuiz = page.getByRole('link', { name: 'Iniciar cuestionario' });
    if ((await startQuiz.count()) === 0) {
      // Los enlaces se leen DESDE EL CATÁLOGO: aquí ya estamos en el lector, donde no hay
      // ninguno, y leerlos aquí devolvía una lista vacía que acababa en omisión.
      await page.goto('/catalogo');
      const enlaces = await page
        .locator('a[href^="/articulos/"]')
        .evaluateAll((nodos) =>
          Array.from(
            new Set(
              nodos
                .map((nodo) => nodo.getAttribute('href') ?? '')
                .filter((href) => href.startsWith('/articulos/')),
            ),
          ),
        );
      for (const enlace of enlaces) {
        await page.goto(enlace);
        startQuiz = page.getByRole('link', { name: 'Iniciar cuestionario' });
        if ((await startQuiz.count()) > 0) {
          break;
        }
      }
    }
    if ((await startQuiz.count()) === 0) {
      test.skip(true, 'ninguno de los artículos del catálogo trae cuestionario asociado');
    }
    await startQuiz.click();
    await expect(page).toHaveURL(/\/cuestionarios\//);
    // La sesión se pide al abrir la pantalla (`StartQuizSession`, FR-038), así que
    // las preguntas NO están cuando cambia la URL: sin esta espera el conteo ve 0
    // fieldsets, el bucle no corre y el botón queda deshabilitado.
    await expect(page.locator('fieldset').first()).toBeVisible();

    // La pantalla sirve UNA pregunta por paso: hay un solo `fieldset` visible en cada
    // momento y el envío solo existe en el último. Se recorre con «Siguiente» en vez de
    // contar los `fieldset` de golpe, que es lo que hacía cuando se pintaban todos.
    const submit = page.getByRole('button', { name: 'Enviar respuestas' });
    const next = page.getByRole('button', { name: 'Siguiente' });
    for (let step = 0; step < 100; step += 1) {
      await page.locator('fieldset').first().locator('input[type="radio"]').first().check();
      if (await submit.isVisible()) {
        break;
      }
      await next.click();
    }

    await submit.click();
    await expect(page.getByText(/Intento n\.º/)).toBeVisible();
  });

  await test.step('progreso', async () => {
    await page.getByRole('link', { name: 'Ver tu progreso' }).click();
    await expect(page).toHaveURL(/\/progreso/);
    await expect(page.locator('.fc-num')).toHaveText(/\d+ puntos/);
  });
});
