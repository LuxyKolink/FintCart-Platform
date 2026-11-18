-- Un artículo tiene UN cuestionario (FR-009, FR-011).
--
-- `quizzes_article_idx` era un índice simple, así que nada impedía que un artículo
-- acumulara cuestionarios. Y eso es lo que pasaba: el editor reabría un borrador, la
-- pantalla del cuestionario arrancaba vacía —porque ningún RPC devolvía el cuestionario
-- de un artículo— y el siguiente guardado creaba uno NUEVO en vez de corregir el que ya
-- estaba. El artículo quedaba con dos puertas a la misma evaluación, con las soluciones
-- repartidas entre ambas y sin que ninguna pantalla dijera cuál era la buena.
--
-- Este índice cierra la puerta por el lado de la base: un segundo `INSERT` con el mismo
-- `article_id` ahora falla, y Aprendizaje lo traduce a `already_exists` en vez de
-- fabricar un duplicado. El lado de la lectura —poder REABRIR el cuestionario— lo
-- resuelve `GetEditorialQuiz`, porque un índice único sin lectura solo convierte el
-- duplicado silencioso en un error igual de incomprensible.
--
-- Limpieza previa. Los duplicados que ya existan se resuelven en tres casos, y no son
-- equivalentes:
--
--   * UNO con rastro (intentos o sesiones) y el resto sin él: se borran los que no tienen
--     rastro. Nadie respondió nunca esos cuestionarios, así que no hay historial que
--     perder, y el que se conserva es el único que alguien pudo ver.
--   * NINGUNO con rastro: se conserva el MÁS ANTIGUO. No hay `updated_at`, así que no se
--     puede saber cuál se editó después; el primero es al menos el que existe desde el
--     principio y el que pudo llegar a publicarse.
--   * DOS O MÁS con rastro: la migración FALLA y nombra el artículo. Fusionar el historial
--     de dos cuestionarios distintos es una decisión con dueño —¿se suman los intentos?,
--     ¿cuál es el `attempt_no` siguiente?— y una migración que la adivine escribiría datos
--     falsos sobre lo que hizo un alumno. Se resuelve a mano una vez, y entonces pasa.
DO $$
DECLARE
  dup       record;
  kept      uuid;
  kept_uses bigint;
  with_uses bigint;
  removed   integer;
BEGIN
  FOR dup IN
    SELECT article_id FROM quizzes GROUP BY article_id HAVING count(*) > 1
  LOOP
    SELECT count(*) INTO with_uses
      FROM quizzes q
     WHERE q.article_id = dup.article_id
       AND (EXISTS (SELECT 1 FROM quiz_attempts a WHERE a.quiz_id = q.id)
         OR EXISTS (SELECT 1 FROM quiz_sessions s WHERE s.quiz_id = q.id));

    IF with_uses > 1 THEN
      RAISE EXCEPTION
        'el artículo % tiene % cuestionarios con historial; esta migración no fusiona historial de alumnos: resuélvelo a mano y vuelve a aplicarla',
        dup.article_id, with_uses;
    END IF;

    SELECT q.id,
           (SELECT count(*) FROM quiz_attempts a WHERE a.quiz_id = q.id)
         + (SELECT count(*) FROM quiz_sessions s WHERE s.quiz_id = q.id)
      INTO kept, kept_uses
      FROM quizzes q
     WHERE q.article_id = dup.article_id
     ORDER BY 2 DESC, q.created_at ASC, q.id ASC
     LIMIT 1;

    DELETE FROM quizzes WHERE article_id = dup.article_id AND id <> kept;
    GET DIAGNOSTICS removed = ROW_COUNT;
    RAISE NOTICE 'artículo %: conservado el cuestionario % (% usos), borrados % duplicados', dup.article_id, kept, kept_uses, removed;
  END LOOP;
END
$$;

-- El índice único SUSTITUYE al simple, no se suma a él: un índice sobre `article_id`
-- sirve igual las consultas por artículo (`WHERE article_id = $1`), así que mantener los
-- dos solo pagaría dos escrituras por cada alta para nada.
DROP INDEX IF EXISTS quizzes_article_idx;
CREATE UNIQUE INDEX quizzes_article_uniq ON quizzes (article_id);
