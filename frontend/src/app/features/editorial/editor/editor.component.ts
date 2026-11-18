import { Component, DestroyRef, OnInit, computed, inject, signal, viewChild } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  AbstractControl,
  FormArray,
  FormBuilder,
  FormControl,
  FormGroup,
  ReactiveFormsModule,
  ValidationErrors,
  Validators,
} from '@angular/forms';
import { ActivatedRoute } from '@angular/router';

import {
  BODY_DOC_HEADING_LEVELS,
  EMPTY_BODY_DOC,
  bodyDocText,
  parseBodyDoc,
  type BodyDocNode,
} from '../../../shared/body-doc';
import { imageFileProblem, IMAGE_MIME_TYPES } from '../../../shared/image-file';
import { mediaImageUrl } from '../../../shared/media-url';
import { bodyDocValidator } from './body-doc-validator';
import {
  BadgeComponent,
  BannerComponent,
  ButtonComponent,
  InputComponent,
  LinkButtonComponent,
  ModuleBoxComponent,
  ProgressBarComponent,
  SelectComponent,
  type BadgeTone,
} from '../../../shared/ui';
import { TiptapEditorComponent } from './tiptap-editor.component';
import { LearningApiService } from '../../learning/learning-api.service';
import { Category } from '../../learning/learning.types';
import { scoreValidator } from '../decimal-validators';
import { EditorialApiService, EditorialError } from '../editorial-api.service';
import { ArticleVersion, EditorialQuestion, EditorialQuiz } from '../editorial.types';

type LoadState = 'ready' | 'loading' | 'not-found';
type SaveState = 'idle' | 'saving' | 'saved';

/** Una entrada del contorno del documento: un encabezado, en el orden en que se lee. */
interface ContornoItem {
  readonly nivel: number;
  readonly texto: string;
}

/**
 * Los encabezados del documento, para el contorno lateral.
 *
 * Se leen del DOCUMENTO y no del DOM del editor: el contorno es una vista del dato que se va
 * a guardar, no de lo que ProseMirror tenga montado en este instante. El orden coincide con
 * el de los `h2…h4` del lienzo porque el vocabulario no permite encabezados anidados.
 */
function contornoDe(doc: BodyDocNode): readonly ContornoItem[] {
  return (doc.contenido ?? [])
    .filter((nodo) => nodo.tipo === 'encabezado')
    .map((nodo) => ({
      nivel: nodo.nivel ?? BODY_DOC_HEADING_LEVELS[0],
      texto: bodyDocText({ tipo: 'doc', contenido: [nodo] }).trim() || 'Encabezado sin texto',
    }));
}

/** Cuenta palabras de prosa; una imagen o una calculadora no aportan ninguna. */
function palabrasDe(doc: BodyDocNode): number {
  const texto = bodyDocText(doc).trim();
  return texto === '' ? 0 : texto.split(/\s+/u).length;
}

/** Grupo de una opción del formulario de cuestionario: una fila de texto. */
type OptionGroup = FormGroup<{ text: FormControl<string> }>;

/**
 * Grupo de una pregunta del formulario de cuestionario. Escrito a mano (no inferido)
 * para poder tipar la `FormArray` en `questions` sin un `ReturnType` autorreferente.
 *
 * La opción correcta es un ÍNDICE y no una clave de letra: las opciones se añaden y se
 * quitan, así que una clave guardada en el formulario se quedaría apuntando a una fila que
 * ya no existe. El índice se convierte a la clave del contrato (`a`, `b`, `c`…) al
 * serializar, que es el único momento en que la clave tiene que ser estable.
 */
type QuestionGroup = FormGroup<{
  prompt: FormControl<string>;
  options: FormArray<OptionGroup>;
  correctIndex: FormControl<number>;
  weight: FormControl<string>;
}>;

/** Las opciones mínimas del servidor (`MIN_OPTIONS` en `quizzes.service.ts`). */
const MIN_OPCIONES = 2;

/**
 * Un texto que no puede quedar vacío NI ser solo espacios.
 *
 * `Validators.required` acepta `"   "`, y el servidor compara el enunciado con `trim()`:
 * un enunciado de espacios pasaría el formulario y volvería como error del servidor. La
 * comprobación se hace aquí con la misma regla que el servidor.
 */
function textoRequerido(control: AbstractControl): ValidationErrors | null {
  const valor = control.value;
  return typeof valor === 'string' && valor.trim() !== '' ? null : { required: true };
}

/** Las opciones del servidor, como validador de la lista (FR-009). */
function opcionesSuficientes(control: AbstractControl): ValidationErrors | null {
  const opciones = control as FormArray<OptionGroup>;
  return opciones.length >= MIN_OPCIONES ? null : { minOptions: true };
}

