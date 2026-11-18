-- Revertir deja de exigir un cuestionario por artículo y devuelve el índice simple.
--
-- Los cuestionarios que la migración de ida borró NO vuelven: eran duplicados sin
-- historial, y resucitarlos con su contenido sería inventarlo. Bajar esta migración es
-- volver al esquema anterior, no al estado anterior de los datos.
DROP INDEX IF EXISTS quizzes_article_uniq;
CREATE INDEX quizzes_article_idx ON quizzes (article_id);
