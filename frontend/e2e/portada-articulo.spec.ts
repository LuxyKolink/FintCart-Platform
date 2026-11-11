import { expect, test } from '@playwright/test';

import { waitForVerificationLink } from './support/mailhog';
import { grantRole } from './support/roles';
import { deleteArticleByTitle } from './support/articles';

/**
 * La portada de un artículo: del archivo del editor a la miniatura del catálogo.
 *
 * Cubre lo que ninguna prueba por separado puede cubrir, porque la portada atraviesa cuatro
 * capas y cada una tiene su propia idea de dónde vive el dato:
 *
 *  1. el editor sube el archivo por `POST /editorial/articles/{id}/images`,
 *  2. lo fija con `PUT /editorial/articles/{id}/cover` —asignación completa, no un añadido—,
 *  3. Aprendizaje lo guarda en `articles.cover_image_id` (columnas del ARTÍCULO, no de la
 *     versión: publicar una revisión del cuerpo no puede borrar la portada),
 *  4. y el borde lo devuelve en dos sitios distintos, que es lo que aquí se comprueba que
 *     coinciden: en la respuesta de VERSIÓN (lo que el editor lee al reabrir un borrador) y en
 *     la del CATÁLOGO (lo que ve cualquiera).
 *
 * El paso que justifica la prueba es el recargado: sin `cover_image_id` en `ArticleVersion`
 * —que fue durante un tiempo el estado real del árbol— todo lo demás funciona y la pantalla
 * miente al reabrir, mostrando «Sin portada todavía» sobre un artículo que sí la tiene.
 */

const articulosCreados: string[] = [];

test.afterEach(() => {
  while (articulosCreados.length > 0) {
    const titulo = articulosCreados.pop();
    if (titulo !== undefined) {
      deleteArticleByTitle(titulo);
    }
  }
});

/** PNG de 2x2 generado aquí, igual que en `editor-imagen.spec.ts`: sin dependencias del disco. */
function png(): Buffer {
  return Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR42mP8z8BQz0AEYBxVSF+FAP5FDvcfRYWgAAAAAElFTkSuQmCC',
    'base64',
  );
}

