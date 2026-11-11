/**
 * Prueba de CONTRATO gRPC de `LearningService` (T069).
 *
 * No comprueba el dominio —eso lo hace `repositories.spec.ts`— sino la FRONTERA: los
 * nombres de campo del `.proto`, los tipos con que salen y los códigos de estado de
 * cada fallo. Es lo único que detecta que un refactor cambió `attempt_no` por
 * `attemptNo` en la respuesta, o que una calificación salió como número JSON: dos
 * cosas que compilan, pasan las pruebas de dominio y rompen a todos los clientes.
 *
 * Corre a través del grafo completo —controlador → servicio → repositorio → SQL— con
 * `pg-mem` debajo. Un doble del servicio de aplicación haría que la prueba de contrato
 * verificara el doble.
 *
 * §Calidad: sin PostgreSQL ni servidor gRPC.
 */
import { status as GrpcStatus } from '@grpc/grpc-js';
import { RpcException } from '@nestjs/microservices';
import { Test } from '@nestjs/testing';
import { resolve } from 'node:path';

import type { Pool } from 'pg';

import { CONFIG, PG_POOL } from '../src/common/database.module';
import { LearningController } from '../src/grpc/learning.controller';
import { LearningModule } from '../src/grpc/learning.module';
import type { GradeResponse } from '../src/pb/fintcart/learning/v1/learning';

// Los `.proto` los carga el cliente gRPC del Simulador al construir el módulo (T151): la ruta se
// resuelve desde la raíz del servicio, que es donde el contenedor los copia (`PROTO_DIR`).
const SIMULADOR_PROTO_DIR = resolve(__dirname, '../contracts', 'proto');

import { IDS, newMemoryFixture } from './support/memdb';

const NOT_A_UUID = 'no-soy-un-uuid';
const MISSING_UUID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

/** Controlador cableado sobre una base en memoria. */
async function newController(): Promise<{ controller: LearningController; pool: Pool }> {
  const { pool } = newMemoryFixture();

  // Se sustituyen los DOS proveedores del módulo de base de datos. `PG_POOL` por la
  // base en memoria, y `CONFIG` porque Nest instancia los proveedores de los módulos
  // importados aunque nadie los pida: sin el reemplazo, `loadConfig()` correría y
  // fallaría por variables de entorno ausentes, con un error que no menciona la prueba.
  const moduleRef = await Test.createTestingModule({ imports: [LearningModule] })
    .overrideProvider(PG_POOL)
    .useValue(pool)
    .overrideProvider(CONFIG)
    .useValue({
      dbAddr: 'postgres://memoria',
      amqpAddr: 'amqp://memoria',
      grpcPort: '0',
      healthPort: 0,
      logLevel: 'silent',
      // La dirección y los `.proto` del Simulador son reales porque `SimulatorModule` construye
      // su cliente gRPC al arrancar el módulo, y ese cliente CARGA el `.proto` al construirse: un
      // `protoDir` vacío hacía fallar estas pruebas con «file at fintcart/simulator/v1/… not found».
      // El puerto es el del propio `ClientGrpc` y no una carpeta de pruebas, y el servicio no está
      // levantado: `PublishedCalculators` solo se consulta cuando el documento incrusta una
      // calculadora, y ningún caso de estas suites lo hace.
      simulatorSvcAddr: '127.0.0.1:1',
      protoDir: SIMULADOR_PROTO_DIR,
    })
    .compile();

  return { controller: moduleRef.get(LearningController), pool };
}

/** Extrae el código de estado de un `RpcException`. */
function codeOf(err: unknown): GrpcStatus | undefined {
  if (!(err instanceof RpcException)) {
    return undefined;
  }
  const error = err.getError();
  return typeof error === 'object' && error !== null && 'code' in error
    ? (error.code as GrpcStatus)
    : undefined;
}

/**
 * Comprueba que la llamada falla con el código de estado esperado.
 *
 * El `fail` explícito importa: sin él, una llamada que devuelve en lugar de fallar
 * pasaría la prueba en silencio, y el caso de error dejaría de estar cubierto sin que
 * nadie lo notara.
 */