/** La clave del contrato para la opción n-ésima: `a`, `b`, `c`… */
function claveDe(indice: number): string {
  return indice < 26 ? String.fromCharCode(97 + indice) : `opcion-${indice + 1}`;
}

/** La letra que se ve en la fila: `A`, `B`, `C`… */
function letraDe(indice: number): string {
  return indice < 26 ? String.fromCharCode(65 + indice) : `#${indice + 1}`;
}

function newOptionGroup(fb: FormBuilder, text = ''): OptionGroup {
  return fb.nonNullable.group({ text: [text, [textoRequerido]] });
}

/**
 * Una pregunta TAL COMO LLEGA del servidor, convertida al formulario.
 *
 * El índice de la correcta se deriva de su clave, no se guarda: el formulario numera por
 * posición y el contrato por letra, y esa conversión es la misma que hace el guardado al
 * revés (`claveDe`). Una clave que no esté entre las opciones —no debería ocurrir, el
 * servidor la valida al escribir— deja `0` en vez de reventar la pantalla: el autor ve el
 * formulario, y guardar corregirá la marca.
 */
function grupoDesde(fb: FormBuilder, pregunta: EditorialQuestion): QuestionGroup {
  const indice = pregunta.options.findIndex((opcion) => opcion.key === pregunta.correct_key);
  return fb.nonNullable.group({
    prompt: [pregunta.prompt, [textoRequerido]],
    options: fb.array(
      pregunta.options.length >= MIN_OPCIONES
        ? pregunta.options.map((opcion) => newOptionGroup(fb, opcion.text))
        : [newOptionGroup(fb), newOptionGroup(fb)],
      opcionesSuficientes,
    ),
    correctIndex: [indice >= 0 ? indice : 0],
    weight: [pregunta.weight, [scoreValidator({ required: true })]],
  });
}

function newQuestionGroup(fb: FormBuilder): QuestionGroup {
  return fb.nonNullable.group({
    prompt: ['', [textoRequerido]],
    // Una pregunta nace con las dos opciones que el servidor exige, no con una: el autor
    // escribe la respuesta y su distractor, que es lo mínimo que un cuestionario es.
    options: fb.array([newOptionGroup(fb), newOptionGroup(fb)], opcionesSuficientes),
    correctIndex: [0],
    weight: ['1', [scoreValidator({ required: true })]],
  });
}

/**
 * Editor de artículos y cuestionarios (T167, FR-007/FR-009).
 *
 * Dos modos en el MISMO componente, distinguidos por la presencia de `:versionId` en la
 * ruta: crear (`/editorial`) arranca con un formulario de artículo nuevo; editar
 * (`/editorial/versiones/:versionId?articleId=...`) carga el cuerpo del borrador
 * existente. El gestor de cuestionario es idéntico en los dos casos — un cuestionario
 * cuelga del ARTÍCULO, no de la versión — y aparece en cuanto se conoce `articleId`.
 *
 * `articleId` viaja en la QUERY, no se deriva del `versionId`: no existe ningún RPC que
 * responda «¿de qué artículo es esta versión?» sin conocerlo ya (ver el comentario de
 * `ListVersionsRequest` en `learning.proto`), así que el enlace que trae aquí desde la
 * lista de borradores lo incluye.
 */
@Component({
  selector: 'fc-editor',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    InputComponent,
    SelectComponent,
    BadgeComponent,
    BannerComponent,
    ButtonComponent,
    LinkButtonComponent,
    ModuleBoxComponent,
    ProgressBarComponent,
    TiptapEditorComponent,
  ],
  templateUrl: './editor.component.html',
  styleUrl: './editor.component.css',
})
export class EditorComponent implements OnInit {
  private readonly fb = inject(FormBuilder);
  private readonly api = inject(EditorialApiService);
  private readonly catalog = inject(LearningApiService);
  private readonly route = inject(ActivatedRoute);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly loadState = signal<LoadState>('ready');
  protected readonly version = signal<ArticleVersion | null>(null);
  protected readonly articleId = signal<string | null>(null);
  /**
   * El cuestionario GUARDADO del artículo, o `null` si todavía no hay ninguno.
   *
   * Solo se recuerda su identificador: es lo único que la pantalla necesita para decidir
   * entre crear y actualizar, y el resto de lo que devuelve el servidor ya está en el
   * formulario. El cuestionario que ve el alumno no puede llevar las respuestas correctas,
   * así que guardar el objeto entero aquí solo invitaría a leer campos que no vienen.
   */
  protected readonly quiz = signal<{ readonly quiz_id: string } | null>(null);

  protected readonly categories = signal<Category[]>([]);

  /** Opciones del desplegable de categoría (T059): activas, ordenadas por posición. */
  protected readonly categoryOptions = computed<{ value: string; label: string }[]>(() => [
    { value: '', label: 'Selecciona una categoría…' },
    ...this.categories().map((category) => ({ value: category.category_id, label: category.name })),
  ]);

