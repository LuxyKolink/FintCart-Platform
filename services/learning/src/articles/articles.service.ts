/**
 * Capa de aplicación del catálogo (Principio IX).
 *
 * Entre el transporte y el repositorio hay poco que decidir, y lo poco que hay está
 * aquí: validar el identificador antes de que llegue al SQL, resolver la paginación y
 * convertir «no hay fila» en un error de dominio.
 *
 * Lo que NO hace: no conoce protobuf, no formatea respuestas y no sabe qué es un
 * `PageResponse`. Esa traducción vive en `grpc/mapping.ts`.
 */
import { Injectable } from '@nestjs/common';

import type { Count } from '../common/counts';
import { invalidArgument, notFound } from '../common/errors';
import { nextPageToken, resolvePage, type PageRequestLike } from '../common/pagination';

import type { ArticleDetail, ArticleSummary, CoverOutcome } from './articles.repository';
import { ArticlesRepository } from './articles.repository';

/** Página del catálogo lista para el contrato. */
export interface CatalogPage {
  readonly items: readonly ArticleSummary[];
  readonly nextPageToken: string;
  readonly totalSize: Count;
}

/** Un UUID canónico en cualquiera de sus versiones. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * SHA-256 en hexadecimal: la forma de `article_images.id`, y por tanto la de la portada.
 *
 * Se valida aquí y no solo en la base porque un identificador con otra forma merece
 * `INVALID_ARGUMENT` («lo que mandaste no es un identificador») y no un `not_found` que
 * mandaría a quien depura a buscar una imagen que nunca pudo existir. Es la misma
 * comprobación que hace `images.service.ts` al servir una imagen: el mismo dato, la misma
 * forma, en los dos caminos.
 */
const SHA256 = /^[0-9a-f]{64}$/;

@Injectable()
export class ArticlesService {
  public constructor(private readonly repository: ArticlesRepository) {}

  /**
   * Catálogo publicado (FR-010, SC-009).
   *
   * «Sin filtrar» se expresa con `categoryId` y `category` vacíos y no es un error: el
   * catálogo completo es la vista por defecto de la SPA. Cuando `categoryId` no está
   * vacío se valida como UUID antes de llegar al SQL (el mismo motivo que
   * `getArticle`); el filtro por nombre es el heredado de 001.
   */
  public async listPublished(
    categoryId: string,
    category: string,
    page: PageRequestLike | undefined,
  ): Promise<CatalogPage> {
    if (categoryId !== '' && !UUID.test(categoryId)) {
      throw invalidArgument(`category_id no es un UUID: ${JSON.stringify(categoryId)}`);
    }
    const window = resolvePage(page);
    const result = await this.repository.listPublished(categoryId, category.trim(), window);

    return {
      items: result.items,
      nextPageToken: nextPageToken(window, result.items.length, result.total),
      totalSize: result.total,
    };
  }

  /**
   * Artículo publicado por su identificador (FR-011). Registra la vista (D-06).
   *
   * @throws {DomainError} `invalid_argument` si el id no es un UUID, `not_found` si no
   *   hay artículo publicado con ese id.
   */
  public async getArticle(articleId: string): Promise<ArticleDetail> {
    // Se valida ANTES de consultar. Sin esto, un `article_id` con forma de texto libre
    // llegaría al SQL y PostgreSQL respondería `invalid input syntax for type uuid`,
    // que la capa de transporte traduciría a un 500 — un error del servidor por un
    // dato del cliente.
    if (!UUID.test(articleId)) {
      throw invalidArgument(`article_id no es un UUID: ${JSON.stringify(articleId)}`);
    }

    const article = await this.repository.findPublishedAndRecordView(articleId);
    if (article === null) {
      throw notFound(`no hay artículo publicado con id ${articleId}`);
    }
    return article;
  }

  /**
   * Fija la portada del artículo, o la quita con `imageId` vacío (flujo editorial).
   *
   * Es una ASIGNACIÓN COMPLETA y no un parcheo: cadena vacía significa «quitar la
   * portada», igual que en `UpsertQuiz` un cuestionario vacío reemplaza al anterior. La
   * alternativa —«vacío = no toques»— haría imposible quitar una portada, que es una
   * operación que existe (un artículo puede quedarse sin miniatura sin dejar de existir).
   *
   * Quién puede llamarlo NO se decide aquí: el rol (editor o coordinador editorial) lo
   * impone el Gateway antes de enrutar (FR-081), exactamente como en `UploadArticleImage`.
   * El servicio no conoce roles y por eso no recibe el actor.
   *
   * @throws {DomainError} `invalid_argument` si algún identificador no tiene su forma;
   *   `not_found` si el artículo no existe o la imagen no es de ese artículo.
   */
  public async setCover(articleId: string, imageId: string): Promise<void> {
    if (!UUID.test(articleId)) {
      throw invalidArgument(`article_id no es un UUID: ${JSON.stringify(articleId)}`);
    }

    // `''` es la única forma de decir «quitar». Un espacio en blanco no se recorta en
    // silencio: recortar convertiría «mándame otra cosa» en una operación con éxito.
    if (imageId === '') {
      const quitada = await this.repository.setCoverImage(articleId, null);
      this.requireCoverOutcome(quitada, articleId, '');
      return;
    }

    if (!SHA256.test(imageId)) {
      throw invalidArgument(
        `image_id no es un SHA-256 en hexadecimal: ${JSON.stringify(imageId)}`,
      );
    }

    const fijada = await this.repository.setCoverImage(articleId, imageId);
    this.requireCoverOutcome(fijada, articleId, imageId);
  }

  /**
   * Traduce el resultado del `storer` a un error de dominio, o no hace nada si fue bien.
   *
   * El mensaje de `missing_image` no distingue «no existe» de «es de otro artículo» a
   * propósito: es la misma situación desde el punto de vista de quien llama —esa imagen no
   * es de este artículo— y distinguirlas convertiría esta ruta en un oráculo de qué
   * contenidos hay subidos.
   */
  private requireCoverOutcome(
    outcome: CoverOutcome,
    articleId: string,
    imageId: string,
  ): void {
    if (outcome === 'missing_article') {
      throw notFound(`no existe el artículo ${articleId}`);
    }
    if (outcome === 'missing_image') {
      throw notFound(`la imagen ${imageId} no pertenece al artículo ${articleId}`);
    }
  }
}