async function expectRpcCode(call: Promise<unknown>, expected: GrpcStatus): Promise<void> {
  try {
    await call;
  } catch (err) {
    expect(codeOf(err)).toBe(expected);
    return;
  }
  throw new Error(`se esperaba un fallo con código ${expected} y la llamada resolvió`);
}

/**
 * Inicia una sesión de intento y califica con ella (US2): la calificación ya no
 * acepta respuestas fuera de una sesión emitida (FR-040). Como el cuestionario del
 * fixture tiene dos preguntas y `questions_to_serve` es 5, la sesión sirve las dos.
 */
async function grade(
  controller: LearningController,
  answers: Record<string, string>,
): Promise<GradeResponse> {
  const session = await controller.startQuizSession({ user_id: IDS.user, quiz_id: IDS.quiz });
  return controller.gradeAndStoreAttempt({
    user_id: IDS.user,
    quiz_id: IDS.quiz,
    session_id: session.session_id,
    answers,
    idempotency_key: '',
  });
}

// ── catálogo ───────────────────────────────────────────────────────────────

describe('LearningService.ListPublished', () => {
  it('responde con la forma del contrato', async () => {
    const { controller } = await newController();

    const response = await controller.listPublished({ category: '', category_id: '', page: undefined });

    expect(response.items[0]).toEqual({
      article_id: IDS.article,
      title: 'Ahorro para principiantes',
      category: 'ahorro',
      // FR-034: la referencia al catálogo, no solo el nombre visible.
      category_id: IDS.categoryAhorro,
      // El listado NO lleva cuerpo: devolverlo multiplicaría por cien el tamaño de una
      // página que solo muestra títulos.
      body: '',
      // Tampoco el documento de bloques (FR-063), por el mismo motivo.
      body_doc: '',
      current_version_no: 3,
      quiz_ids: [],
      // La PORTADA sí viaja en el listado: es lo que pinta la miniatura. Vacía en este
      // artículo, que no tiene —el estado por defecto—, y nunca ausente: proto3 no
      // distingue «campo ausente» de «cadena vacía».
      cover_image_id: '',
    });
  });

  it('`total_size` sale como string porque es un int64', async () => {
    const { controller } = await newController();

    const response = await controller.listPublished({ category: '', category_id: '', page: undefined });

    // Un `int64` por encima de 2^53 no cabe en un `number` de JavaScript. Que salga
    // como número aquí funcionaría con un catálogo pequeño y perdería el total exacto
    // justo cuando importa.
    expect(typeof response.page?.total_size).toBe('string');
    expect(response.page?.total_size).toBe('1');
  });

  it('la última página no devuelve token de continuación', async () => {
    const { controller } = await newController();

    const response = await controller.listPublished({ category: '', category_id: '', page: undefined });

    // La cadena vacía es la señal de fin. Devolver siempre un token obligaría al
    // cliente a pedir una página más para descubrir que ya no hay nada.
    expect(response.page?.next_page_token).toBe('');
  });

  it('un page_token corrupto es INVALID_ARGUMENT, no la primera página', async () => {
    const { controller } = await newController();

    // Caer al principio en silencio haría que un cliente con el cursor roto recorriera
    // la primera página para siempre creyendo que avanza.
    await expectRpcCode(
      controller.listPublished({ category: '', category_id: '', page: { page_size: 10, page_token: 'xxx' } }),
      GrpcStatus.INVALID_ARGUMENT,
    );
  });

  it('filtra por category_id (FR-034)', async () => {
    const { controller } = await newController();

    const ahorro = await controller.listPublished({ category_id: IDS.categoryAhorro, category: '', page: undefined });
    const credito = await controller.listPublished({ category_id: IDS.categoryCredito, category: '', page: undefined });

    expect(ahorro.items).toHaveLength(1);
    expect(ahorro.items[0]?.category_id).toBe(IDS.categoryAhorro);
    expect(credito.items).toHaveLength(0);
  });

  it('un category_id mal formado es INVALID_ARGUMENT', async () => {
    const { controller } = await newController();

    await expectRpcCode(
      controller.listPublished({ category_id: NOT_A_UUID, category: '', page: undefined }),
      GrpcStatus.INVALID_ARGUMENT,
    );
  });
});