  protected readonly articleSaveState = signal<SaveState>('idle');
  protected readonly quizSaveState = signal<SaveState>('idle');
  protected readonly submitState = signal<SaveState>('idle');
  /**
   * ¿Hay ediciones desde el último guardado?
   *
   * No se usa `form.dirty`: el formulario se marca sucio también cuando el valor llega del
   * servidor, y un indicador que dice «cambios sin guardar» nada más abrir un borrador es
   * mentira. Se enciende con las emisiones del editor y se apaga al guardar.
   */
  protected readonly sinGuardar = signal(false);
  /** El documento vivo, para el contorno y el contador de palabras (no para enviarlo). */
  protected readonly bodyDoc = signal<BodyDocNode>(EMPTY_BODY_DOC);
  /** Lo que va escrito en «Título», para que la cabecera enseñe el artículo que nace. */
  protected readonly tituloActual = signal('');
  protected readonly errorMessage = signal<string | null>(null);
  protected readonly quizErrorMessage = signal<string | null>(null);

  // ── portada del artículo (FR-067) ──────────────────────────────────────────

  /**
   * El `image_id` de la portada, o `null` si no hay.
   *
   * Es estado propio y no parte de `version()`: la portada es un atributo del ARTÍCULO
   * —publicar una revisión no la borra— y el `PUT` que la fija no devuelve el artículo, solo
   * el resultado de la operación. Lo que se acaba de asignar es lo que hay.
   */
  protected readonly portadaId = signal<string | null>(null);
  /** La imagen no cargó (id huérfano, red): se vuelve al hueco en vez de dejar un roto. */
  protected readonly portadaRota = signal(false);
  protected readonly portadaSubiendo = signal(false);
  protected readonly portadaError = signal<string | null>(null);

  /** Dirección de la miniatura, o `null` cuando no hay (o la que hay no carga). */
  protected readonly portadaUrl = computed<string | null>(() => {
    const id = this.portadaId();
    return id === null || this.portadaRota() ? null : mediaImageUrl(id);
  });

  /** La acción del campo de archivo cambia de nombre según haya portada o no. */
  protected readonly portadaEtiqueta = computed(() =>
    this.portadaId() === null ? 'Elegir portada' : 'Cambiar portada',
  );

  /** Los tipos que el diálogo del sistema ofrece: los mismos que valida el servidor. */
  protected readonly tiposDeImagen = IMAGE_MIME_TYPES.join(',');

  /**
   * El paso visible del cuestionario: UNA pregunta a la vez.
   *
   * Con el banco entero en pantalla, un cuestionario de ocho preguntas era una columna
   * interminable donde la pregunta que se estaba escribiendo se perdía entre las demás. El
   * formulario conserva todas las preguntas —el contrato las manda juntas en un `UpsertQuiz`—
   * y solo se muestra la del paso actual.
   */
  protected readonly paso = signal(0);
  /** Se intentó guardar: desde aquí los errores se enseñan aunque nadie haya tocado el campo. */
  protected readonly intentoGuardar = signal(false);
  /** Por qué no se puede guardar todavía, junto a la acción que no se ejecutó. */
  protected readonly quizValidationMessage = signal<string | null>(null);

  /**
   * La pregunta del paso actual, leída del `FormArray` en cada llamada.
   *
   * Deliberadamente NO es un `computed`: un `computed` solo se recalcula cuando cambia alguna
   * señal, y el banco de preguntas es un `FormArray`, que muta sin avisar a ninguna. Cacheado,
   * devolvía la pregunta que había al principio —y al reabrir un borrador eso significaba
   * pintar el grupo vacío de arranque mientras el formulario ya tenía la pregunta del
   * servidor—. La plantilla se ata al GRUPO (`[formGroup]`), no a su índice, por el mismo
   * motivo: cambiar el contenido de la posición 0 no cambia el nombre «0».
   */
  protected preguntaActual(): QuestionGroup {
    return this.questions.at(this.paso());
  }

  /**
   * UN SOLO formulario para toda la pantalla.
   *
   * El cuerpo es un DOCUMENTO, no texto (T131). La validación mira si tiene algún bloque,
   * que es la regla del servidor: un documento sin bloques no es un artículo, y comprobarlo
   * aquí evita un viaje para recibir un error previsible. Antes de T131 el control era un
   * `string` con `minLength(10)`; ahora el editor entrega un objeto y el mínimo de caracteres
   * ya no significa nada —diez caracteres caben en cualquier parte, y un documento con una
   * imagen y ni una letra es válido—.
   *
   * Antes había dos (`articleForm` con el cuerpo y un `bodyForm` aparte) y el mismo editor
   * se dibujaba dos veces, una por rama de la plantilla. Al crear había que copiar el cuerpo
   * de un formulario al otro, y esa copia era el punto donde un documento podía quedarse en
   * el lado equivocado. El formulario de datos y el cuerpo son un solo flujo: se escribe el
   * título, se elige la categoría y se redacta en la misma superficie, y la primera acción es
   * «Crear borrador». En edición, los dos primeros campos ya no se tocan —el borde no admite
   * cambiar el título de una versión— y el mismo cuerpo se guarda con «Guardar cambios».
   */
  protected readonly articleForm = this.fb.nonNullable.group({
    title: ['', [Validators.required, Validators.minLength(3)]],
    category_id: ['', [Validators.required]],
    body_doc: [EMPTY_BODY_DOC as BodyDocNode, [bodyDocValidator]],
  });

