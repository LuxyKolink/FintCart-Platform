/**
 * Prueba de CONTRATO gRPC de `LearningService.GetEditorialQuiz` (FR-009, T167).
 *
 * Existe por la razón de la que nace el RPC: al reabrir un borrador el editor no tenía
 * cómo LEER el cuestionario que ya estaba guardado, así que el formulario arrancaba
 * vacío y volver a guardar creaba un SEGUNDO cuestionario para el mismo artículo. El
 * índice único `quizzes (article_id)` —migración `20261117180000`— convierte ese
 * segundo guardado en un conflicto; sin lectura previa, el conflicto sería opaco.
 *
 * Se comprueba la FRONTERA, igual que `learning.contract.spec.ts`: que la respuesta
 * lleva `correct_key` pregunta a pregunta, que el cuestionario se busca por ARTÍCULO
 * (el editor no conoce el `quiz_id`) y que los fallos llegan con el código gRPC
 * correcto. Y, en el otro sentido, que `GetQuiz` —la lectura del estudiante— sigue
 * SIN llevar la clave correcta: por eso son dos mensajes distintos y no un campo más.
 */
import { status as GrpcStatus } from '@grpc/grpc-js';
import { RpcException } from '@nestjs/microservices';
import { Test } from '@nestjs/testing';
import { resolve } from 'node:path';

import type { Pool } from 'pg';

import { CONFIG, PG_POOL } from '../../src/common/database.module';
import { hasCode } from '../../src/common/errors';
import { LearningController } from '../../src/grpc/learning.controller';
import { LearningModule } from '../../src/grpc/learning.module';
import { QuizzesRepository } from '../../src/quizzes/quizzes.repository';

// Los `.proto` los carga el cliente gRPC del Simulador al construir el módulo (T151): la ruta se
// resuelve desde la raíz del servicio, que es donde el contenedor los copia (`PROTO_DIR`).
const SIMULADOR_PROTO_DIR = resolve(__dirname, '../../contracts', 'proto');

import { IDS, newMemoryFixture } from '../support/memdb';

const NOT_A_UUID = 'no-soy-un-uuid';

/** Controlador cableado sobre una base en memoria. */
async function newController(): Promise<{ controller: LearningController; pool: Pool }> {
  const { pool } = newMemoryFixture();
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
      // Dirección y `.proto` reales: `SimulatorModule` construye su cliente al arrancar y lo
      // carga del disco. El puerto no está escuchando, y ninguna de estas pruebas publica
      // un documento con calculadora incrustada.
      simulatorSvcAddr: '127.0.0.1:1',
      protoDir: SIMULADOR_PROTO_DIR,
    })
    .compile();
  return { controller: moduleRef.get(LearningController), pool };
}

function codeOf(err: unknown): GrpcStatus | undefined {
  if (!(err instanceof RpcException)) {
    return undefined;
  }
  const error = err.getError();
  return typeof error === 'object' && error !== null && 'code' in error
    ? (error.code as GrpcStatus)
    : undefined;
}

async function expectRpcCode(call: Promise<unknown>, expected: GrpcStatus): Promise<void> {
  try {
    await call;
  } catch (err) {
    expect(codeOf(err)).toBe(expected);
    return;
  }
  throw new Error(`se esperaba un fallo con código ${expected} y la llamada resolvió`);
}