describe('LearningService.GetArticle', () => {
  it('devuelve cuerpo y cuestionarios', async () => {
    const { controller } = await newController();

    const article = await controller.getArticle({ article_id: IDS.article });

    expect(article.body).toBe('Cuerpo publicado');
    expect(article.quiz_ids).toEqual([IDS.quiz]);
  });

  it('un artículo en borrador responde NOT_FOUND', async () => {
    const { controller } = await newController();

    // NOT_FOUND y no PERMISSION_DENIED: distinguirlos delataría la existencia de
    // borradores a quien solo prueba identificadores.
    await expectRpcCode(
      controller.getArticle({ article_id: IDS.draftArticle }),
      GrpcStatus.NOT_FOUND,
    );
  });

  it('un id mal formado es INVALID_ARGUMENT y no un error interno', async () => {
    const { controller } = await newController();

    // Sin la validación previa, PostgreSQL respondería `invalid input syntax for type
    // uuid` y saldría como INTERNAL: un error del servidor por un dato del cliente.
    await expectRpcCode(
      controller.getArticle({ article_id: NOT_A_UUID }),
      GrpcStatus.INVALID_ARGUMENT,
    );
  });
});

// ── cuestionario ───────────────────────────────────────────────────────────

describe('LearningService.GetQuiz', () => {
  it('las opciones llevan clave y texto', async () => {
    const { controller } = await newController();

    const quiz = await controller.getQuiz({ quiz_id: IDS.quiz });

    // Sin la clave, `GradeRequest.answers` —que mapea `question_id -> option_key`— no
    // se podría construir: el cuestionario sería incontestable.
    expect(quiz.questions[0]?.options).toEqual([
      { key: 'a', text: 'Un ahorro para imprevistos' },
      { key: 'b', text: 'Una inversión de riesgo' },
    ]);
  });

  it('la respuesta correcta NO cruza la frontera', async () => {
    const { controller } = await newController();

    const quiz = await controller.getQuiz({ quiz_id: IDS.quiz });

    // Se comprueba sobre el JSON serializado: un campo añadido por descuido aparecería
    // aquí aunque el tipo del contrato no lo declare.
    //
    // Solo se busca `correct`, no el valor `"a"`: las CLAVES de las opciones sí tienen
    // que salir —son lo que el cliente devuelve en `answers`—, así que la letra correcta
    // aparece necesariamente entre ellas. Lo que no puede aparecer es CUÁL es.
    expect(JSON.stringify(quiz)).not.toContain('correct');
  });

  it('umbral y pesos salen como string decimal canónica', async () => {
    const { controller } = await newController();

    const quiz = await controller.getQuiz({ quiz_id: IDS.quiz });

    // Principio VIII: nunca un número JSON para un valor con escala.
    expect(quiz.pass_threshold).toBe('70');
    expect(typeof quiz.questions[1]?.weight).toBe('string');
    expect(quiz.questions[1]?.weight).toBe('3');
  });

  it('un cuestionario inexistente responde NOT_FOUND', async () => {
    const { controller } = await newController();

    await expectRpcCode(controller.getQuiz({ quiz_id: MISSING_UUID }), GrpcStatus.NOT_FOUND);
  });
});

// ── calificación ───────────────────────────────────────────────────────────