  /** El editor único de la pantalla, para que el contorno pueda saltar a un encabezado. */
  private readonly editorRef = viewChild(TiptapEditorComponent);

  /** El título de la pantalla: el del artículo en creación, o el modo en edición. */
  protected readonly tituloPantalla = computed(() => {
    if (this.version() !== null) {
      return 'Editar borrador';
    }
    const titulo = this.tituloActual().trim();
    return titulo === '' ? 'Nuevo artículo' : titulo;
  });

  /** La insignia de estado. En creación el estado es «todavía no existe».
   *
   * Es una insignia y no una frase suelta porque el estado de una versión es un dato que se
   * consulta de un vistazo, no una oración que haya que leer entera cada vez.
   */
  protected readonly insignia = computed<{ readonly etiqueta: string; readonly tono: BadgeTone }>(() => {
    const v = this.version();
    if (v === null) {
      return { etiqueta: 'Borrador sin crear', tono: 'brand' };
    }
    switch (v.state) {
      case 'borrador':
        return { etiqueta: 'Borrador', tono: 'neutral' };
      case 'en_revision':
        return { etiqueta: 'En revisión', tono: 'warning' };
      case 'publicado':
        return { etiqueta: 'Publicado', tono: 'success' };
      case 'archivado':
        return { etiqueta: 'Archivado', tono: 'neutral' };
    }
  });

  /** El contorno: encabezados del documento, con su nivel. */
  protected readonly encabezados = computed<readonly ContornoItem[]>(() => contornoDe(this.bodyDoc()));

  /** Contador de palabras, sobre el texto del documento. */
  protected readonly palabras = computed(() => palabrasDe(this.bodyDoc()));

  protected readonly quizForm = this.fb.nonNullable.group({
    title: ['', [Validators.required]],
    passThreshold: ['70', [scoreValidator({ required: true })]],
    // Entero positivo (FR-037). Es un RECUENTO de preguntas, no una cifra monetaria:
    // el Principio VIII rige montos, tasas y valores de indicador, así que aquí sí se
    // admite `Number`. El patrón rechaza 0, negativos, decimales y ceros a la izquierda
    // — el Gateway resuelve 0 al defecto de 5, pero eso es una red, no la intención.
    questionsToServe: ['5', [Validators.required, Validators.pattern(/^[1-9]\d*$/)]],
    questions: this.fb.array([newQuestionGroup(this.fb)]),
  });

  public constructor() {
    // El estado de la pantalla se deriva del cuerpo que se está editando. Se escucha aquí
    // —y no en el editor— para que el contorno y el contador funcionen aunque el cambio
    // venga de cargar un borrador o de una inserción hecha con la barra.
    this.articleForm.controls.body_doc.valueChanges
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((doc) => {
        this.bodyDoc.set(doc);
        this.sinGuardar.set(true);
      });
    this.articleForm.controls.title.valueChanges
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((titulo) => this.tituloActual.set(titulo));

    // El aviso de «no se puede guardar» describe un estado que ya pasó: en cuanto el
    // formulario vuelve a ser válido, sobra. Dejarlo ahí obligaría a leerlo dos veces para
    // saber si sigue siendo cierto.
    this.quizForm.statusChanges.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((status) => {
      if (status === 'VALID') {
        this.quizValidationMessage.set(null);
      }
    });
  }

  /** El desplegable de categoría se alimenta del catálogo activo (T059, FR-034). */
  private loadCategories(): void {
    this.catalog.listCategories().subscribe({
      next: (categories) => this.categories.set(categories),
      error: () => this.categories.set([]),
    });
  }

