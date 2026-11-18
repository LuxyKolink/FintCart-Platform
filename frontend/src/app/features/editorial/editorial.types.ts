/** DTOs del flujo editorial — espejo de `services/api-gateway/internal/handler/types.go`. */
import { Page } from '../simulators/simulators.types';

export type { Page };

/** `borrador | en_revision | publicado | archivado` (FR-008). */
export type VersionState = 'borrador' | 'en_revision' | 'publicado' | 'archivado';

export interface ArticleVersion {
  version_id: string;
  article_id: string;
  version_no: number;
  state: VersionState;
  created_by: string;
  approved_by?: string;
  created_at: string;
  published_at?: string;
  /** Texto plano de la versión; el lector lo usa solo si no hay documento. */
  body?: string;
  /** Documento de bloques de la versión (FR-063): objeto, o una cadena con el JSON. */
  body_doc?: unknown;
  /**
   * Portada del artículo (SHA-256 de la imagen), si la respuesta del detalle la trae.
   *
   * Va en el ARTÍCULO y no en la versión —publicar una revisión no debe dejar la miniatura
   * en blanco—, así que puede faltar: `undefined` y `''` significan lo mismo, «sin portada».
   */
  cover_image_id?: string;
}

export interface CreateDraftRequest {
  title: string;
  /** Referencia al catálogo (FR-034) — se escoge del desplegable, no a mano. */
  category_id: string;
  /** Cuerpo en TEXTO PLANO. Heredado de 001 y usado solo cuando no hay documento. */
  body?: string;
  /**
   * Documento de bloques (FR-063). Es lo que manda el editor, y **manda sobre `body`**:
   * Aprendizaje deriva de él el texto, porque el texto no puede representar encabezados,
   * listas ni imágenes y por tanto no puede ser la fuente de verdad.
   */
  body_doc?: unknown;
}

export interface UpdateDraftRequest {
  /** Texto plano, solo para el camino heredado (sin documento). */
  body?: string;
  /** Documento de bloques de la versión (FR-063, T131). */
  body_doc?: unknown;
}

/**
 * Una imagen ya guardada (T129). El `image_id` es el SHA-256 de su contenido: dos subidas
 * del mismo archivo dan el mismo identificador, y por eso la URL es inmutable.
 */
export interface ArticleImage {
  image_id: string;
  article_id: string;
  mime_type: string;
  byte_size: number;
  width: number;
  height: number;
}

export interface QuestionInput {
  prompt: string;
  options: Record<string, string>;
  correct_key: string;
  /** Decimal canónico — usar `shared/decimal-str.ts` para validarlo. */
  weight: string;
}

export interface UpsertQuizRequest {
  article_id?: string;
  title: string;
  /** Decimal canónico. */
  pass_threshold: string;
  /**
   * Cuántas preguntas sortea cada intento (FR-037). El Gateway lo omite del JSON si va
   * a 0 y lo resuelve a 5, así que desde aquí SIEMPRE debe viajar un entero > 0.
   */
  questions_to_serve: number;
  questions: QuestionInput[];
}

export interface Option {
  key: string;
  text: string;
}

export interface Question {
  question_id: string;
  prompt: string;
  options: Option[];
  weight: string;
}

/**
 * Pregunta tal como la devuelve la lectura EDITORIAL: con su respuesta correcta.
 *
 * No lleva `question_id` a propósito, igual que el contrato: el editor reemplaza el
 * cuestionario completo, así que la identidad de cada pregunta no le sirve para nada.
 */
export interface EditorialQuestion {
  prompt: string;
  options: Option[];
  /** Clave de la opción correcta dentro de `options` («a», «b», …). */
  correct_key: string;
  weight: string;
}

/**
 * Cuestionario para EDITARLO (FR-009): lo que abre la pantalla al reabrir un borrador.
 *
 * Es un tipo aparte de `Quiz` porque lleva `correct_key`: el cuestionario que se sirve a
 * quien responde nunca puede contenerlo, y tipos distintos hacen imposible confundirlos.
 */
export interface EditorialQuiz {
  quiz_id: string;
  article_id: string;
  title: string;
  pass_threshold: string;
  questions_to_serve: number;
  questions: EditorialQuestion[];
}

export interface Quiz {
  quiz_id: string;
  article_id: string;
  title: string;
  pass_threshold: string;
  /** Preguntas sorteadas por intento (FR-037) — se precarga al reabrir el cuestionario. */
  questions_to_serve: number;
  questions: Question[];
}

export interface OpAck {
  success: boolean;
  code?: string;
  message?: string;
}

export interface ListVersionsFilter {
  article_id?: string;
  state?: VersionState | '';
  editor_id?: string;
  page_token?: string;
}