test('la portada que elige el editor es la miniatura del catálogo, y sobrevive a reabrir el borrador', async ({
  page,
}) => {
  const stamp = Date.now();
  const editorEmail = `e2e-portada-editor-${stamp}@fintcart.test`;
  const coordEmail = `e2e-portada-coord-${stamp}@fintcart.test`;
  const password = 'Dem0stracion!2026';
  const title = `Artículo con portada ${stamp}`;
  articulosCreados.push(title);
  const cuerpo = `La miniatura identifica la pieza antes de que nadie lea el titular (${stamp}).`;

  async function registerAndVerify(email: string, displayName: string): Promise<void> {
    await page.goto('/crear-cuenta');
    await page.getByLabel('Nombre para mostrar').fill(displayName);
    await page.getByLabel('Correo electrónico').fill(email);
    await page.getByLabel('Contraseña', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Crear cuenta' }).click();
    await expect(page.getByText('Te enviamos un correo de verificación')).toBeVisible();

    const link = await waitForVerificationLink(email);
    await page.goto(link);
    await expect(page.getByText('Tu correo quedó verificado')).toBeVisible();
  }

  async function login(email: string): Promise<void> {
    await page.goto('/iniciar-sesion');
    await page.getByLabel('Correo electrónico').fill(email);
    await page.getByLabel('Contraseña').fill(password);
    await page.getByRole('button', { name: 'Iniciar sesión' }).click();
    await expect(page).toHaveURL(/\/catalogo/);
  }

  await test.step('registrar editor y coordinador (FR-008: quien publica no es quien escribe)', async () => {
    await registerAndVerify(editorEmail, `Editor portada ${stamp}`);
    grantRole(editorEmail, 'editor');
    await registerAndVerify(coordEmail, `Coordinador portada ${stamp}`);
    grantRole(coordEmail, 'coordinador_editorial');
  });

  await test.step('sin borrador no hay portada, y la pantalla lo dice en vez de esconder el campo', async () => {
    await login(editorEmail);
    await page.getByRole('link', { name: 'Editorial' }).click();
    await expect(page).toHaveURL(/\/editorial$/);

    // La imagen se direcciona por el artículo, y el artículo todavía no existe: no se dibuja
    // un control que fallaría, se explica por qué.
    await expect(page.getByText('La portada se elige después de crear el borrador')).toBeVisible();
    await expect(page.locator('.fc-editor__portada-archivo')).toHaveCount(0);
  });

  await test.step('el editor crea el borrador y fija la portada', async () => {
    await page.getByLabel('Título').fill(title);
    await page.getByLabel('Categoría').selectOption({ label: 'Ahorro' });
    await page.getByLabel('Cuerpo', { exact: true }).fill(cuerpo);
    await page.getByRole('button', { name: 'Crear borrador' }).click();
    await expect(page.getByText('Estado actual:')).toBeVisible();

    const archivo = page.locator('.fc-editor__portada-archivo');
    await expect(archivo).toHaveCount(1);
    await archivo.setInputFiles({ name: 'portada.png', mimeType: 'image/png', buffer: png() });

    // La miniatura que se ve es la que sirve el servidor, no una vista previa local: el `src`
    // lleva el hash del contenido y el navegador tuvo que pedirla.
    const miniatura = page.locator('.fc-editor__portada-img');
    await expect(miniatura).toBeVisible();
    await expect(miniatura).toHaveAttribute('src', /\/media\/images\/[0-9a-f]{64}$/);
    await expect
      .poll(async () => miniatura.evaluate((el: HTMLImageElement) => el.naturalWidth))
      .toBeGreaterThan(0);
    await expect(page.getByRole('button', { name: 'Quitar portada' })).toBeVisible();
  });

  await test.step('al reabrir el borrador la portada sigue ahí (cover_image_id en la versión)', async () => {
    const src = await page.locator('.fc-editor__portada-img').getAttribute('src');
    // Se reabre como lo haría el editor al día siguiente: por «Mis borradores», no recargando
    // el formulario de creación —que es otra pantalla y no lee ninguna versión—.
    await page.goto('/editorial/borradores');
    await page.getByRole('link', { name: 'Seguir editando' }).first().click();
    await expect(page).toHaveURL(/\/editorial\/versiones\//);
    await expect(page.getByText('Estado actual:')).toBeVisible();
    // Aquí es donde fallaba: el hueco vacío y su frase «Sin portada todavía» sobre un
    // artículo que el catálogo ya mostraba con imagen.
    await expect(page.locator('.fc-editor__portada-img')).toHaveAttribute('src', src!);
    await expect(page.getByText('Sin portada todavía')).toHaveCount(0);
  });

  await test.step('quitar la portada vacía el campo y sobrevive a otra recarga', async () => {
    await page.getByRole('button', { name: 'Quitar portada' }).click();
    await expect(page.getByText('Sin portada todavía')).toBeVisible();
    await page.reload();
    await expect(page.getByText('Estado actual:')).toBeVisible();
    await expect(page.getByText('Sin portada todavía')).toBeVisible();
  });

  await test.step('se vuelve a fijar, se envía a revisión y se publica', async () => {
    await page.locator('.fc-editor__portada-archivo').setInputFiles({
      name: 'portada.png',
      mimeType: 'image/png',
      buffer: png(),
    });
    await expect(page.locator('.fc-editor__portada-img')).toBeVisible();
    await page.getByRole('button', { name: 'Guardar cambios' }).click();
    await expect(page.getByText('Guardado.')).toBeVisible();
    await page.getByRole('button', { name: 'Enviar a revisión' }).click();
    await expect(page.getByText('Enviado a revisión.')).toBeVisible();

    await login(coordEmail);
    await page.getByRole('link', { name: 'Revisión' }).click();
    const ficha = page.locator('article', { hasText: String(stamp) });
    await expect(ficha).toBeVisible();
    await ficha.getByRole('button', { name: 'Aprobar y publicar' }).click();
    await expect(ficha).not.toBeVisible();
  });

  await test.step('el catálogo la enseña como miniatura 2:1, no como hueco de color', async () => {
    await page.goto('/catalogo');
    const fila = page.locator('li', { hasText: title });
    const miniatura = fila.locator('.fc-portal__thumb-img');
    await expect(miniatura).toBeVisible();
    await expect(miniatura).toHaveAttribute('src', /\/media\/images\/[0-9a-f]{64}$/);
    await expect
      .poll(async () => miniatura.evaluate((el: HTMLImageElement) => el.naturalWidth))
      .toBeGreaterThan(0);

    // La proporción se declara en el marcado (`width`/`height` 2:1) para que el hueco tenga su
    // tamaño antes de que la imagen llegue: sin eso, cada fila empujaría el listado al cargar.
    const caja = await miniatura.evaluate((el: HTMLImageElement) => ({
      ancho: el.width,
      alto: el.height,
    }));
    expect(caja.ancho / caja.alto).toBeCloseTo(2, 1);
  });
});