  public ngOnInit(): void {
    const versionId = this.route.snapshot.paramMap.get('versionId');
    if (versionId === null) {
      // Modo crear: el desplegable de categoría necesita el catálogo antes de guardar.
      this.loadCategories();
      return;
    }

    const fromQuery = this.route.snapshot.queryParamMap.get('articleId');
    if (fromQuery === null) {
      this.loadState.set('not-found');
      return;
    }

    this.loadState.set('loading');
    this.api.listVersions({ article_id: fromQuery }).subscribe({
      next: (page) => {
        const found = page.items.find((v) => v.version_id === versionId);
        if (found === undefined) {
          this.loadState.set('not-found');
          return;
        }
        this.version.set(found);
        this.articleId.set(found.article_id);
        // La portada llega con el detalle del artículo cuando el borde la expone; si no
        // viene —o viene vacía, que es «sin portada»— la pantalla arranca en el hueco.
        // Asignar una aquí es lo que la deja fijada: el `PUT` no devuelve el artículo.
        const portada = found.cover_image_id;
        this.portadaId.set(portada !== undefined && portada !== '' ? portada : null);
        this.portadaRota.set(false);
        // El documento es lo que se edita. `parseBodyDoc` acepta el objeto y la cadena con
        // JSON, y devuelve el documento o `null` si no lo es; `null` deja el editor con un
        // párrafo en blanco, que es lo correcto para una versión sin documento (las
        // anteriores a D-14 y las que se crearon durante la transición, todas de solo
        // lectura porque no están en `borrador`).
        const documento = parseBodyDoc(found.body_doc) ?? EMPTY_BODY_DOC;
        // `emitEvent: false`: abrir un borrador no es una edición. Sin esto, la pantalla
        // diría «cambios sin guardar» antes de que nadie tocara una tecla.
        this.articleForm.patchValue({ body_doc: documento }, { emitEvent: false });
        this.bodyDoc.set(documento);
        this.sinGuardar.set(false);
        // El cuestionario va DESPUÉS de la versión: sin esta lectura, reabrir un borrador
        // dejaba el formulario vacío y el siguiente guardado creaba un segundo cuestionario
        // para el mismo artículo —el `article_id` viajaba en la ruta, el `quiz_id` no
        // existía en ninguna parte—. Ahora el índice único lo impide, así que omitir la
        // lectura solo cambiaría el duplicado silencioso por un 409 sin explicación.
        this.loadQuiz(found.article_id);
        this.loadState.set('ready');
      },
      error: () => this.loadState.set('not-found'),
    });
  }

  /**
   * Trae el cuestionario que el artículo ya tiene y lo pone en el formulario (FR-009).
   *
   * Un 404 no es un fallo: es un artículo sin cuestionario todavía, y ese es exactamente el
   * estado en el que el formulario debe quedarse vacío para que el autor lo escriba.
   */
  private loadQuiz(articleId: string): void {
    this.api.getArticleQuiz(articleId).subscribe({
      next: (quiz) => {
        // `null` es el 404 (artículo sin cuestionario). Se compara de forma laxa a
        // propósito: un cliente que devuelva `undefined` significa lo mismo —no hay nada
        // guardado— y tratarlo como «hay cuestionario» rompería el formulario.
        if (quiz) {
          this.cargarCuestionarioEnFormulario(quiz);
        }
      },
      // Un fallo de LECTURA no bloquea la pantalla: el autor puede seguir escribiendo el
      // artículo. Se avisa junto al cuestionario —donde está el riesgo— y no se inventa un
      // formulario vacío silencioso, que es lo que provocaría el duplicado.
      error: () =>
        this.quizErrorMessage.set(
          'No pudimos leer el cuestionario guardado de este artículo. Recarga la página antes de guardarlo.',
        ),
    });
  }

  private cargarCuestionarioEnFormulario(quiz: EditorialQuiz): void {
    this.quiz.set({ quiz_id: quiz.quiz_id });
    // `emitEvent: false`: abrir el cuestionario guardado no es editarlo.
    this.quizForm.patchValue(
      {
        title: quiz.title,
        passThreshold: quiz.pass_threshold,
        questionsToServe: String(quiz.questions_to_serve),
      },
      { emitEvent: false },
    );
    this.questions.clear();
    for (const pregunta of quiz.questions) {
      this.questions.push(grupoDesde(this.fb, pregunta));
    }
    // El servidor exige al menos una pregunta; un cuestionario guardado sin preguntas no
    // existe, pero si llegara uno el formulario no puede quedarse sin pasos.
    if (this.questions.length === 0) {
      this.questions.push(newQuestionGroup(this.fb));
    }
    this.paso.set(0);
    this.quizForm.markAsPristine();
  }

  protected get questions(): FormArray<QuestionGroup> {
    return this.quizForm.controls.questions;
  }

  protected addQuestion(): void {
    this.questions.push(newQuestionGroup(this.fb));
    // Se salta a la que acaba de nacer: añadir una pregunta y quedarse mirando la anterior
    // deja el cursor lejos de donde está el campo vacío.
    this.paso.set(this.questions.length - 1);
  }

  /** Quita la pregunta del paso actual. El servidor exige al menos una (FR-009). */
  protected removeQuestion(): void {
    if (this.questions.length <= 1) {
      return;
    }
    this.questions.removeAt(this.paso());
    this.paso.set(Math.min(this.paso(), this.questions.length - 1));
  }