describe('LearningService.GradeAndStoreAttempt', () => {
  it('la calificación es ponderada y sale como string decimal', async () => {
    const { controller } = await newController();

    // Pesos 1 y 3: acertar solo la segunda son 3 de 4, exactamente 75,00. Con un
    // promedio simple saldría 50 — la diferencia es lo que distingue una ponderación
    // real de una que se perdió en un refactor.
    const response = await grade(controller, { [IDS.questionB]: 'b' });

    expect(response.score).toBe('75');
    expect(typeof response.score).toBe('string');
    expect(response.attempt_no).toBe(1);
    expect(response.passed).toBe(true);
  });

  it('una pregunta sin responder cuenta como incorrecta', async () => {
    const { controller } = await newController();

    const response = await grade(controller, { [IDS.questionA]: 'a' });

    // Excluir del denominador las preguntas en blanco convertiría dejarlas sin
    // responder en una estrategia: quien contestara solo la que sabe sacaría un 100.
    expect(response.score).toBe('25');
    expect(response.passed).toBe(false);
  });

  it('el intento se persiste aunque no apruebe', async () => {
    const { controller, pool } = await newController();

    await grade(controller, {});

    // FR-016: se guarda TODO intento. Filtrar los reprobados dejaría un historial que
    // no permite ver la propia progresión, que es para lo que existe.
    const stored = await pool.query('SELECT 1 FROM quiz_attempts WHERE user_id = $1', [IDS.user]);
    expect(stored.rowCount).toBe(1);
  });

  it('responder una pregunta no servida es FAILED_PRECONDITION (FR-040)', async () => {
    const { controller } = await newController();

    // Ignorarla en silencio produciría una nota que el usuario no entiende y que nadie
    // puede explicar después.
    await expectRpcCode(
      grade(controller, { [MISSING_UUID]: 'a' }),
      GrpcStatus.FAILED_PRECONDITION,
    );
  });
});

describe('LearningService.ListAttempts', () => {
  it('devuelve el historial completo, del más reciente al más antiguo', async () => {
    const { controller } = await newController();
    const rounds: Record<string, string>[] = [
      {},
      { [IDS.questionB]: 'b' },
      { [IDS.questionA]: 'a' },
    ];
    for (const answers of rounds) {
      await grade(controller, answers);
    }

    const response = await controller.listAttempts({
      user_id: IDS.user,
      quiz_id: IDS.quiz,
      page: undefined,
    });

    expect(response.items.map((a) => a.attempt_no)).toEqual([3, 2, 1]);
    expect(response.items.map((a) => a.score)).toEqual(['25', '75', '0']);
    expect(response.page?.total_size).toBe('3');
  });

  it('`created_at` sale en RFC-3339 UTC', async () => {
    const { controller } = await newController();
    await grade(controller, {});

    const response = await controller.listAttempts({
      user_id: IDS.user,
      quiz_id: IDS.quiz,
      page: undefined,
    });

    // El contrato lo declara como RFC-3339 UTC. Una marca con desplazamiento local
    // haría que Auditoría y el frontend interpretaran la misma hora de forma distinta.
    expect(response.items[0]?.created_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/);
  });

  it('el token de la página siguiente apunta al desplazamiento consumido', async () => {
    const { controller } = await newController();
    for (let i = 0; i < 3; i += 1) {
      await grade(controller, {});
    }

    const first = await controller.listAttempts({
      user_id: IDS.user,
      quiz_id: IDS.quiz,
      page: { page_size: 2, page_token: '' },
    });

    expect(first.items).toHaveLength(2);
    expect(first.page?.next_page_token).toBe('2');
  });

  // `quiz_id` vacío lista TODOS los cuestionarios del usuario. Es lo que usa
  // `UsersService.GetActivityReport` (plan.md N-02) y `GET /me/data` del Gateway
  // (FR-029) para contar/leer sin conocer cada `quiz_id` de antemano.
  it('quiz_id vacío lista los intentos de todos los cuestionarios', async () => {
    const { controller } = await newController();
    await grade(controller, {});

    const response = await controller.listAttempts({
      user_id: IDS.user,
      quiz_id: '',
      page: undefined,
    });

    expect(response.items).toHaveLength(1);
    expect(response.page?.total_size).toBe('1');
  });
});

// ── FR-030: paso de anonimización de Aprendizaje ────────────────────────────

describe('LearningService.AnonymizeAttempts', () => {
  it('acepta un user_id válido y no borra el historial', async () => {
    const { controller } = await newController();
    await grade(controller, {});

    await expect(controller.anonymizeAttempts({ user_id: IDS.user })).resolves.toEqual({
      success: true,
      code: '',
      message: '',
    });

    // No-op deliberado (ver `GradingService.anonymizeAttempts`): el historial
    // sigue intacto, porque `quiz_attempts` no tiene PII que disociar.
    const response = await controller.listAttempts({
      user_id: IDS.user,
      quiz_id: IDS.quiz,
      page: undefined,
    });
    expect(response.items).toHaveLength(1);
  });

  it('rechaza un user_id que no es UUID', async () => {
    const { controller } = await newController();
    await expectRpcCode(
      controller.anonymizeAttempts({ user_id: NOT_A_UUID }),
      GrpcStatus.INVALID_ARGUMENT,
    );
  });
});

