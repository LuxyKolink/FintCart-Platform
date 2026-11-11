-- Servicio de Aprendizaje — portada del artículo (`articles.cover_image_id`).
--
-- Qué resuelve: el catálogo quiere mostrar una miniatura por artículo y no había campo
-- donde nombrarla. Las imágenes ya existen (`article_images`, 20260902113000) y el borde
-- ya las sirve por `GET /media/images/{imageId}`; lo que faltaba era una referencia DESDE
-- el artículo. El cambio es ADITIVO: columna anulable, sin relleno y sin tocar ninguna
-- fila existente, así que un artículo anterior a esta migración queda, literalmente, como
-- «sin portada», que es el estado por defecto.
--
-- POR QUÉ EN `articles` Y NO EN `article_versions`: la portada identifica al ARTÍCULO en
-- una rejilla de miniaturas. Si viviera en la versión, publicar una revisión del cuerpo
-- dejaría el catálogo sin miniatura hasta que alguien volviera a elegirla, y la misma
-- imagen habría que reasignarla en cada versión. Las imágenes del CUERPO sí pertenecen a
-- la versión y por eso viven en los nodos `imagen` de `body_doc` (FR-067); la portada es
-- otra cosa: es la cara del artículo, no parte de su texto.
--
-- POR QUÉ `NULL` Y NO CADENA VACÍA: el contrato (proto3) no tiene nulos y expone el campo
-- como cadena vacía cuando no hay portada, pero en la base «no hay portada» y «hay una
-- portada que es la cadena vacía» no pueden ser lo mismo — la cadena vacía no es un
-- SHA-256, y un CHECK que la admitiera convertiría un dato inválido en un estado válido.
--
-- `ON DELETE SET NULL` Y NO `CASCADE`: borrar la imagen no debe borrar el artículo. La
-- portada es opcional por definición, así que perderla deja el artículo en un estado
-- legítimo —sin miniatura— y no en uno roto. Además, `CASCADE` aquí chocaría con la clave
-- inversa que ya existe (`article_images.article_id → articles.id ON DELETE CASCADE`):
-- sería un ciclo de borrado entre las dos tablas, y PostgreSQL no lo admite sin más
-- ceremonia. Con `SET NULL` el borrado de un artículo sigue funcionando igual que antes
-- (la cascada borra sus imágenes y la acción de esta FK no encuentra filas que actualizar
-- más allá de la que se está borrando), y el de una imagen suelta se limita a dejar al
-- artículo sin portada.

BEGIN;

ALTER TABLE articles ADD COLUMN cover_image_id TEXT;

-- El mismo CHECK que `article_images_id_is_sha256` (20260902113000): el identificador ES
-- el hash del contenido. La clave ajena sola aceptaría «cualquier cosa que exista en
-- `article_images`», que hoy es lo mismo y el día que alguien escriba por otro camino
-- dejaría de serlo. La restricción documenta la forma y ataja la escritura que la incumpla.
ALTER TABLE articles
    ADD CONSTRAINT articles_cover_image_id_is_sha256
    CHECK (cover_image_id IS NULL OR cover_image_id ~ '^[0-9a-f]{64}$');

-- La imagen tiene que existir. NO se comprueba aquí que pertenezca al artículo: eso es una
-- regla de la operación (`SetArticleCover`) y la impone el servicio con el artículo y la
-- imagen delante, donde puede responder «esa imagen no es de este artículo» en lugar de un
-- error de driver.
ALTER TABLE articles
    ADD CONSTRAINT articles_cover_image_fk
    FOREIGN KEY (cover_image_id) REFERENCES article_images (id) ON DELETE SET NULL;

-- Índice PARCIAL: `ON DELETE SET NULL` busca por esta columna cada vez que se borra una
-- imagen, y sin índice eso recorre `articles` entera. Es parcial porque la mayoría de las
-- filas no tendrán portada (`IS NULL`), que es justo lo que un índice parcial deja fuera; el
-- planificador puede usarlo en la búsqueda de la clave ajena porque la igualdad
-- `cover_image_id = $1` implica el predicado `IS NOT NULL`.
CREATE INDEX articles_cover_image_idx
    ON articles (cover_image_id)
    WHERE cover_image_id IS NOT NULL;

COMMIT;
