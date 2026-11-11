/**
 * Capturador de pantallas de FintCart — el que produjo las imágenes de esta carpeta.
 *
 * Uso, con la pila de `dev/up` levantada:
 *
 *     node docs/capturas/capturar.mjs docs/capturas/pantallas.json
 *
 * El spec se lee de un JSON (ver `pantallas.json`) para que la lista de pantallas sea un dato
 * y no una secuencia de comandos que hay que reconstruir leyendo el historial de la terminal.
 *
 * Inicia sesión POR LA INTERFAZ aunque una cookie inyectada sería más rápida: lo capturado es
 * la pantalla, y un formulario de acceso que no funciona no está demostrado por una cookie.
 */
import { mkdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

// Playwright se resuelve desde el `node_modules` del frontend: es el único sitio donde está
// instalado, y `docs/` no tiene dependencias propias.
const aquí = dirname(fileURLToPath(import.meta.url));
const requerir = createRequire(resolve(aquí, '../../frontend/package.json'));
const { chromium } = requerir('playwright');

const spec = JSON.parse(await readFile(process.argv[2] ?? resolve(aquí, 'pantallas.json'), 'utf8'));
const { base, out, password } = spec;
mkdirSync(out, { recursive: true });

const navegador = await chromium.launch();

for (const toma of spec.shots) {
  // `out` se puede reescribir por toma: escritorio y móvil acaban en carpetas distintas sin
  // necesidad de un spec por cada una.
  const destino = toma.out ?? out;
  mkdirSync(destino, { recursive: true });

  const contexto = await navegador.newContext({
    viewport: { width: toma.width ?? 1440, height: toma.height ?? 900 },
    deviceScaleFactor: 2,
    locale: 'es-CO',
    timezoneId: 'America/Bogota',
    reducedMotion: 'reduce',
  });
  const página = await contexto.newPage();
  const problemas = [];
  página.on('console', (m) => {
    if (m.type() === 'error') problemas.push(m.text().slice(0, 140));
  });
  página.on('pageerror', (e) => problemas.push(String(e).slice(0, 140)));

  if (toma.email) {
    try {
      await página.goto(`${base}/iniciar-sesion`, { waitUntil: 'networkidle' });
      await página.getByLabel('Correo electrónico').fill(toma.email);
      await página.getByLabel('Contraseña').fill(password);
      await página.getByRole('button', { name: 'Iniciar sesión' }).click();
      await página.waitForURL(/\/catalogo/, { timeout: 30000 });
      console.log(`sesión: ${toma.name}`);
    } catch (e) {
      console.log(`[${toma.name}] LOGIN FALLÓ (${toma.email}): ${String(e).slice(0, 120)}`);
      await página.screenshot({ path: `${destino}/${toma.name}-fallo-login.png`, fullPage: true });
      await contexto.close();
      continue;
    }
  }

  for (const pantalla of toma.pages) {
    try {
      await página.goto(`${base}${pantalla.path}`, { waitUntil: 'networkidle' });
      if (pantalla.wait) {
        await página.getByText(pantalla.wait, { exact: false }).first().waitFor({ timeout: 15000 });
      }
      for (const paso of pantalla.steps ?? []) {
        if (paso.fill) await página.getByLabel(paso.fill).fill(paso.value);
        if (paso.click) await página.getByRole('button', { name: paso.click }).first().click();
        // El resultado del simulador llega por gRPC a través del Gateway: sin esta pausa se
        // captura la tarjeta de carga.
        await página.waitForTimeout(400);
      }
      await página.waitForTimeout(900);
      // Un elemento `position: sticky` (el panel lateral del constructor, la barra de acciones
      // del simulador) se pinta UNA vez, en su posición pegada, cuando el navegador cose la
      // página completa para la captura. El resultado es una imagen que parece rota: el panel
      // aparece recortado por arriba y por abajo aunque en pantalla se vea entero. Se anula la
      // pegajosidad solo para el disparo, así que la captura miente menos que el recorte: es la
      // página completa en su flujo normal, sin el desplazamiento que introduce el pegamento.
      await página.addStyleTag({
        content: '.sticky-anulado { position: static !important; }',
      });
      await página.evaluate(() => {
        for (const el of Array.from(document.querySelectorAll('*'))) {
          const posicion = getComputedStyle(el).position;
          if (posicion === 'sticky' || posicion === 'fixed') el.classList.add('sticky-anulado');
        }
      });
      await página.waitForTimeout(150);
      const archivo = `${destino}/${toma.name}-${pantalla.name}.png`;
      await página.screenshot({ path: archivo, fullPage: pantalla.full !== false });
      console.log(`ok ${archivo}`);
    } catch (e) {
      console.log(`[${toma.name}/${pantalla.name}] FALLÓ: ${String(e).slice(0, 140)}`);
      await página.screenshot({ path: `${destino}/${toma.name}-${pantalla.name}-error.png`, fullPage: true });
    }
  }
  if (problemas.length) console.log(`[${toma.name}] consola: ${problemas.slice(0, 3).join(' | ')}`);
  await contexto.close();
}

await navegador.close();