// ── portada ────────────────────────────────────────────────────────────────

/**
 * `SetArticleCover`: la portada del catálogo.
 *
 * Se prueba en la FRONTERA —códigos de estado y campo del mensaje— porque es donde un
 * cambio de contrato rompe a los clientes sin que el dominio se entere. La regla de
 * pertenencia se comprueba aquí de punta a punta: el caso que importa es una imagen que
 * EXISTE y es de otro artículo, porque es el único que una clave ajena no atajaría.
 */
describe('LearningService.SetArticleCover', () => {
  /** Una imagen del artículo indicado, con el hash pedido. */
  async function sembrarImagen(pool: Pool, articleId: string, imageId: string): Promise<void> {
    await pool.query(
      `INSERT INTO article_images (id, article_id, mime_type, byte_size, width, height, bytes, uploaded_by)
       VALUES ($1, $2, 'image/png', 1, 1, 1, $3, $4)`,
      [imageId, articleId, Buffer.from([0x00]), IDS.editor],
    );
  }

  const PORTADA = 'c0ffee'.repeat(10) + 'abcd';
  const AJENA = 'deadbeef'.repeat(8);

  it('fija la portada y el detalle la devuelve', async () => {
    const { controller, pool } = await newController();
    await sembrarImagen(pool, IDS.article, PORTADA);

    const resultado = await controller.setArticleCover({
      article_id: IDS.article,
      image_id: PORTADA,
    });

    expect(resultado.success).toBe(true);
    // El campo del contrato, en la lectura pública: es lo que pinta la miniatura.
    expect((await controller.getArticle({ article_id: IDS.article })).cover_image_id).toBe(
      PORTADA,
    );
  });

  it('`image_id` vacío quita la portada', async () => {
    const { controller, pool } = await newController();
    await sembrarImagen(pool, IDS.article, PORTADA);
    await controller.setArticleCover({ article_id: IDS.article, image_id: PORTADA });

    await controller.setArticleCover({ article_id: IDS.article, image_id: '' });

    expect((await controller.getArticle({ article_id: IDS.article })).cover_image_id).toBe('');
  });

  it('una imagen de otro artículo es NOT_FOUND', async () => {
    const { controller, pool } = await newController();
    await sembrarImagen(pool, IDS.draftArticle, AJENA);

    await expectRpcCode(
      controller.setArticleCover({ article_id: IDS.article, image_id: AJENA }),
      GrpcStatus.NOT_FOUND,
    );
  });

  it('un identificador mal formado es INVALID_ARGUMENT', async () => {
    const { controller } = await newController();

    await expectRpcCode(
      controller.setArticleCover({ article_id: NOT_A_UUID, image_id: PORTADA }),
      GrpcStatus.INVALID_ARGUMENT,
    );
    await expectRpcCode(
      controller.setArticleCover({ article_id: IDS.article, image_id: 'no-es-un-hash' }),
      GrpcStatus.INVALID_ARGUMENT,
    );
  });

  it('un artículo inexistente es NOT_FOUND, no un error de driver', async () => {
    const { controller, pool } = await newController();
    await sembrarImagen(pool, IDS.article, PORTADA);

    await expectRpcCode(
      controller.setArticleCover({ article_id: MISSING_UUID, image_id: PORTADA }),
      GrpcStatus.NOT_FOUND,
    );
  });
});

// ── portada en las respuestas de VERSIÓN ───────────────────────────────────

/**
 * La portada del artículo viaja también en las respuestas de versión.
 *
 * `Article` es la proyección PUBLICADA y solo se sirve cuando el artículo lo está; el
 * editor, en cambio, trabaja con `CreateDraft`/`UpdateDraft`/`ListVersions`. Si la portada
 * no viajara aquí, reabrir un borrador con portada dejaría el bloque de portada vacío y el
 * editor leería un dato falso sobre su propio artículo.
 *
 * Se comprueba en la FRONTERA (el nombre del campo en el mensaje) y con el grafo completo
 * debajo, así que también cubre el `JOIN` del repositorio: si la consulta dejara de traer
 * la portada, el campo saldría vacío y esta prueba fallaría.
 */