  // ── opciones de la pregunta visible ──────────

  protected get opciones(): FormArray<OptionGroup> {
    return this.preguntaActual().controls.options;
  }

  /** La letra visible de la fila n-ésima: `A`, `B`, `C`… */
  protected letra(indice: number): string {
    return letraDe(indice);
  }

  /** ¿Es esta fila la que el servidor corregirá como correcta? */
  protected esCorrecta(indice: number): boolean {
    return this.preguntaActual().controls.correctIndex.value === indice;
  }

  /** Marca la correcta. Es un control de selección ÚNICA porque el contrato tiene una sola
   * `correct_key` por pregunta: con casillas se podrían marcar dos y el guardado fallaría. */
  protected marcarCorrecta(indice: number): void {
    this.preguntaActual().controls.correctIndex.setValue(indice);
  }

  protected addOption(): void {
    this.opciones.push(newOptionGroup(this.fb));
  }

  /**
   * Quita una fila de opción, conservando la marca de la correcta.
   *
   * Si se quita una fila ANTERIOR a la marcada, el índice tiene que bajar con ella; si se
   * quita la marcada, la marca se posa en la primera que queda. Sin esto, borrar la opción A
   * dejaría marcada como correcta la que era B, que ahora es otra respuesta.
   */
  protected removeOption(indice: number): void {
    if (this.opciones.length <= MIN_OPCIONES) {
      return;
    }
    const marcada = this.preguntaActual().controls.correctIndex.value;
    this.opciones.removeAt(indice);
    const nuevoTotal = this.opciones.length;
    const nuevaMarcada =
      indice === marcada
        ? Math.min(marcada, nuevoTotal - 1)
        : marcada > indice
          ? marcada - 1
          : marcada;
    this.preguntaActual().controls.correctIndex.setValue(
      Math.max(0, Math.min(nuevaMarcada, nuevoTotal - 1)),
    );
  }

  // ── navegación entre preguntas ───────────────

  protected irAAnterior(): void {
    this.paso.set(Math.max(0, this.paso() - 1));
  }

  protected irASiguiente(): void {
    // No se valida al avanzar: el autor puede dejar una pregunta a medias y volver. La
    // validación es del GUARDADO, y allí se salta a la pregunta que falla.
    this.paso.set(Math.min(this.questions.length - 1, this.paso() + 1));
  }

  /** El nombre accesible del marcador de correcta, que incluye la letra de la fila. */
  protected nombreDeCorrecta(indice: number): string {
    return `Opción ${this.letra(indice)} correcta`;
  }

  /** Identificador único del radio: solo se dibuja la pregunta del paso, pero el índice la
   * separa del resto si alguna vez se dibujaran dos. */
  protected idDeCorrecta(indice: number): string {
    return `fc-quiz-correcta-${this.paso()}-${indice}`;
  }

  /** Error visible de un campo: se muestra al tocarlo o al intentar guardar. */
  private errorDe(control: AbstractControl | null, mensaje: string): string {
    if (control === null || !control.invalid) {
      return '';
    }
    return control.touched || this.intentoGuardar() ? mensaje : '';
  }

  protected errorDeEnunciado(): string {
    return this.errorDe(this.preguntaActual().controls.prompt, 'Escribe el enunciado de la pregunta.');
  }

  protected errorDeOpcion(indice: number): string {
    return this.errorDe(this.opciones.at(indice).controls.text, 'Escribe el texto de la opción.');
  }

  protected errorDePeso(): string {
    return this.errorDe(
      this.preguntaActual().controls.weight,
      'El peso es un decimal positivo, por ejemplo 1 o 0.5.',
    );
  }

  protected errorDeTituloCuestionario(): string {
    return this.errorDe(this.quizForm.controls.title, 'El cuestionario necesita un título.');
  }

  /**
   * ¿Faltan opciones para corregir esta pregunta? Se mira la LISTA aunque el botón de quitar
   * esté deshabilitado en el mínimo: un cambio de modelo no debe poder saltarse la regla del
   * servidor sin que la pantalla lo diga.
   */
  protected faltanOpciones(): boolean {
    return this.opciones.length < MIN_OPCIONES;
  }

  /** La acción principal del formulario, según el modo. */
  protected guardar(): void {
    if (this.version() === null) {
      this.onCreateArticle();
      return;
    }
    this.onSaveBody();
  }

  /** El contorno salta al encabezado n-ésimo del lienzo. */
  protected irAEncabezado(posicion: number): void {
    this.editorRef()?.irAEncabezado(posicion);
  }

