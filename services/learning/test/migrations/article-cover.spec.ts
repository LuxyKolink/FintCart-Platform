/**
 * Migración de la portada del artículo: `20261110152500_article_cover`.
 *
 * Es una migración ADITIVA —una columna anulable, sin relleno— así que lo que hay que probar
 * no es una conversión de datos sino las tres reglas que la hacen útil, y todas viven en
 * PostgreSQL 16 real: `pg-mem` no reproduce `CHECK` con expresiones regulares ni el
 * comportamiento de una clave ajena con `ON DELETE SET NULL`, y daría por bueno lo que no
 * entiende.
 *
 *   1. La columna nace vacía y admite el hash de una imagen del artículo.
 *   2. Un identificador que no es SHA-256 se RECHAZA: sin el `CHECK`, «el id es el hash» sería
 *      una promesa que nadie comprueba.
 *   3. Borrar la imagen deja al artículo SIN portada, no lo rompe ni se lleva el artículo por
 *      delante: es `ON DELETE SET NULL` y no `CASCADE`, y ese es el caso que más importa
 *      porque el artículo sigue publicado sin miniatura.
 *   4. El borrado del ARTÍCULO sigue funcionando con el ciclo de claves ajenas (artículo →
 *      imágenes con `CASCADE`, imagen → portada con `SET NULL`).
 */
import { BaseDeMigraciones, describeConBaseReal } from '../support/migraciones';

const PORTADA = '20261110152500_article_cover.up.sql';

/** Un SHA-256 con la forma que exige la tabla: 64 dígitos hexadecimales en minúscula. */
const HASH = 'c0ffee'.repeat(10) + 'abcd';

describeConBaseReal('migración de la portada del artículo', () => {
  let base: BaseDeMigraciones;

  beforeEach(async () => {
    base = await BaseDeMigraciones.crear();
    // Se parte del estado ANTERIOR a la migración: así lo que se mide es lo que la
    // migración hace, no el esquema entero aplicado de golpe.
    await base.aplicarHasta(BaseDeMigraciones.indiceDe(PORTADA) - 1);
  });

  afterEach(async () => {
    await base.cerrar();
  });

  /** Un artículo con una categoría cualquiera (la FK de la categoría es `NOT NULL`). */
  async function sembrarArticulo(): Promise<string> {
    const [categoria] = await base.filas<{ id: string }>(
      // Nombre, slug Y posición únicos: la tabla tiene índices únicos parciales sobre los
      // tres (los del catálogo real), y una categoría de prueba chocaría con la de otra
      // prueba del mismo esquema.
      `INSERT INTO categories (name, slug, position)
       SELECT 'Ahorro ' || gen_random_uuid()::text,
              'ahorro-' || gen_random_uuid()::text,
              coalesce(max(position), 0) + 1
         FROM categories
       RETURNING id`,
    );
    if (!categoria) throw new Error('no se pudo sembrar la categoría');

    const [articulo] = await base.filas<{ id: string }>(
      `INSERT INTO articles (title, category_id, author_id)
       VALUES ('Artículo con portada', $1, gen_random_uuid()) RETURNING id`,
      [categoria.id],
    );
    if (!articulo) throw new Error('no se pudo sembrar el artículo');
    return articulo.id;
  }

  /** Una imagen del artículo, con el hash indicado. */
  async function sembrarImagen(articleId: string, imageId: string): Promise<void> {
    await base.filas(
      `INSERT INTO article_images (id, article_id, mime_type, byte_size, width, height, bytes, uploaded_by)
       VALUES ($1, $2, 'image/png', 1, 1, 1, '\\x00'::bytea, gen_random_uuid())`,
      [imageId, articleId],
    );
  }

  it('añade la columna anulable y acepta la portada de una imagen del artículo', async () => {
    const articulo = await sembrarArticulo();
    await base.aplicarUna(PORTADA);
    await sembrarImagen(articulo, HASH);

    await base.filas('UPDATE articles SET cover_image_id = $2 WHERE id = $1', [articulo, HASH]);

    const fila = await base.fila<{ cover_image_id: string | null }>(
      'SELECT cover_image_id FROM articles WHERE id = $1',
      [articulo],
    );
    expect(fila?.cover_image_id).toBe(HASH);
  });

  it('nace SIN relleno: un artículo existente queda sin portada', async () => {
    const articulo = await sembrarArticulo();

    await base.aplicarUna(PORTADA);

    const fila = await base.fila<{ cover_image_id: string | null }>(
      'SELECT cover_image_id FROM articles WHERE id = $1',
      [articulo],
    );
    // `null` y no cadena vacía: «no hay portada» es un hecho del dato y el contrato lo
    // proyecta como `''`, pero en la base la cadena vacía no es un SHA-256.
    expect(fila?.cover_image_id).toBeNull();
  });

  it('rechaza una portada que no es un SHA-256 hexadecimal', async () => {
    const articulo = await sembrarArticulo();
    await base.aplicarUna(PORTADA);

    const mensaje = await base.falla('UPDATE articles SET cover_image_id = $2 WHERE id = $1', [
      articulo,
      'no-es-un-hash',
    ]);

    expect(mensaje).toMatch(/articles_cover_image_id_is_sha256/);
  });

  it('borrar la imagen deja al artículo SIN portada (ON DELETE SET NULL)', async () => {
    const articulo = await sembrarArticulo();
    await base.aplicarUna(PORTADA);
    await sembrarImagen(articulo, HASH);
    await base.filas('UPDATE articles SET cover_image_id = $2 WHERE id = $1', [articulo, HASH]);

    await base.filas('DELETE FROM article_images WHERE id = $1', [HASH]);

    const fila = await base.fila<{ cover_image_id: string | null }>(
      'SELECT cover_image_id FROM articles WHERE id = $1',
      [articulo],
    );
    expect(fila?.cover_image_id).toBeNull();
    // Y el artículo SIGUE ahí: es la diferencia entre `SET NULL` y `CASCADE`, y el motivo
    // por el que la acción es la primera.
    const articulos = await base.fila<{ n: string }>('SELECT count(*)::text AS n FROM articles');
    expect(articulos?.n).toBe('1');
  });

  it('borrar el artículo con portada no falla por el ciclo de claves ajenas', async () => {
    const articulo = await sembrarArticulo();
    await base.aplicarUna(PORTADA);
    await sembrarImagen(articulo, HASH);
    await base.filas('UPDATE articles SET cover_image_id = $2 WHERE id = $1', [articulo, HASH]);

    // Sin excepción: la cascada borra las imágenes y el `SET NULL` no encuentra filas que
    // actualizar más allá de la que se está borrando.
    await base.filas('DELETE FROM articles WHERE id = $1', [articulo]);

    const imagenes = await base.fila<{ n: string }>(
      'SELECT count(*)::text AS n FROM article_images',
    );
    expect(imagenes?.n).toBe('0');
  });

  it('la reversión retira la columna y sus restricciones', async () => {
    await base.aplicarUna(PORTADA);

    // Se ejecuta el `.down.sql` REAL, no una copia de sus órdenes: una reversión que solo se
    // prueba reescribiéndola a mano no prueba la que se va a ejecutar.
    await base.revertirUna(PORTADA);

    const columnas = await base.filas<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = 'articles'`,
    );
    expect(columnas.map((c) => c.column_name)).not.toContain('cover_image_id');
  });
});
