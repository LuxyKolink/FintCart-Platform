import { HttpClient, HttpErrorResponse, HttpParams } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable, catchError, of, throwError } from 'rxjs';

import { environment } from '../../../environments/environment';
import {
  ArticleImage,
  ArticleVersion,
  CreateDraftRequest,
  EditorialQuiz,
  ListVersionsFilter,
  OpAck,
  Page,
  Quiz,
  UpdateDraftRequest,
  UpsertQuizRequest,
} from './editorial.types';

export type EditorialErrorKind = 'offline' | 'forbidden' | 'invalid' | 'server';

/**
 * Error clasificado de una llamada editorial (US4, T167–T169). Mismo mecanismo que
 * `ProfileError`/`SimulationError`: el llamador decide el mensaje según `kind`, y el
 * formulario NUNCA se limpia ante un error.
 *
 * `forbidden` es propio de este servicio y no de los otros dos: es el desenlace de que
 * un editor intente aprobar/publicar su propio artículo (FR-008) — un caso que merece
 * un mensaje distinto de «revisa los datos», porque el dato no es el problema.
 */
export class EditorialError extends Error {
  public readonly kind: EditorialErrorKind;

  public constructor(kind: EditorialErrorKind, message: string) {
    super(message);
    this.name = 'EditorialError';
    this.kind = kind;
  }
}

@Injectable({ providedIn: 'root' })
export class EditorialApiService {
  private readonly http = inject(HttpClient);

  public createArticle(body: CreateDraftRequest): Observable<ArticleVersion> {
    return this.request(this.http.post<ArticleVersion>(`${environment.apiBaseUrl}/editorial/articles`, body));
  }

  public createVersion(articleId: string, body: UpdateDraftRequest): Observable<ArticleVersion> {
    return this.request(
      this.http.post<ArticleVersion>(`${environment.apiBaseUrl}/editorial/articles/${articleId}/versions`, body),
    );
  }

  public updateDraft(versionId: string, body: UpdateDraftRequest): Observable<ArticleVersion> {
    return this.request(
      this.http.patch<ArticleVersion>(`${environment.apiBaseUrl}/editorial/versions/${versionId}`, body),
    );
  }

  public submitForReview(versionId: string): Observable<OpAck> {
    return this.request(
      this.http.post<OpAck>(`${environment.apiBaseUrl}/editorial/versions/${versionId}/submit`, {}),
    );
  }

  public approveAndPublish(versionId: string): Observable<OpAck> {
    return this.request(
      this.http.post<OpAck>(`${environment.apiBaseUrl}/editorial/versions/${versionId}/publish`, {}),
    );
  }

  public archive(versionId: string): Observable<OpAck> {
    return this.request(
      this.http.post<OpAck>(`${environment.apiBaseUrl}/editorial/versions/${versionId}/archive`, {}),
    );
  }

  public listVersions(filter: ListVersionsFilter): Observable<Page<ArticleVersion>> {
    let params = new HttpParams();
    if (filter.article_id) {
      params = params.set('article_id', filter.article_id);
    }
    if (filter.state) {
      params = params.set('state', filter.state);
    }
    if (filter.editor_id) {
      params = params.set('editor_id', filter.editor_id);
    }
    if (filter.page_token) {
      params = params.set('page_token', filter.page_token);
    }
    return this.request(this.http.get<Page<ArticleVersion>>(`${environment.apiBaseUrl}/editorial/versions`, { params }));
  }

  /**
   * Sube la imagen del cuerpo de un artículo (T132, T129).
   *
   * Va en `multipart/form-data` y no en JSON con la imagen en base64: base64 infla un 33 %
   * lo que se envía, y el tope de 2 MB del servidor se aplica a los BYTES REALES —una
   * imagen de 1,6 MB ocupa 2,1 MB en base64 y se rechazaría por un límite que el archivo
   * original no alcanzaba—. El navegador se encarga de poner la frontera del formulario y
   * de leer el archivo del disco; aquí no se toca su contenido.
   */
  public uploadImage(articleId: string, archivo: File): Observable<ArticleImage> {
    const datos = new FormData();
    datos.append('file', archivo, archivo.name);
    return this.request(
      this.http.post<ArticleImage>(`${environment.apiBaseUrl}/editorial/articles/${articleId}/images`, datos),
    );
  }

