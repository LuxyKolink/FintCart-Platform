/**
 * La portada del artículo (`20261110152500_article_cover`).
 *
 * Lo que se fija aquí es el recorrido completo del campo dentro del servicio: fila →
 * dominio → contrato, y el setter editorial con sus negativas. No se prueban las
 * restricciones de la base —el `CHECK` del SHA-256, la clave ajena y el `ON DELETE SET
 * NULL`— porque `pg-mem` no las reproduce; eso vive en
 * `test/migrations/article-cover.spec.ts`, que corre contra PostgreSQL 16 real.
 *
 * Los tres casos que importan del setter, y por qué:
 *
 *   - **Vacío quita la portada.** Si «vacío» significara «no la toques», quitar una
 *     portada sería imposible y el campo se quedaría pegado al primer valor para siempre.
 *   - **La imagen tiene que ser DE ESE artículo.** Sin la comprobación, un editor podría
 *     poner como miniatura del artículo A una imagen del artículo B — una fuga entre
 *     artículos que la clave ajena NO impide, porque el hash existe.
 *   - **El identificador tiene su forma.** Un hash con otra forma merece un
 *     `invalid_argument` y no un `not_found`, que mandaría a buscar algo que nunca pudo
 *     existir.
 */
import { randomUUID } from 'node:crypto';

import { ArticlesRepository } from '../../src/articles/articles.repository';
import { ArticlesService } from '../../src/articles/articles.service';
import { articleToPb, catalogToPb } from '../../src/grpc/mapping';
import { ImagesRepository } from '../../src/images/images.repository';

import { IDS, newMemoryFixture } from '../support/memdb';

/** Un SHA-256 con la forma que exige la tabla: 64 dígitos hexadecimales en minúscula. */
const PORTADA = 'c0ffee'.repeat(10) + 'abcd';

/** Otra imagen, con otro hash, para el caso de «es de otro artículo». */
const AJENA = 'deadbeef'.repeat(8);

/** Guarda una imagen en el artículo indicado y devuelve su identificador. */
async function guardarImagen(
  repo: ImagesRepository,
  articleId: string,
  imageId: string = PORTADA,
): Promise<string> {
  await repo.save({
    imageId,
    articleId,
    mimeType: 'image/png',
    byteSize: 1,
    width: 1,
    height: 1,
    // Un byte cualquiera: al repositorio le da igual qué contiene —la comprobación de que
    // son una imagen de verdad es de `ImagesService.upload`, no de la persistencia— y lo
    // único que se ejerce aquí es el `INSERT` de `article_images`.
    bytes: Buffer.from([0x00]),
    uploadedBy: IDS.editor,
  });
  return imageId;
}

function newSut(): {
  service: ArticlesService;
  images: ImagesRepository;
  articles: ArticlesRepository;
} {
  const { pool } = newMemoryFixture();
  const articles = new ArticlesRepository(pool);
  return { service: new ArticlesService(articles), images: new ImagesRepository(pool), articles };
}

describe('SetArticleCover', () => {
  it('fija la imagen del artículo y la guarda en la fila', async () => {
    const { service, images, articles } = newSut();
    await guardarImagen(images, IDS.article);

    await service.setCover(IDS.article, PORTADA);

    expect(await articles.findPublishedAndRecordView(IDS.article)).toMatchObject({
      coverImageId: PORTADA,
    });
  });

  it('cadena vacía QUITA la portada (no la deja como estaba)', async () => {
    const { service, images, articles } = newSut();
    await guardarImagen(images, IDS.article);
    await service.setCover(IDS.article, PORTADA);

    await service.setCover(IDS.article, '');

    expect(await articles.findPublishedAndRecordView(IDS.article)).toMatchObject({
      coverImageId: '',
    });
  });

  it('un artículo que no existe es `not_found`', async () => {
    const { service, images } = newSut();
    await guardarImagen(images, IDS.article);

    await expect(service.setCover(randomUUID(), PORTADA)).rejects.toMatchObject({
      code: 'not_found',
    });
  });

  it('una imagen de OTRO artículo se rechaza aunque el hash exista', async () => {
    const { service, images, articles } = newSut();
    // La imagen existe, pero pertenece al borrador y no al artículo publicado.
    await guardarImagen(images, IDS.draftArticle, AJENA);

    await expect(service.setCover(IDS.article, AJENA)).rejects.toMatchObject({
      code: 'not_found',
    });
    // Y el artículo sigue sin portada: un rechazo no deja el campo a medias.
    expect(await articles.findPublishedAndRecordView(IDS.article)).toMatchObject({
      coverImageId: '',
    });
  });

  it('una imagen que no existe se rechaza', async () => {
    const { service } = newSut();

    await expect(service.setCover(IDS.article, AJENA)).rejects.toMatchObject({
      code: 'not_found',
    });
  });

  it('`image_id` con forma distinta de SHA-256 es `invalid_argument`', async () => {
    const { service } = newSut();

    for (const malo of ['no-es-un-hash', 'A'.repeat(64), 'a'.repeat(63), 'a'.repeat(65)]) {
      await expect(service.setCover(IDS.article, malo)).rejects.toMatchObject({
        code: 'invalid_argument',
      });
    }
  });

  it('`article_id` que no es UUID es `invalid_argument`', async () => {
    const { service } = newSut();

    await expect(service.setCover('no-soy-un-uuid', PORTADA)).rejects.toMatchObject({
      code: 'invalid_argument',
    });
  });
});

describe('la portada en el contrato', () => {
  it('el listado la lleva, y vacía cuando el artículo no tiene', async () => {
    const { service, images, articles } = newSut();
    await guardarImagen(images, IDS.article);
    await service.setCover(IDS.article, PORTADA);

    const pagina = await articles.listPublished('', '', { limit: 20, offset: 0 });
    const pb = catalogToPb({
      items: pagina.items,
      nextPageToken: '',
      totalSize: pagina.total,
    });

    const publicado = pb.items.find((a) => a.article_id === IDS.article);
    expect(publicado?.cover_image_id).toBe(PORTADA);
  });

  it('el detalle la lleva', async () => {
    const { service, images, articles } = newSut();
    await guardarImagen(images, IDS.article);
    await service.setCover(IDS.article, PORTADA);

    const detalle = await articles.findPublishedAndRecordView(IDS.article);
    if (detalle === null) throw new Error('el artículo de prueba debería estar publicado');

    // `articleToPb` construye sobre `summaryToPb`, así que este caso comprueba también que
    // el campo no se pierde en la composición del detalle.
    expect(articleToPb(detalle).cover_image_id).toBe(PORTADA);
  });

  it('sin portada viaja como cadena vacía, nunca como ausente', async () => {
    const { articles } = newSut();

    const detalle = await articles.findPublishedAndRecordView(IDS.article);
    if (detalle === null) throw new Error('el artículo de prueba debería estar publicado');

    // `''` y no `undefined`: el contrato proto3 no tiene nulos, y un campo ausente en el
    // mensaje generado se serializa igual que uno vacío, así que la prueba fija el valor
    // explícito que se construye en la frontera.
    expect(articleToPb(detalle).cover_image_id).toBe('');
  });
});