  /** Modo crear: crea el artículo con su versión 1 (FR-007). */
  protected onCreateArticle(): void {
    if (this.articleForm.invalid || this.articleSaveState() === 'saving') {
      this.articleForm.markAllAsTouched();
      return;
    }
    this.articleSaveState.set('saving');
    this.errorMessage.set(null);

    this.api.createArticle(this.articleForm.getRawValue()).subscribe({
      next: (version) => {
        this.articleSaveState.set('saved');
        this.version.set(version);
        // El artículo ya existe: desde aquí el editor puede subir imágenes, porque ya hay
        // un artículo al que pertenecen (`article_images.article_id`). El cuerpo NO se copia
        // a ningún sitio: el formulario que lo contenía es el mismo que sigue abierto.
        this.articleId.set(version.article_id);
        this.sinGuardar.set(false);
      },
      error: (err: unknown) => {
        this.articleSaveState.set('idle');
        this.errorMessage.set(err instanceof EditorialError ? err.message : 'No pudimos crear el artículo.');
      },
    });
  }

  /** Modo editar: guarda el cuerpo del borrador propio (FR-007). */
  protected onSaveBody(): void {
    const v = this.version();
    // En edición solo importa el cuerpo: título y categoría no viajan en el PATCH y pueden
    // estar vacíos sin que eso invalide el guardado.
    const cuerpo = this.articleForm.controls.body_doc;
    if (cuerpo.invalid || v === null || this.articleSaveState() === 'saving') {
      cuerpo.markAsTouched();
      return;
    }
    this.articleSaveState.set('saving');
    this.errorMessage.set(null);

    // Se envía SOLO el documento: el servidor deriva de él el texto plano de `body`, y
    // mandar los dos dejaría dos versiones del mismo cuerpo que podrían contradecirse.
    this.api.updateDraft(v.version_id, { body_doc: this.articleForm.getRawValue().body_doc }).subscribe({
      next: (version) => {
        this.articleSaveState.set('saved');
        this.version.set(version);
        this.sinGuardar.set(false);
      },
      error: (err: unknown) => {
        this.articleSaveState.set('idle');
        this.errorMessage.set(err instanceof EditorialError ? err.message : 'No pudimos guardar los cambios.');
      },
    });
  }

  /**
   * Crea o reemplaza completo el cuestionario del artículo (FR-009, T162).
   *
   * Si el formulario no está completo NO se envía y se explica por qué: se marcan todos los
   * campos (también los de las preguntas que no se están viendo), se salta al primer paso
   * con algo que falta y se deja el aviso junto a la acción. Un botón deshabilitado sin
   * motivo aparente no dice cuál de las cinco preguntas está a medias.
   */
  protected onSaveQuiz(): void {
    const artId = this.articleId();
    this.quizErrorMessage.set(null);
    if (artId === null || this.quizSaveState() === 'saving') {
      return;
    }
    if (this.quizForm.invalid) {
      this.intentoGuardar.set(true);
      this.quizForm.markAllAsTouched();
      this.quizValidationMessage.set(this.primerProblemaDelCuestionario());
      return;
    }
    this.quizSaveState.set('saving');
    this.quizValidationMessage.set(null);

    const raw = this.quizForm.getRawValue();
    const body = {
      article_id: artId,
      title: raw.title.trim(),
      pass_threshold: raw.passThreshold,
      questions_to_serve: Number(raw.questionsToServe),
      questions: raw.questions.map((q) => {
        // La clave de la opción es su POSICIÓN (`a`, `b`, `c`…): se calcula al serializar y
        // no se guarda en el formulario, donde añadir o quitar filas la dejaría apuntando a
        // una respuesta que ya no está.
        const options: Record<string, string> = {};
        q.options.forEach((opcion, indice) => {
          options[claveDe(indice)] = opcion.text.trim();
        });
        return {
          prompt: q.prompt.trim(),
          options,
          correct_key: claveDe(q.correctIndex),
          weight: q.weight,
        };
      }),
    };

    const existing = this.quiz();
    const call = existing === null ? this.api.createQuiz(body) : this.api.updateQuiz(existing.quiz_id, body);
    call.subscribe({
      next: (quiz) => {
        this.quizSaveState.set('saved');
        this.quiz.set(quiz);
        this.intentoGuardar.set(false);
        // El valor efectivo lo decide el servidor —el Gateway resuelve 0 al defecto de
        // FR-037—, así que reflejar su respuesta evita que el formulario muestre algo
        // distinto de lo que quedó guardado.
        this.quizForm.patchValue({ questionsToServe: String(quiz.questions_to_serve) });
      },
      error: (err: unknown) => {
        this.quizSaveState.set('idle');
        // El error del servidor se queda EN EL BLOQUE del cuestionario, no en el aviso
        // global de la pantalla: el guardado del artículo no falló, y un banner a mitad de
        // página dejaría el motivo lejos del formulario que hay que corregir.
        this.quizErrorMessage.set(
          err instanceof EditorialError ? err.message : 'No pudimos guardar el cuestionario.',
        );
      },
    });
  }

