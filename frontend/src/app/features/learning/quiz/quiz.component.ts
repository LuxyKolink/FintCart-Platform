import { HttpErrorResponse } from '@angular/common/http';
import {
  Component,
  ElementRef,
  Injector,
  OnInit,
  afterNextRender,
  computed,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { ActivatedRoute } from '@angular/router';

import {
  BannerComponent,
  ButtonComponent,
  ErrorStateComponent,
  LinkButtonComponent,
  ProgressBarComponent,
  SkeletonComponent,
} from '../../../shared/ui';
import { LearningApiService } from '../learning-api.service';
import { Question, QuizGradeResult, QuizSession } from '../learning.types';
import { formatScore as formatScoreText } from '../../../shared/format-decimal';
import { QuizStateService } from './quiz-state.service';

type LoadState = 'loading' | 'ready' | 'error';
type SubmitState = 'idle' | 'submitting' | 'error';

/** Fila del repaso final: enunciado + lo que se contestó (o `null` si nada). */
interface ReviewRow {
  questionId: string;
  prompt: string;
  optionText: string | null;
}

@Component({
  selector: 'fc-quiz',
  standalone: true,
  imports: [
    BannerComponent,
    ButtonComponent,
    ErrorStateComponent,
    LinkButtonComponent,
    ProgressBarComponent,
    SkeletonComponent,
  ],
  templateUrl: './quiz.component.html',
  styleUrl: './quiz.component.css',
})
export class QuizComponent implements OnInit {
  private readonly route = inject(ActivatedRoute);
  private readonly api = inject(LearningApiService);
  private readonly quizState = inject(QuizStateService);

  protected readonly state = signal<LoadState>('loading');
  protected readonly session = signal<QuizSession | null>(null);
  protected readonly answers = signal<Record<string, string>>({});
  protected readonly resumedFromDraft = signal(false);

  protected readonly submitState = signal<SubmitState>('idle');
  /** La sesión venció o ya se consumió (409, FR-042): reintentar no la arregla. */
  protected readonly sessionGone = signal(false);
  protected readonly result = signal<QuizGradeResult | null>(null);

  /**
   * Paso actual: índice (base 0) dentro de `session().questions`.
   *
   * Una pregunta a la vez, y NADA de corrección inmediata: el servidor no envía la
   * clave correcta junto a las opciones —la corrección llega al calificar—, así que
   * cualquier marca de acierto aquí sería inventada. El paso es solo de presentación.
   */
  protected readonly step = signal(0);

  private quizId = '';

  private readonly injector = inject(Injector);
  /** Encabezado de la pregunta visible: destino del foco al cambiar de paso. */
  private readonly promptHeading = viewChild<ElementRef<HTMLElement>>('promptHeading');

  protected readonly questions = computed<Question[]>(() => this.session()?.questions ?? []);
  protected readonly total = computed<number>(() => this.questions().length);

  protected readonly currentQuestion = computed<Question | null>(() => {
    return this.questions()[this.step()] ?? null;
  });

  /**
   * Envoltorio de UN elemento para el `@for` de la plantilla.
   *
   * Parece un rodeo y no lo es: al cambiar de paso, `track question.question_id`
   * destruye el nodo anterior y crea uno nuevo, y eso es lo que hace que `focus()`
   * sobre el encabezado vuelva a anunciarlo. Con un `@if` Angular reutiliza el mismo
   * `<h2>`, el foco nunca sale de él y el lector de pantalla no repite el enunciado.
   */
  protected readonly stepQuestions = computed<Question[]>(() => {
    const question = this.currentQuestion();
    return question === null ? [] : [question];
  });

  protected readonly stepLabel = computed<string>(
    () => `Pregunta ${this.step() + 1} de ${this.total()}`,
  );

  protected readonly answeredCount = computed<number>(() => {
    const answers = this.answers();
    return this.questions().filter((question) => answers[question.question_id] !== undefined)
      .length;
  });

  protected readonly answeredLabel = computed<string>(
    () => `${this.answeredCount()} de ${this.total()} respondidas`,
  );

  protected readonly isFirst = computed<boolean>(() => this.step() === 0);
  protected readonly isLast = computed<boolean>(
    () => this.total() > 0 && this.step() === this.total() - 1,
  );

  /**
   * Repaso final: qué se contestó en cada pregunta, sin revelar aciertos.
   *
   * Se deriva de `answers()` y de las preguntas SERVIDAS por la sesión, nunca del
   * borrador crudo: el borrador puede traer claves de una sesión anterior (ver
   * `resumeDraft`) y el repaso mostraría respuestas que el servidor no conoce.
   */
  protected readonly review = computed<ReviewRow[]>(() =>
    this.questions().map((question) => {
      const chosen = this.answers()[question.question_id];
      const option = question.options.find((candidate) => candidate.key === chosen) ?? null;
      return {
        questionId: question.question_id,
        prompt: question.prompt,
        optionText: option?.text ?? null,
      };
    }),
  );

  protected readonly allAnswered = computed<boolean>(() => {
    const total = this.total();
    return total > 0 && this.answeredCount() === total;
  });

  public ngOnInit(): void {
    this.quizId = this.route.snapshot.paramMap.get('quizId') ?? '';
    this.openSession();
  }

  /**
   * Abre un intento. Desde US2 el cuestionario NO se lee (`GetQuiz`) sino que se abre
   * una SESIÓN: el servidor sortea las preguntas y baraja las opciones, así que la
   * pantalla solo puede pintar lo que esa sesión sirvió.
   */
  private openSession(): void {
    this.state.set('loading');
    this.api.startQuizSession(this.quizId).subscribe({
      next: (session) => {
        this.session.set(session);
        this.step.set(0);
        this.resumeDraft(session);
        this.resumeStep(session);
        this.state.set('ready');
      },
      error: () => this.state.set('error'),
    });
  }

  /**
   * Reanuda el borrador local (001 Edge Case) acotándolo a lo que esta sesión sirvió.
   *
   * El filtro NO es cosmético: como cada sesión sortea un subconjunto distinto, un
   * borrador guardado contra una sesión anterior puede referirse a preguntas que esta
   * no sirvió, y enviarlas haría que el servidor rechazara el intento entero (FR-040).
   * Se conservan las respuestas que sí coinciden; las demás se descartan en silencio.
   */
  private resumeDraft(session: QuizSession): void {
    const draft = this.quizState.loadDraft(this.quizId);
    if (draft === null) {
      return;
    }
    const served = new Set(session.questions.map((question) => question.question_id));
    const applicable = Object.fromEntries(
      Object.entries(draft).filter(([questionId]) => served.has(questionId)),
    );
    if (Object.keys(applicable).length > 0) {
      this.answers.set(applicable);
      this.resumedFromDraft.set(true);
    }
  }

  /**
   * Reabre el cuestionario en la primera pregunta SIN responder.
   *
   * Es lo único que justifica tocar el borrador, y no hace falta tocarlo: el paso se
   * deriva de `answers()`. Si el borrador ya lo tenía todo contestado, se abre en el
   * último paso para que el usuario vea el repaso y pueda enviar.
   */
  private resumeStep(session: QuizSession): void {
    const firstUnanswered = session.questions.findIndex(
      (question) => this.answers()[question.question_id] === undefined,
    );
    this.step.set(
      firstUnanswered >= 0 ? firstUnanswered : Math.max(0, session.questions.length - 1),
    );
  }

  protected setAnswer(questionId: string, optionKey: string): void {
    const next = { ...this.answers(), [questionId]: optionKey };
    this.answers.set(next);
    this.quizState.saveDraft(this.quizId, next);
    // Elegir NO avanza ni envía (requisito explícito): el paso solo cambia con los
    // botones de navegación o desde el repaso.
  }

  /** Letra de la ficha (A, B, C…). Es un ancla visual, no revela nada de la opción. */
  protected optionLetter(index: number): string {
    return String.fromCharCode('A'.charCodeAt(0) + index);
  }

  protected goTo(index: number): void {
    const total = this.total();
    if (total === 0) {
      return;
    }
    const target = Math.min(Math.max(index, 0), total - 1);
    if (target === this.step()) {
      return;
    }
    this.step.set(target);
    this.focusPrompt();
  }

  protected goPrev(): void {
    this.goTo(this.step() - 1);
  }

  protected goNext(): void {
    this.goTo(this.step() + 1);
  }

  /**
   * Lleva el foco al encabezado de la pregunta recién mostrada.
   *
   * Se llama SOLO al navegar, nunca al cargar: robar el foco al abrir la pantalla deja
   * al usuario sin saber dónde está ni qué hay más arriba. `afterNextRender` espera a
   * que el `@for` haya sustituido el `<h2>` —enfocar el nodo viejo anunciaría la
   * pregunta anterior— y el `tabindex="-1"` del encabezado lo hace enfocable sin
   * añadir una parada de tabulación.
   */
  private focusPrompt(): void {
    afterNextRender(() => this.promptHeading()?.nativeElement.focus(), { injector: this.injector });
  }

  /**
   * Empieza de nuevo: abre una sesión NUEVA en vez de reusar la actual.
   *
   * Reusarla no serviría de nada —el sorteo ya está fijado y, si la sesión venció o se
   * consumió, seguiría siéndolo—, y descartar el borrador es coherente con que las
   * preguntas van a ser otras.
   */
  protected restart(): void {
    this.answers.set({});
    this.step.set(0);
    this.resumedFromDraft.set(false);
    this.sessionGone.set(false);
    this.submitState.set('idle');
    // El resultado se limpia aquí y no solo antes de pintarlo: sin esto, «Reintentar»
    // en la pantalla de calificación abriría un intento nuevo por debajo de un
    // resultado viejo, que seguiría siendo lo primero que el usuario ve (FR-104).
    this.result.set(null);
    this.quizState.clearDraft(this.quizId);
    this.openSession();
  }

  /** La pantalla de error ofrece reintentar; el intento anterior nunca se registró. */
  protected retry(): void {
    this.openSession();
  }

  /**
   * La calificación se presenta con el ayudante compartido de `features/learning/`:
   * mantiene la escala decimal y NUNCA la trunca (Principio VIII, N-15).
   */
  protected formatScore(score: string): string {
    return formatScoreText(score);
  }

  protected onSubmit(): void {
    const session = this.session();
    if (session === null || !this.allAnswered() || this.submitState() === 'submitting') {
      return;
    }
    this.submitState.set('submitting');
    this.sessionGone.set(false);

    this.api
      .submitQuizAttempt(this.quizId, { session_id: session.session_id, answers: this.answers() })
      .subscribe({
        next: (gradeResult) => {
          this.submitState.set('idle');
          this.result.set(gradeResult);
          // Solo ahora hay un intento registrado en el servidor: el borrador local deja
          // de tener sentido y limpiarlo evita ofrecer "reanudar" un cuestionario ya
          // calificado.
          this.quizState.clearDraft(this.quizId);
        },
        error: (err: unknown) => {
          // 409 = la sesión venció o ya se consumió (FR-042). No es un fallo de red:
          // conservar el borrador y ofrecer "reintentar" condenaría al usuario a un
          // bucle, porque ese `session_id` ya no califica nunca.
          if (err instanceof HttpErrorResponse && err.status === 409) {
            this.sessionGone.set(true);
            this.submitState.set('idle');
            return;
          }
          // La conexión pudo caerse a mitad del envío (Edge Cases, spec.md): el borrador
          // se conserva a propósito para poder reintentar sin perder las respuestas.
          this.submitState.set('error');
        },
      });
  }
}
