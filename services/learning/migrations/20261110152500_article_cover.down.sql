-- Revierte 20261110152500_article_cover.
--
-- La baja es total y sin residuos: la columna nace aquí y muere aquí, no hay dato anterior
-- que devolver a su sitio (ninguna fila tenía portada antes de esta migración). Se retiran
-- el índice, la clave ajena y el CHECK en ese orden —el índice primero porque depende de la
-- columna, y las restricciones antes del `DROP COLUMN` para que el error, si lo hubiera,
-- nombre la restricción y no la columna—.
BEGIN;

DROP INDEX IF EXISTS articles_cover_image_idx;

ALTER TABLE articles DROP CONSTRAINT IF EXISTS articles_cover_image_fk;
ALTER TABLE articles DROP CONSTRAINT IF EXISTS articles_cover_image_id_is_sha256;

ALTER TABLE articles DROP COLUMN IF EXISTS cover_image_id;

COMMIT;
