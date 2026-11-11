/**
 * Qué se puede saber de un archivo de imagen ANTES de subirlo (FR-064, T132).
 *
 * Vive en `shared/` porque hay DOS sitios que suben imágenes al mismo endpoint
 * (`POST /editorial/articles/{id}/images`): la barra del editor de cuerpo, al insertar una
 * figura, y el bloque de portada del artículo. Las dos rutas acaban en el mismo tope de
 * 2 MB y la misma lista de tipos del servidor, y duplicar la comprobación sería duplicar
 * también la forma de contarla: el día que el servidor admitiera otro formato, la copia que
 * se quedara atrás rechazaría en el navegador un archivo que el servidor acepta, sin ningún
 * error que lo explicara.
 *
 * No sustituye a la validación del servidor —que mira los BYTES, no lo que el cliente
 * declara—, sino que evita gastar una subida que va a ser rechazada.
 */

/** Los tipos que el servidor acepta (`ArticleImage.mime_type`). El `<input>` los declara en
 * `accept` para que el diálogo del sistema ofrezca solo estos. */
export const IMAGE_MIME_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;

/** Tope del servidor: 2 MB de BYTES reales, no de base64. */
export const IMAGE_MAX_BYTES = 2 * 1024 * 1024;

/**
 * El problema del archivo, o `null` si puede subirse.
 *
 * Devuelve el TEXTO y no un booleano a propósito: el aviso tiene que decir qué pasó —el tipo
 * que llegó, cuánto pesa—, y una comprobación que solo devuelve `false` obliga a cada
 * llamador a inventarse su propio mensaje.
 */
export function imageFileProblem(file: File): string | null {
  if (!(IMAGE_MIME_TYPES as readonly string[]).includes(file.type)) {
    return `El archivo es de tipo ${file.type === '' ? 'desconocido' : file.type}. Se admiten PNG, JPEG y WebP.`;
  }
  if (file.size > IMAGE_MAX_BYTES) {
    return `La imagen pesa ${(file.size / 1024 / 1024).toFixed(1)} MB y el máximo son 2 MB.`;
  }
  return null;
}