describe('LearningService.GetEditorialQuiz', () => {
  it('devuelve el cuestionario del artículo CON la clave correcta de cada pregunta', async () => {
    const { controller } = await newController();

    // El juego de datos de `memdb` siembra un cuestionario en `IDS.article`: umbral 70,
    // dos preguntas de pesos 1 y 3, con claves 'a' y 'b' respectivamente, y las opciones
    // guardadas DESORDENADAS a propósito para que se vea si el orden por clave se pierde.
    const quiz = await controller.getEditorialQuiz({ article_id: IDS.article });

    expect(quiz.quiz_id).toBe(IDS.quiz);
    expect(quiz.article_id).toBe(IDS.article);
    expect(quiz.title).toBe('Cuestionario de ahorro');
    expect(quiz.pass_threshold).toBe('70');
    // Columna con DEFAULT 5: el valor efectivo que el editor debe mostrar en el formulario.
    expect(quiz.questions_to_serve).toBe(5);
    expect(quiz.questions).toHaveLength(2);

    const [primera, segunda] = quiz.questions;
    expect(primera.prompt).toBe('¿Qué es un fondo de emergencia?');
    // `pg` devuelve `options` como objeto y la capa de persistencia lo ordena por clave: el
    // editor numera las filas por POSICIÓN, así que un orden distinto marcaría la correcta
    // equivocada.
    expect(primera.options).toEqual([
      { key: 'a', text: 'Un ahorro para imprevistos' },
      { key: 'b', text: 'Una inversión de riesgo' },
    ]);
    expect(primera.correct_key).toBe('a');
    expect(primera.weight).toBe('1');
    expect(segunda.correct_key).toBe('b');
    expect(segunda.weight).toBe('3');
  });

  it('un artículo sin cuestionario responde NOT_FOUND', async () => {
    const { controller } = await newController();

    // `IDS.draftArticle` existe y tiene versión en borrador, pero no cuestionario: el 404 del
    // Gateway es «puedes crearlo», no «el artículo no existe».
    await expectRpcCode(
      controller.getEditorialQuiz({ article_id: IDS.draftArticle }),
      GrpcStatus.NOT_FOUND,
    );
  });

  it('un id mal formado responde INVALID_ARGUMENT', async () => {
    const { controller } = await newController();

    await expectRpcCode(
      controller.getEditorialQuiz({ article_id: NOT_A_UUID }),
      GrpcStatus.INVALID_ARGUMENT,
    );
  });

  it('la lectura del estudiante (GetQuiz) sigue sin llevar la clave correcta', async () => {
    const { controller } = await newController();

    // Sobre el JSON serializado y no sobre el tipo: el tipo ya excluiría un campo que no
    // existe, y lo que hay que demostrar es que el camino público no lo emite.
    const estudiante = await controller.getQuiz({ quiz_id: IDS.quiz });
    expect(JSON.stringify(estudiante)).not.toContain('correct');
    expect(JSON.stringify(await controller.getEditorialQuiz({ article_id: IDS.article }))).toContain(
      'correct_key',
    );
  });
});

/**
 * El índice único es la barrera, no la prueba: aquí se comprueba que la violación de
 * unicidad se traduce a `conflict` (⇒ `FAILED_PRECONDITION` ⇒ 409 en el Gateway) y no a
 * `storage`, porque el autor puede arreglarlo actualizando el cuestionario existente y
 * «error interno» le ocultaría lo único que necesita saber.
 *
 * Se hace contra un pool mínimo que lanza el error de PostgreSQL en vez de ampliar el
 * esquema de `memdb` con un índice único: `quiz-session.contract.spec.ts` crea un segundo
 * cuestionario sobre el mismo artículo sembrado, y ese índice lo haría fallar.
 */
describe('QuizzesRepository.upsertQuiz ante una violación de unicidad', () => {
  const input = {
    quizId: '',
    articleId: IDS.article,
    title: 'Otro cuestionario',
    passThreshold: '70',
    questionsToServe: 5,
    questions: [{ prompt: 'P1', options: { a: 'A', b: 'B' }, correctKey: 'a', weight: '1' }],
  };

  /** Pool que responde con `23505` a la sentencia que empiece por `INSERT`. */
  function poolQueDuplica(): Pool {
    const uniqueViolation = Object.assign(new Error('duplicate key value'), { code: '23505' });
    const client = {
      query: (sql: string): Promise<unknown> =>
        sql.includes('INSERT INTO quizzes')
          ? Promise.reject(uniqueViolation)
          : Promise.resolve(undefined),
      release: (): void => undefined,
    };
    return { connect: () => Promise.resolve(client) } as unknown as Pool;
  }

  /** Código de dominio con el que falla `call`, o `null` si resolvió. */
  async function domainCodeOf(call: Promise<unknown>): Promise<string | null> {
    try {
      await call;
    } catch (err) {
      return hasCode(err, 'conflict') ? 'conflict' : hasCode(err, 'storage') ? 'storage' : 'otro';
    }
    return null;
  }

  it('crear cuando el artículo ya tiene uno responde conflict', async () => {
    const repository = new QuizzesRepository(poolQueDuplica());

    expect(await domainCodeOf(repository.upsertQuiz(input))).toBe('conflict');
  });

  it('editar un cuestionario existente NO se disfraza de conflicto', async () => {
    const repository = new QuizzesRepository(poolQueDuplica());

    // `quizId` no vacío ⇒ camino de UPDATE: un `23505` ahí sería la pregunta duplicada, no
    // «ya existe un cuestionario», y decirle al autor que actualice algo que ya está
    // actualizando no le sirve de nada.
    expect(await domainCodeOf(repository.upsertQuiz({ ...input, quizId: IDS.quiz }))).toBe(
      'storage',
    );
  });
});