  /**
   * El primer motivo por el que el cuestionario no se puede guardar, en el orden en que se
   * lee la pantalla. Devuelve también el paso al que hay que saltar cuando lo que falla está
   * dentro de una pregunta.
   */
  private primerProblemaDelCuestionario(): string {
    if (this.quizForm.controls.title.invalid) {
      this.paso.set(0);
      return 'Falta el título del cuestionario.';
    }
    if (this.quizForm.controls.passThreshold.invalid || this.quizForm.controls.questionsToServe.invalid) {
      return 'Revisa el umbral de aprobación y las preguntas por intento.';
    }
    const indice = this.questions.controls.findIndex((pregunta) => pregunta.invalid);
    if (indice === -1) {
      return 'Revisa los datos del cuestionario.';
    }
    this.paso.set(indice);
    const pregunta = this.questions.at(indice);
    if (pregunta.controls.prompt.invalid) {
      return `La pregunta ${indice + 1} no tiene enunciado.`;
    }
    if (pregunta.controls.options.invalid) {
      return `La pregunta ${indice + 1} necesita al menos ${MIN_OPCIONES} opciones.`;
    }
    if (pregunta.controls.weight.invalid) {
      return `La pregunta ${indice + 1} tiene un peso que no es un decimal válido.`;
    }
    return `La pregunta ${indice + 1} está incompleta: revisa las opciones marcadas.`;
  }

  // ── portada del artículo (FR-067) ─────────────────────────────────────────────

  /**
   * Sube la imagen elegida y la fija como portada.
   *
   * Son dos pasos porque el contrato tiene dos: `POST …/images` guarda los BYTES y devuelve
   * su SHA-256, y `PUT …/cover` apunta el artículo a ese identificador. Intentar hacerlo en
   * uno solo obligaría a cambiar el contrato de la subida, que ya está en uso para el cuerpo.
   */
  protected onPortadaElegida(evento: Event): void {
    this.portadaError.set(null);
    const entrada = evento.target as HTMLInputElement;
    const archivo = entrada.files?.[0];
    // Se limpia el campo en cuanto se lee el archivo: sin esto, elegir el MISMO archivo dos
    // veces no dispara `change` y la segunda vez no pasaría nada.
    entrada.value = '';
    if (archivo === undefined) {
      return;
    }
    const problema = imageFileProblem(archivo);
    if (problema !== null) {
      this.portadaError.set(problema);
      return;
    }
    const artId = this.articleId();
    if (artId === null) {
      this.portadaError.set('Crea el borrador antes de elegir la portada.');
      return;
    }

    this.portadaSubiendo.set(true);
    this.api.uploadImage(artId, archivo).subscribe({
      next: (imagen) => this.fijarPortada(artId, imagen.image_id),
      error: (err: unknown) => {
        this.portadaSubiendo.set(false);
        this.portadaError.set(
          err instanceof EditorialError
            ? err.message
            : 'No pudimos subir la imagen. Se admiten PNG, JPEG y WebP de hasta 2 MB.',
        );
      },
    });
  }

  /** Vacía la portada: el contrato dice que un `image_id` vacío la quita. */
  protected quitarPortada(): void {
    const artId = this.articleId();
    if (artId === null) {
      return;
    }
    this.fijarPortada(artId, '');
  }

  private fijarPortada(artId: string, imageId: string): void {
    this.portadaSubiendo.set(true);
    this.portadaError.set(null);
    this.api.setCover(artId, imageId).subscribe({
      next: () => {
        this.portadaSubiendo.set(false);
        this.portadaId.set(imageId === '' ? null : imageId);
        this.portadaRota.set(false);
      },
      error: (err: unknown) => {
        this.portadaSubiendo.set(false);
        this.portadaError.set(
          err instanceof EditorialError ? err.message : 'No pudimos fijar la portada del artículo.',
        );
      },
    });
  }

  /** La miniatura no cargó: se vuelve al hueco, no se deja un `<img>` roto. */
  protected onPortadaRota(): void {
    this.portadaRota.set(true);
  }

  /** `borrador → en_revision` (FR-008). */
  protected onSubmitForReview(): void {
    const v = this.version();
    if (v === null || this.submitState() === 'saving') {
      return;
    }
    this.submitState.set('saving');
    this.errorMessage.set(null);

    this.api.submitForReview(v.version_id).subscribe({
      next: () => {
        this.submitState.set('saved');
        this.version.set({ ...v, state: 'en_revision' });
      },
      error: (err: unknown) => {
        this.submitState.set('idle');
        this.errorMessage.set(err instanceof EditorialError ? err.message : 'No pudimos enviar a revisión.');
      },
    });
  }
}
