/**
 * El editor de artículos: portada y cuestionario paso a paso (FR-009, FR-067).
 *
 * Estas pruebas miran lo que solo existe cuando la plantilla está montada: que el bloque de
 * portada sepa en qué estado está —creación frente a borrador con `articleId`—, que el
 * cuestionario enseñe UNA pregunta cada vez con su progreso, y que la validación diga junto al
 * campo qué falta en vez de dejar un botón que no hace nada.
 *
 * Los servicios se doblan a mano y no con el módulo de `HttpClient`: lo que se comprueba es el
 * recorrido de la pantalla —elegir archivo → subir → fijar portada— y con un doble eso se lee en
 * una lista de llamadas. Lo que viaja por el cable tiene sus pruebas en el borde.
 */
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ActivatedRoute } from '@angular/router';
import { Observable, of, throwError } from 'rxjs';

import type { BodyDocNode } from '../../../shared/body-doc';
import { CalculatorsApiService } from '../../calculators/calculators-api.service';
import { LearningApiService } from '../../learning/learning-api.service';
import { EditorialApiService, EditorialError } from '../editorial-api.service';
import type { ArticleVersion, EditorialQuiz, Quiz } from '../editorial.types';
import { EditorComponent } from './editor.component';

const IMAGEN_ID = 'b'.repeat(64);
const VERSION: ArticleVersion = {
  version_id: 'v-1',
  article_id: 'art-1',
  version_no: 1,
  state: 'borrador',
  created_by: 'u-1',
  created_at: '2026-01-01T00:00:00Z',
  body_doc: { tipo: 'doc', contenido: [{ tipo: 'parrafo', texto: 'Un párrafo cualquiera.' }] } as BodyDocNode,
};

/** El borde editorial: anota cada llamada y responde lo que la prueba decida. */
class EditorialFalsa {
  public readonly portadas: { articleId: string; imageId: string }[] = [];
  public readonly subidas: { articleId: string; archivo: File }[] = [];
  public readonly cuestionarios: unknown[] = [];
  public readonly actualizaciones: { quizId: string; body: unknown }[] = [];
  /** El cuestionario que la lectura editorial devuelve; `null` = el artículo no tiene. */
  public cuestionarioGuardado: EditorialQuiz | null = null;
  public readonly consultasCuestionario: string[] = [];
  public versiones: ArticleVersion[] = [VERSION];
  public fallaPortada = false;
  public fallaCuestionario = false;

  public listVersions(): Observable<{ items: ArticleVersion[]; next_page_token: string; total_size: number }> {
    return of({ items: this.versiones, next_page_token: '', total_size: this.versiones.length });
  }

  public uploadImage(articleId: string, archivo: File): Observable<unknown> {
    this.subidas.push({ articleId, archivo });
    return of({
      image_id: IMAGEN_ID,
      article_id: articleId,
      mime_type: archivo.type,
      byte_size: archivo.size,
      width: 8,
      height: 4,
    });
  }

  public setCover(articleId: string, imageId: string): Observable<unknown> {
    this.portadas.push({ articleId, imageId });
    return this.fallaPortada
      ? throwError(() => new EditorialError('invalid', 'La imagen no es de este artículo.'))
      : of({ success: true });
  }

  public createQuiz(body: unknown): Observable<Quiz> {
    this.cuestionarios.push(body);
    return this.fallaCuestionario
      ? throwError(() => new EditorialError('invalid', 'Revisa los datos ingresados e intenta de nuevo.'))
      : of({
          quiz_id: 'q-1',
          article_id: 'art-1',
          title: 'Cuestionario',
          pass_threshold: '70',
          questions_to_serve: 5,
          questions: [],
        });
  }

  public updateQuiz(quizId: string, body: unknown): Observable<Quiz> {
    this.actualizaciones.push({ quizId, body });
    return of({
      quiz_id: quizId,
      article_id: 'art-1',
      title: 'Cuestionario',
      pass_threshold: '70',
      questions_to_serve: 5,
      questions: [],
    });
  }

  public getArticleQuiz(articleId: string): Observable<EditorialQuiz | null> {
    this.consultasCuestionario.push(articleId);
    return of(this.cuestionarioGuardado);
  }
}

class CatalogoFalso {
  public listCategories(): Observable<unknown[]> {
    return of([{ category_id: 'cat-1', name: 'Ahorro', slug: 'ahorro', position: 1, active: true }]);
  }
}