  /**
   * Fija —o quita— la portada del artículo (FR-067, `PUT /editorial/articles/{id}/cover`).
   *
   * Es una ASIGNACIÓN COMPLETA y no un parcheo: el cuerpo dice cuál es la portada, y una
   * cadena vacía la quita. Por eso el método no tiene un `removeCover` aparte —serían dos
   * nombres para el mismo `PUT`— y se llama con `''` para dejarla en blanco.
   *
   * La imagen tiene que ser del artículo; el borde no lo comprueba (lo sabe el dominio), así
   * que un id de otra imagen de otro artículo vuelve como error de validación.
   */
  public setCover(articleId: string, imageId: string): Observable<OpAck> {
    return this.request(
      this.http.put<OpAck>(`${environment.apiBaseUrl}/editorial/articles/${articleId}/cover`, {
        image_id: imageId,
      }),
    );
  }

  /**
   * El cuestionario que ya tiene un artículo, para EDITARLO (FR-009).
   *
   * `null` en vez de un error cuando el artículo todavía no tiene cuestionario: el 404 es
   * aquí una respuesta normal —la pantalla abre el formulario vacío—, no un fallo que el
   * autor deba leer. Cualquier otro error sí se propaga: confundir «no hay» con «no se
   * pudo leer» haría que un guardado posterior creyera que el cuestionario no existe.
   */
  public getArticleQuiz(articleId: string): Observable<EditorialQuiz | null> {
    return this.http
      .get<EditorialQuiz>(`${environment.apiBaseUrl}/editorial/articles/${articleId}/quiz`)
      .pipe(
        catchError((err: unknown) => {
          if (err instanceof HttpErrorResponse && err.status === 404) {
            return of(null);
          }
          return throwError(() => this.classify(err));
        }),
      );
  }

  public createQuiz(body: UpsertQuizRequest): Observable<Quiz> {
    return this.request(
      this.http.post<Quiz>(`${environment.apiBaseUrl}/editorial/quizzes`, body).pipe(
        // 409 aquí tiene un solo significado: el artículo YA tiene cuestionario (lo impone
        // el índice único). El mensaje genérico de los 4xx —«revisa los datos»— mandaría al
        // autor a mirar un formulario que está bien; lo que falta es recargar para editar
        // el cuestionario que ya existe.
        catchError((err: unknown) => {
          if (err instanceof HttpErrorResponse && err.status === 409) {
            return throwError(
              () =>
                new EditorialError(
                  'invalid',
                  'Este artículo ya tiene un cuestionario guardado: recarga la página para editarlo.',
                ),
            );
          }
          return throwError(() => err);
        }),
      ),
    );
  }

  public updateQuiz(quizId: string, body: UpsertQuizRequest): Observable<Quiz> {
    return this.request(this.http.put<Quiz>(`${environment.apiBaseUrl}/editorial/quizzes/${quizId}`, body));
  }

  private request<T>(source: Observable<T>): Observable<T> {
    return source.pipe(catchError((err: unknown) => throwError(() => this.classify(err))));
  }

  private classify(err: unknown): EditorialError {
    if (err instanceof HttpErrorResponse) {
      if (err.status === 0) {
        return new EditorialError(
          'offline',
          'Parece que perdiste la conexión. Tus datos siguen aquí — intenta de nuevo.',
        );
      }
      if (err.status === 403) {
        return new EditorialError(
          'forbidden',
          'Un coordinador editorial no puede aprobar ni publicar su propio artículo.',
        );
      }
      if (err.status >= 400 && err.status < 500) {
        return new EditorialError('invalid', 'Revisa los datos ingresados e intenta de nuevo.');
      }
    }
    return new EditorialError('server', 'No pudimos completar la operación. Intenta de nuevo.');
  }
}