describe('LearningService: la portada en las respuestas de versión', () => {
  const PORTADA = 'ab'.repeat(32);

  /** Controlador con una imagen del borrador y esa imagen fijada como portada. */
  async function conPortadaEnElBorrador(): Promise<{
    controller: LearningController;
    pool: Pool;
  }> {
    const { controller, pool } = await newController();
    await pool.query(
      `INSERT INTO article_images (id, article_id, mime_type, byte_size, width, height, bytes, uploaded_by)
       VALUES ($1, $2, 'image/png', 1, 1, 1, $3, $4)`,
      [PORTADA, IDS.draftArticle, Buffer.from([0x00]), IDS.editor],
    );
    await controller.setArticleCover({ article_id: IDS.draftArticle, image_id: PORTADA });
    return { controller, pool };
  }

  it('`UpdateDraft` la devuelve: es la respuesta con la que se reabre el borrador', async () => {
    const { controller } = await conPortadaEnElBorrador();

    const version = await controller.updateDraft({
      version_id: IDS.draftVersion,
      editor_id: IDS.editor,
      body: 'Cuerpo editado',
      body_doc: '',
    });

    expect(version.cover_image_id).toBe(PORTADA);
  });

  it('`CreateDraft` de una versión nueva de un artículo con portada la conserva', async () => {
    const { controller } = await conPortadaEnElBorrador();

    const version = await controller.createDraft({
      title: '',
      category: '',
      body: 'Segunda versión',
      body_doc: '',
      editor_id: IDS.editor,
      article_id: IDS.draftArticle,
      category_id: '',
    });

    // Publicar una revisión del cuerpo no toca la portada: es un atributo del ARTÍCULO.
    expect(version.cover_image_id).toBe(PORTADA);
    expect(version.version_no).toBe(2);
  });

  it('`ListVersions` la lleva en cada fila, con UNA consulta para toda la página', async () => {
    const { controller, pool } = await conPortadaEnElBorrador();

    // Se cuenta lo que cuesta la respuesta: si la portada se resolviera con un viaje por
    // versión, el coste crecería con el tamaño de la página. Con el JOIN es constante: la
    // página y su total, dos consultas.
    const espia = jest.spyOn(pool, 'query');
    const pagina = await controller.listVersions({
      article_id: IDS.draftArticle,
      state: '',
      editor_id: '',
      page: undefined,
    });
    const consultas = espia.mock.calls.length;
    espia.mockRestore();

    expect(pagina.items.length).toBeGreaterThan(0);
    for (const version of pagina.items) {
      expect(version.cover_image_id).toBe(PORTADA);
    }
    expect(consultas).toBe(2);
  });

  it('sin portada, los tres caminos devuelven cadena VACÍA, no la omiten', async () => {
    // El borrador del fixture no tiene portada: es el estado por defecto. proto3 no
    // distingue «campo ausente» de «cadena vacía», así que lo que se comprueba es que el
    // campo llega, y llega vacío, en vez de llegarse a inventar un valor.
    const { controller } = await newController();

    const editada = await controller.updateDraft({
      version_id: IDS.draftVersion,
      editor_id: IDS.editor,
      body: 'Cuerpo editado',
      body_doc: '',
    });
    expect(editada.cover_image_id).toBe('');

    const creada = await controller.createDraft({
      title: '',
      category: '',
      body: 'Segunda versión',
      body_doc: '',
      editor_id: IDS.editor,
      article_id: IDS.draftArticle,
      category_id: '',
    });
    expect(creada.cover_image_id).toBe('');

    const pagina = await controller.listVersions({
      article_id: IDS.draftArticle,
      state: '',
      editor_id: '',
      page: undefined,
    });
    for (const version of pagina.items) {
      expect(version.cover_image_id).toBe('');
    }
  });
});