class CalculadorasFalsa {
  public listCatalog(): Observable<unknown> {
    return of({ items: [], next_page_token: '', total_size: 0 });
  }
}

/** La ruta, en el modo que decida la prueba. */
function ruta(modo: 'crear' | 'editar'): unknown {
  return {
    snapshot: {
      paramMap: { get: (clave: string) => (modo === 'editar' && clave === 'versionId' ? 'v-1' : null) },
      queryParamMap: { get: (clave: string) => (modo === 'editar' && clave === 'articleId' ? 'art-1' : null) },
    },
  };
}

describe('fc-editor', () => {
  let fixture: ComponentFixture<EditorComponent>;
  let api: EditorialFalsa;

  /**
   * Monta el editor. `preparar` recibe la API falsa ANTES de configurar el módulo de pruebas:
   * una prueba que necesite que la primera llamada devuelva algo concreto tiene que decirlo
   * aquí, porque volver a llamar a `montar` después lanzaría «Cannot configure the test module
   * when the test module has already been instantiated» —el módulo ya está instanciado y
   * Angular no lo reconfigura—. Lo aprendió esta suite: dos pruebas del cuestionario hacían
   * justo eso y no se ejecutaron nunca hasta que se pudo lanzar Karma en un contenedor.
   */
  async function montar(
    modo: 'crear' | 'editar',
    preparar?: (falsa: EditorialFalsa) => void,
  ): Promise<void> {
    api = new EditorialFalsa();
    preparar?.(api);
    await TestBed.configureTestingModule({
      imports: [EditorComponent],
      providers: [
        { provide: EditorialApiService, useValue: api },
        { provide: LearningApiService, useValue: new CatalogoFalso() },
        { provide: CalculatorsApiService, useValue: new CalculadorasFalsa() },
        { provide: ActivatedRoute, useValue: ruta(modo) },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(EditorComponent);
    fixture.detectChanges();
  }

  function texto(): string {
    return (fixture.nativeElement as HTMLElement).textContent ?? '';
  }

  function campo(etiqueta: string): HTMLInputElement {
    const etiquetas = Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll('label'),
    ) as HTMLLabelElement[];
    const encontrada = etiquetas.find((l) => l.textContent?.trim() === etiqueta);
    if (encontrada === undefined) {
      throw new Error(`no hay campo con la etiqueta «${etiqueta}»`);
    }
    const control = document.getElementById(encontrada.htmlFor);
    if (control === null) {
      throw new Error(`la etiqueta «${etiqueta}» no apunta a ningún control`);
    }
    return control as HTMLInputElement;
  }

  function escribir(etiqueta: string, valor: string): void {
    const control = campo(etiqueta);
    control.value = valor;
    control.dispatchEvent(new Event('input'));
    control.dispatchEvent(new Event('blur'));
    fixture.detectChanges();
  }

  /** El marcador de correcta, que es un control de selección y no un botón. */
  function marcar(etiqueta: string): void {
    const radios = Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll('.fc-editor__option-radio'),
    ) as HTMLInputElement[];
    const encontrado = radios.find((r) => r.getAttribute('aria-label') === etiqueta);
    if (encontrado === undefined) {
      throw new Error(`no hay marcador «${etiqueta}»`);
    }
    encontrado.click();
    encontrado.dispatchEvent(new Event('change'));
    fixture.detectChanges();
  }

  function boton(nombre: string): HTMLButtonElement {
    const botones = Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll('button'),
    ) as HTMLButtonElement[];
    const encontrado = botones.find((b) => b.textContent?.trim() === nombre);
    if (encontrado === undefined) {
      throw new Error(`no hay botón «${nombre}»`);
    }
    return encontrado;
  }

  // ── portada ─────────────────────────────────────────────────────────────────

  it('en creación explica que la portada se elige tras crear el borrador y no deja elegirla', async () => {
    await montar('crear');

    expect(texto()).toContain('La portada se elige después de crear el borrador');
    // Sin `articleId` no hay campo de archivo: un control que no puede funcionar no se dibuja.
    expect(fixture.nativeElement.querySelector('.fc-editor__portada-archivo')).toBeNull();
    // Y el hueco lo dice en una frase, no con un icono suelto.
    expect(texto()).toContain('Sin portada todavía');
  });

  it('en edición el campo de archivo acepta solo los tipos del servidor y se llama por su etiqueta', async () => {
    await montar('editar');

    const archivo = fixture.nativeElement.querySelector('.fc-editor__portada-archivo') as HTMLInputElement;
    expect(archivo).not.toBeNull();
    expect(archivo.getAttribute('accept')).toBe('image/png,image/jpeg,image/webp');
    expect(archivo.getAttribute('type')).toBe('file');

    // El nombre accesible es la etiqueta que activa el campo.
    const etiqueta = fixture.nativeElement.querySelector(
      '.fc-editor__portada-boton',
    ) as HTMLLabelElement;
    expect(etiqueta.getAttribute('for')).toBe(archivo.id);
    expect(etiqueta.textContent?.trim()).toBe('Elegir portada');
  });

  it('elegir un archivo lo sube y fija la portada con el identificador devuelto', async () => {
    await montar('editar');

    const archivo = new File([new Uint8Array([1, 2, 3])], 'portada.png', { type: 'image/png' });
    const entrada = fixture.nativeElement.querySelector('.fc-editor__portada-archivo') as HTMLInputElement;
    Object.defineProperty(entrada, 'files', { value: [archivo], configurable: true });
    entrada.dispatchEvent(new Event('change'));
    fixture.detectChanges();

    expect(api.subidas.map((s) => [s.articleId, s.archivo.name])).toEqual([['art-1', 'portada.png']]);
    expect(api.portadas).toEqual([{ articleId: 'art-1', imageId: IMAGEN_ID }]);

    // La miniatura se refresca con ES identificador, y la acción cambia de nombre.
    const imagen = fixture.nativeElement.querySelector('.fc-editor__portada-img') as HTMLImageElement;
    expect(imagen.getAttribute('src')).toContain(IMAGEN_ID);
    expect(texto()).toContain('Cambiar portada');
  });

  it('un archivo de más de 2 MB se rechaza SIN subirlo y se avisa junto al bloque', async () => {
    await montar('editar');

    const grande = new File([new Uint8Array(2 * 1024 * 1024 + 1)], 'grande.png', { type: 'image/png' });
    const entrada = fixture.nativeElement.querySelector('.fc-editor__portada-archivo') as HTMLInputElement;
    Object.defineProperty(entrada, 'files', { value: [grande], configurable: true });
    entrada.dispatchEvent(new Event('change'));
    fixture.detectChanges();

    expect(api.subidas).toEqual([]);
    expect(texto()).toContain('el máximo son 2 MB');
    // El aviso del sistema de diseño, no un `alert()`: está en el bloque.
    expect(fixture.nativeElement.querySelector('.fc-editor__portada fc-banner')).not.toBeNull();
  });

  it('si el servidor rechaza la imagen, el motivo se queda en el bloque', async () => {
    await montar('editar');
    api.fallaPortada = true;

    const archivo = new File([new Uint8Array([1])], 'portada.png', { type: 'image/png' });
    const entrada = fixture.nativeElement.querySelector('.fc-editor__portada-archivo') as HTMLInputElement;
    Object.defineProperty(entrada, 'files', { value: [archivo], configurable: true });
    entrada.dispatchEvent(new Event('change'));
    fixture.detectChanges();

    expect(texto()).toContain('La imagen no es de este artículo.');
    expect(fixture.nativeElement.querySelector('.fc-editor__portada-img')).toBeNull();
  });

  // ── cuestionario ────────────────────────────────────────────────────────────

  it('muestra UNA pregunta a la vez, con su progreso y su navegación', async () => {
    await montar('editar');

    expect(texto()).toContain('Pregunta 1 de 1');
    // Un solo `fieldset` de pregunta, y el enunciado es su título.
    expect(fixture.nativeElement.querySelectorAll('fieldset.fc-editor__question').length).toBe(1);
    expect(texto()).toContain('Datos del cuestionario');
  });

  it('añadir una pregunta salta a ella y el progreso dice «de 2»', async () => {
    await montar('editar');

    boton('Añadir pregunta').click();
    fixture.detectChanges();

    expect(texto()).toContain('Pregunta 2 de 2');
    // La anterior ya no está en pantalla: es lo que significa «una a la vez».
    expect(fixture.nativeElement.querySelectorAll('fieldset.fc-editor__question').length).toBe(1);
    // Y sigue habiendo UN botón de guardar: las preguntas no se guardan por separado.
    expect(boton('Crear cuestionario')).toBeDefined();
  });

  it('anterior y siguiente recorren el banco sin salirse de él', async () => {
    await montar('editar');
    boton('Añadir pregunta').click();
    fixture.detectChanges();
    expect(boton('Siguiente').disabled).toBe(true);

    boton('Anterior').click();
    fixture.detectChanges();
    expect(texto()).toContain('Pregunta 1 de 2');
    expect(boton('Anterior').disabled).toBe(true);
  });

  it('las opciones son filas con su marcador de correcta y su texto, y se añaden al pie', async () => {
    await montar('editar');

    const etiquetas = Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll('.fc-editor__option-label'),
    ).map((l) => l.textContent?.trim());
    expect(etiquetas).toEqual(['Correcta', 'Correcta']);

    // Un control de selección ÚNICA por pregunta, con la letra en el nombre accesible.
    const radios = Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll('.fc-editor__option-radio'),
    ) as HTMLInputElement[];
    expect(radios.length).toBe(2);
    expect(radios.map((r) => r.getAttribute('aria-label'))).toEqual(['Opción A correcta', 'Opción B correcta']);
    expect(new Set(radios.map((r) => r.name)).size).toBe(1);

    boton('Añadir opción').click();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelectorAll('.fc-editor__option').length).toBe(3);
    expect(texto()).toContain('Opción C');

    // En el mínimo del servidor (dos) no se puede quitar más.
    boton('Quitar opción C').click();
    fixture.detectChanges();
    const quitar = boton('Quitar opción A') as HTMLButtonElement;
    expect(quitar.disabled).toBe(true);
  });

  it('no deja guardar una pregunta sin enunciado y dice cuál falla junto a la acción', async () => {
    await montar('editar');

    escribir('Título del cuestionario', 'Cuestionario de prueba');
    boton('Crear cuestionario').click();
    fixture.detectChanges();

    expect(api.cuestionarios).toEqual([]);
    expect(texto()).toContain('La pregunta 1 no tiene enunciado.');
    // El error también está junto al campo que falla, no solo en el resumen.
    expect(texto()).toContain('Escribe el enunciado de la pregunta.');
  });

  it('una opción sin texto tampoco pasa la validación', async () => {
    await montar('editar');
    escribir('Título del cuestionario', 'Cuestionario de prueba');
    escribir('Enunciado', '¿Cuánto es 2 + 2?');
    escribir('Opción A', '3');

    boton('Crear cuestionario').click();
    fixture.detectChanges();

    expect(api.cuestionarios).toEqual([]);
    expect(texto()).toContain('Escribe el texto de la opción.');
  });

  it('un cuestionario completo se envía con la clave correcta entre sus opciones', async () => {
    await montar('editar');
    escribir('Título del cuestionario', 'Cuestionario de prueba');
    escribir('Enunciado', '¿Cuánto es 2 + 2?');
    escribir('Opción A', '3');
    escribir('Opción B', '4');

    marcar('Opción B correcta');
    boton('Crear cuestionario').click();
    fixture.detectChanges();

    expect(api.cuestionarios.length).toBe(1);
    const enviado = api.cuestionarios[0] as {
      title: string;
      questions: { prompt: string; options: Record<string, string>; correct_key: string }[];
    };
    expect(enviado.title).toBe('Cuestionario de prueba');
    expect(enviado.questions[0].prompt).toBe('¿Cuánto es 2 + 2?');
    expect(enviado.questions[0].options).toEqual({ a: '3', b: '4' });
    expect(enviado.questions[0].correct_key).toBe('b');
    expect(texto()).toContain('Cuestionario guardado.');
  });

  it('el error del servidor se queda en el bloque del cuestionario', async () => {
    await montar('editar');
    api.fallaCuestionario = true;
    escribir('Título del cuestionario', 'Cuestionario de prueba');
    escribir('Enunciado', '¿Cuánto es 2 + 2?');
    escribir('Opción A', '3');
    escribir('Opción B', '4');

    boton('Crear cuestionario').click();
    fixture.detectChanges();

    expect(texto()).toContain('Revisa los datos ingresados e intenta de nuevo.');
    expect(fixture.nativeElement.querySelector('.fc-editor__quiz fc-banner')).not.toBeNull();
  });

  // ── el cuestionario que ya existe ────────────────────────────────────────────

  /** Un cuestionario guardado de dos preguntas, con la correcta de la primera en «b». */
  function cuestionarioGuardado(): EditorialQuiz {
    return {
      quiz_id: 'q-1',
      article_id: 'art-1',
      title: 'Finanzas básicas',
      pass_threshold: '70',
      questions_to_serve: 2,
      questions: [
        {
          prompt: '¿Qué es el interés compuesto?',
          options: [
            { key: 'a', text: 'Un interés que no cambia' },
            { key: 'b', text: 'Interés sobre intereses' },
          ],
          correct_key: 'b',
          weight: '1',
        },
        {
          prompt: '¿Qué es el GMF?',
          options: [
            { key: 'a', text: 'El cuatro por mil' },
            { key: 'b', text: 'Un impuesto anual' },
          ],
          correct_key: 'a',
          weight: '2',
        },
      ],
    };
  }

  it('reabrir un borrador con cuestionario lo carga en vez de dejar el formulario vacío', async () => {
    // La respuesta de la lectura editorial se fija ANTES de montar (ver `montar`): así el
    // editor ve el cuestionario guardado en su primera carga, que es el caso que se prueba.
    await montar('editar', (falsa) => {
      falsa.cuestionarioGuardado = cuestionarioGuardado();
    });

    expect(api.consultasCuestionario).toEqual(['art-1']);
    expect(campo('Título del cuestionario').value).toBe('Finanzas básicas');
    // El enunciado y las opciones son CAMPOS, no texto: asomarse a `textContent` para
    // comprobarlos daba un fallo que no describía nada de la pantalla —el texto visible era
    // «Pregunta 1Enunciado Op…», el rótulo— y no el contenido cargado.
    expect(campo('Enunciado').value).toBe('¿Qué es el interés compuesto?');
    expect(campo('Opción B').value).toBe('Interés sobre intereses');
    // Dos preguntas guardadas, dos pasos: la navegación dice «de 2», no «de 1».
    expect(texto()).toContain('Pregunta 1 de 2');
    // La correcta de la pregunta abierta es la «b», y el marcador la enseña marcada.
    const radios = Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll('.fc-editor__option-radio'),
    ) as HTMLInputElement[];
    const marcadas = radios.filter((r) => r.checked);
    expect(marcadas.length).toBe(1);
    expect(marcadas[0].getAttribute('aria-label')).toBe('Opción B correcta');
    // Y el botón ya no ofrece crear: ofrece actualizar el que existe.
    expect(texto()).toContain('Actualizar cuestionario');
  });

  it('guardar un cuestionario cargado ACTUALIZA el existente y no crea otro', async () => {
    await montar('editar', (falsa) => {
      falsa.cuestionarioGuardado = cuestionarioGuardado();
    });

    escribir('Título del cuestionario', 'Finanzas básicas, revisado');
    boton('Actualizar cuestionario').click();
    fixture.detectChanges();

    expect(api.cuestionarios).toEqual([]);
    expect(api.actualizaciones.length).toBe(1);
    expect(api.actualizaciones[0].quizId).toBe('q-1');
    const enviado = api.actualizaciones[0].body as {
      title: string;
      questions_to_serve: number;
      questions: { prompt: string; correct_key: string; weight: string }[];
    };
    expect(enviado.title).toBe('Finanzas básicas, revisado');
    // Las preguntas que ya estaban viajan intactas: enunciado, clave correcta y peso.
    expect(enviado.questions.length).toBe(2);
    expect(enviado.questions[0].prompt).toBe('¿Qué es el interés compuesto?');
    expect(enviado.questions[0].correct_key).toBe('b');
    expect(enviado.questions[1].correct_key).toBe('a');
    expect(enviado.questions[1].weight).toBe('2');
  });

  it('un artículo sin cuestionario deja el formulario vacío y ofrece crearlo', async () => {
    await montar('editar');

    // La lectura se hizo —no se asumió nada— y volvió vacía.
    expect(api.consultasCuestionario).toEqual(['art-1']);
    expect(campo('Título del cuestionario').value).toBe('');
    expect(texto()).toContain('Crear cuestionario');
    expect(texto()).toContain('Pregunta 1 de 1');
  });
});
