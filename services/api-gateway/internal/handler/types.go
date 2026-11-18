// DTO del borde REST y utilidades de transporte del API Gateway.
//
// Principio IX regla 3 — «DTO ≠ tipo de dominio ≠ tipo de fila». Aquí solo hay lo
// primero. El Gateway no tiene dominio ni base de datos (plan.md N-01), así que estos
// structs se convierten directamente a mensajes proto en `mapping.go`.
//
// **Principio VIII, y es la razón de ser de este archivo**: todo monto, tasa,
// porcentaje o calificación se declara `string` y NUNCA `float64` ni un número JSON.
// El `json.Marshal` de un `float64` produce `1500000` o `1.5e+21` según el valor, y un
// consumidor JavaScript que lo lea con `JSON.parse` obtiene un `number` IEEE-754 que ya
// perdió centavos. La `string` decimal canónica (`^-?\d+(\.\d+)?$`, research D-10)
// atraviesa el borde sin que ningún parser la toque.
package handler

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
)

// ── errores del borde ───────────────────────────────────────────────────────

// ErrorBody es el cuerpo de error del contrato (`components.schemas.Error`).
type ErrorBody struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

// errBadRequest y errUnauthorized marcan fallos detectados en el propio borde,
// antes de llegar a ningún servicio interno.
var (
	errBadRequest   = errors.New("handler: petición inválida")
	errUnauthorized = errors.New("handler: no autenticado")
	// Centinelas de las subidas de archivos (T129). Existen para poder responder 413 y 415,
	// que son los estados que HTTP define para «el cuerpo no cabe» y «el tipo no lo atiendo»;
	// devolver 400 para los dos dejaría al cliente sin saber cuál de las dos cosas arreglar.
	errImageTooLarge    = errors.New("handler: archivo demasiado grande")
	errUnsupportedMedia = errors.New("handler: tipo de archivo no admitido")
)

// ArticleImage ≡ respuesta de `POST /editorial/articles/{articleId}/images` (FR-064).
//
// `ByteSize` viaja como número y no como cadena —al contrario que en el proto, donde es
// `string`— porque aquí es el tamaño de un archivo que acaba de pasar por el tope de 2 MB:
// cabe de sobra en un entero de JavaScript y convertirlo a cadena solo obligaría al cliente a
// analizarlo. La regla de «decimales como cadena» (Principio VIII) es para cifras con escala,
// no para un conteo de bytes acotado.
type ArticleImage struct {
	ImageID   string `json:"image_id"`
	ArticleID string `json:"article_id"`
	MimeType  string `json:"mime_type"`
	ByteSize  int64  `json:"byte_size"`
	Width     int32  `json:"width"`
	Height    int32  `json:"height"`
}

// ── DTO de identidad ────────────────────────────────────────────────────────

// RegisterRequest ≡ `POST /auth/register`.
type RegisterRequest struct {
	Email       string `json:"email"`
	Password    string `json:"password"`
	DisplayName string `json:"display_name"`
}

// VerifyEmailRequest ≡ `POST /auth/verify-email`.
type VerifyEmailRequest struct {
	UserID            string `json:"user_id"`
	VerificationToken string `json:"verification_token"`
}

// ── DTO de OAuth2 (Principio VII) ───────────────────────────────────────────

// AuthorizeRequest ≡ `POST /oauth/authorize`.
//
// El endpoint de autorización es JSON y no una redirección de navegador. La desviación
// respecto de RFC 6749 §3.1 es forzada por la arquitectura y conviene tenerla escrita:
// el Principio II reserva TODA la superficie REST al Gateway, el Servidor de
// Autenticación solo habla gRPC, y por tanto no existe ningún componente que pueda
// servir la página de login del flujo estándar. La SPA es cliente de primera parte y
// recoge las credenciales ella misma.
//
// Consecuencia que hay que asumir: la contraseña pasa por el cliente, que es
// justamente lo que Authorization Code evita cuando el cliente es de terceros. PKCE
// sigue aportando —liga el código a la instancia concreta que lo pidió, de modo que
// interceptarlo no basta para canjearlo—, pero no sustituye a la separación de
// credenciales. Ver la nota de T055 en `tasks.md`.
type AuthorizeRequest struct {
	Email               string   `json:"email"`
	Password            string   `json:"password"`
	ClientID            string   `json:"client_id"`
	RedirectURI         string   `json:"redirect_uri"`
	CodeChallenge       string   `json:"code_challenge"`
	CodeChallengeMethod string   `json:"code_challenge_method"`
	Scopes              []string `json:"scopes"`
}

// AuthorizeResponse devuelve el authorization_code de un solo uso.
type AuthorizeResponse struct {
	Code        string `json:"code"`
	RedirectURI string `json:"redirect_uri"`
}

// TokenRequest ≡ `POST /oauth/token`, con los dos grants que el borde admite.
//
// Un único struct para los dos grants —y no dos endpoints— porque así lo define
// RFC 6749 §4.1.3 y §6: `grant_type` discrimina, y los campos que no aplican se
// ignoran. Cuál es obligatorio en cada caso lo comprueba el handler.
type TokenRequest struct {
	GrantType    string `json:"grant_type"`
	Code         string `json:"code,omitempty"`
	CodeVerifier string `json:"code_verifier,omitempty"`
	ClientID     string `json:"client_id,omitempty"`
	RedirectURI  string `json:"redirect_uri,omitempty"`
	RefreshToken string `json:"refresh_token,omitempty"`
}

// TokenResponse ≡ la respuesta de `POST /oauth/token` (RFC 6749 §5.1).
//
// `ExpiresIn` es el ÚNICO número de todo el borde que se serializa como número JSON, y
// se puede porque son segundos enteros y no una cantidad de dinero: el Principio VIII
// habla de montos, tasas y calificaciones. Los nombres de campo son los del RFC y no los
// del proto para que cualquier librería OAuth2 estándar los entienda sin adaptador.
type TokenResponse struct {
	AccessToken  string `json:"access_token"`
	RefreshToken string `json:"refresh_token,omitempty"`
	TokenType    string `json:"token_type"`
	ExpiresIn    int32  `json:"expires_in"`
}

// SagaAccepted es la respuesta de un flujo asíncrono: el handle con el que consultar
// el estado.
type SagaAccepted struct {
	SagaID string `json:"saga_id"`
}

// ── DTO de aprendizaje ──────────────────────────────────────────────────────

// Article ≡ `components.schemas.Article`.
//
// `QuizIDs` no está en el OpenAPI original (se añadió aquí junto con el mapeo
// en `articleToDTO`): sin él, la SPA no tiene forma de enlazar «leer artículo»
// con «iniciar su cuestionario» (FR-011 → FR-012, escenario 2 de `spec.md`) —
// `learning.proto` ya lo expone (`Article.quiz_ids`), solo faltaba cruzar el borde.
//
// `CategoryID` (FR-034) tampoco estaba: es la referencia al catálogo de
// categorías. `Category` (el nombre visible) se conserva para no romper a los
// consumidores actuales.
type Article struct {
	ArticleID  string `json:"article_id"`
	Title      string `json:"title"`
	Category   string `json:"category"`
	CategoryID string `json:"category_id,omitempty"`
	Body       string `json:"body"`
	// BodyDoc es el documento de bloques de la versión publicada (FR-063), serializado
	// como JSON — la misma forma en que lo transporta el proto. Va como `json.RawMessage`
	// y no como `string` para que el JSON de salida lleve el documento COMO documento y
	// no como una cadena escapada: el lector quiere un árbol, no un texto que tenga que
	// volver a analizar.
	BodyDoc          json.RawMessage `json:"body_doc,omitempty"`
	CurrentVersionNo int32           `json:"current_version_no"`
	QuizIDs          []string        `json:"quiz_ids"`
	// CoverImageID es la portada del catálogo: el `article_images.id`, que ES el SHA-256
	// del contenido y se sirve con `GET /media/images/{imageId}`. Va vacío cuando el
	// artículo no tiene portada, y por eso lleva `omitempty`: el campo ausente y la cadena
	// vacía significan lo mismo en REST, y no inventamos un `""` en cada artículo del
	// catálogo para decir «no hay miniatura».
	CoverImageID string `json:"cover_image_id,omitempty"`
}

// Quiz ≡ `GET /quizzes/{quizId}` (FR-009). `PassThreshold` es `string` decimal
// (Principio VIII): es el umbral de aprobación, no un entero de conteo.
type Quiz struct {
	QuizID        string `json:"quiz_id"`
	ArticleID     string `json:"article_id"`
	Title         string `json:"title"`
	PassThreshold string `json:"pass_threshold"`
	// QuestionsToServe (FR-037) es cuántas preguntas sortea cada intento. Se expone
	// también en la LECTURA para que el editor pueda precargarlo al reabrir un
	// cuestionario; sin él, guardar desde el editor lo reiniciaría al defecto.
	QuestionsToServe int32      `json:"questions_to_serve"`
	Questions        []Question `json:"questions"`
}

// Question ≡ una pregunta de `Quiz`. `Weight` es `string` decimal por la misma
// razón que `PassThreshold`; no lleva la opción correcta — calificar es de
// Aprendizaje, no del borde.
type Question struct {
	QuestionID string   `json:"question_id"`
	Prompt     string   `json:"prompt"`
	Options    []Option `json:"options"`
	Weight     string   `json:"weight"`
}

// Option ≡ una alternativa de respuesta. `Key` es lo que viaja de vuelta en
// `SubmitAttemptRequest.Answers` (question_id → option_key); `Text` es lo único
// que se muestra.
type Option struct {
	Key  string `json:"key"`
	Text string `json:"text"`
}

// EditorialQuiz ≡ `GET /editorial/articles/{articleId}/quiz`: el cuestionario tal como
// lo ve quien lo EDITA (FR-009).
//
// Lleva `correct_key` y por eso es un tipo propio, no un `Quiz` con un campo opcional:
// el `Quiz` de lectura del alumno no puede expresar una respuesta correcta, y así no hay
// nada que filtrar al responder.
type EditorialQuiz struct {
	QuizID        string `json:"quiz_id"`
	ArticleID     string `json:"article_id"`
	Title         string `json:"title"`
	PassThreshold string `json:"pass_threshold"`
	// QuestionsToServe (FR-037) se expone para que el editor precargue el valor al
	// reabrir: sin él, guardar desde la pantalla lo reiniciaría al defecto.
	QuestionsToServe int32               `json:"questions_to_serve"`
	Questions        []EditorialQuestion `json:"questions"`
}

// EditorialQuestion ≡ una pregunta de `EditorialQuiz`, con `CorrectKey`: la clave de la
// opción correcta dentro de `Options`.
type EditorialQuestion struct {
	Prompt     string   `json:"prompt"`
	Options    []Option `json:"options"`
	CorrectKey string   `json:"correct_key"`
	Weight     string   `json:"weight"`
}

// QuizGradeResult ≡ `components.schemas.QuizGradeResult`.
//
// `Score` es `string` porque es una calificación (`NUMERIC(6,2)` en la base). Es el
// caso más fácil de estropear de todo el borde: un `float64` aquí compilaría, pasaría
// las pruebas con `85.5` y perdería precisión con `85.55`.
type QuizGradeResult struct {
	AttemptID   string `json:"attempt_id"`
	AttemptNo   int32  `json:"attempt_no"`
	Score       string `json:"score"`
	Passed      bool   `json:"passed"`
	PointsAfter int32  `json:"points_after"`
}

// ── DTO editoriales ─────────────────────────────────────────────────────────

// CreateDraftRequest ≡ `POST /editorial/articles` (FR-007).
//
// No lleva `editor_id`: el autor sale del token verificado. Si viniera en el cuerpo,
// cualquier editor podría crear un borrador a nombre de otro y `created_by` dejaría de
// ser confiable — y con él, el invariante `approved_by ≠ created_by` de FR-008.
//
// `CategoryID` (FR-034) es la referencia al catálogo que exige Aprendizaje para un
// artículo nuevo. `Category` (el nombre libre) se conserva aceptado para no romper a
// los clientes de 001 mientras migran, pero Aprendizaje lo IGNORA: la categoría vive
// en el catálogo y se referencia por id (ver `learning.proto`).
type CreateDraftRequest struct {
	Title      string `json:"title"`
	Category   string `json:"category"`
	CategoryID string `json:"category_id,omitempty"`
	Body       string `json:"body"`
	// BodyDoc: documento de bloques de la versión nueva (FR-063). Se acepta como objeto
	// JSON y viaja al proto como la cadena que este declara; ver `bodyDocJSON`.
	BodyDoc json.RawMessage `json:"body_doc,omitempty"`
}

// SetArticleCoverRequest ≡ `PUT /editorial/articles/{articleId}/cover`.
//
// `ImageID` vacío QUITA la portada — es una asignación completa, no un parcheo — y el
// identificador del artículo NO viaja aquí: sale de la ruta, que es donde está el recurso.
// Quién puede llamarlo lo decide `routes.go` (editor o coordinador editorial, el mismo rol
// que la subida de imágenes); el Gateway no comprueba nada más del cuerpo.
type SetArticleCoverRequest struct {
	ImageID string `json:"image_id"`
}

// ArticleVersion ≡ la respuesta de creación de borrador y cada fila del historial
// (FR-013, T157–T161).
type ArticleVersion struct {
	VersionID   string `json:"version_id"`
	ArticleID   string `json:"article_id"`
	VersionNo   int32  `json:"version_no"`
	State       string `json:"state"`
	CreatedBy   string `json:"created_by"`
	ApprovedBy  string `json:"approved_by,omitempty"`
	CreatedAt   string `json:"created_at"`
	PublishedAt string `json:"published_at,omitempty"`
	Body        string `json:"body,omitempty"`
	// BodyDoc: documento de bloques de esa versión (FR-063), con la misma decisión de
	// forma que en `Article`.
	BodyDoc json.RawMessage `json:"body_doc,omitempty"`
	// CoverImageID es la portada del ARTÍCULO —el mismo valor que el campo homónimo de
	// `Article`— y viaja aquí porque estas son las respuestas con las que el editor abre e
	// inspecciona una versión, mientras que `Article` es la proyección PUBLICADA. Va vacío
	// cuando el artículo no tiene portada, y el `omitempty` lo deja fuera del JSON en ese
	// caso: el campo ausente y la cadena vacía significan lo mismo en REST.
	CoverImageID string `json:"cover_image_id,omitempty"`
}

// UpdateDraftRequest ≡ `PATCH /editorial/versions/{versionId}` (FR-007).
//
// No lleva `editor_id` por el mismo motivo que `CreateDraftRequest`: sale del token.
type UpdateDraftRequest struct {
	Body string `json:"body"`
	// BodyDoc: documento de bloques del borrador (FR-063, T131). Cuando llega, manda
	// sobre `body`: Aprendizaje deriva el texto de él (el texto no puede representar
	// encabezados, listas ni imágenes, así que no puede ser la fuente de verdad).
	BodyDoc json.RawMessage `json:"body_doc,omitempty"`
}

// UpsertQuizRequest ≡ `POST /editorial/quizzes` y `PUT /editorial/quizzes/{quizId}`
// (FR-009, T162). `ArticleID` solo se usa al CREAR (`PUT` ignora el que llegue, porque
// el cuestionario ya tiene el suyo); ver `editorial.go::UpsertQuiz`.
//
// `QuestionsToServe` (FR-037) es cuántas preguntas se sirven por intento; 0 significa
// «no lo enviaron» y el handler lo resuelve al defecto de 5.
type UpsertQuizRequest struct {
	ArticleID        string          `json:"article_id,omitempty"`
	Title            string          `json:"title"`
	PassThreshold    string          `json:"pass_threshold"`
	QuestionsToServe int32           `json:"questions_to_serve,omitempty"`
	Questions        []QuestionInput `json:"questions"`
}

// QuestionInput ≡ una pregunta de `UpsertQuizRequest`. Lleva la clave correcta —al
// contrario que `Question`, la de LECTURA— porque quien la manda es quien la escribió;
// nunca sale por `GetQuiz` (ver la cabecera de `quizzes.repository.ts` en Aprendizaje).
type QuestionInput struct {
	Prompt     string            `json:"prompt"`
	Options    map[string]string `json:"options"`
	CorrectKey string            `json:"correct_key"`
	Weight     string            `json:"weight"`
}

// OpAck es el acuse de una operación de comando sin recurso que devolver.
type OpAck struct {
	Success bool   `json:"success"`
	Code    string `json:"code,omitempty"`
	Message string `json:"message,omitempty"`
}

// ── DTO de categorías (feature 002, US1) ────────────────────────────────────

// Category ≡ categoría del catálogo editorial (FR-032…FR-035). `Slug` es el
// identificador legible que NO se edita (reutilizar el de una categoría
// desactivada rompería rutas históricas); `Active` solo es falso para las
// desactivadas, que únicamente lista la pantalla de administración.
type Category struct {
	CategoryID  string `json:"category_id"`
	Name        string `json:"name"`
	Slug        string `json:"slug"`
	Description string `json:"description,omitempty"`
	Position    int32  `json:"position"`
	Active      bool   `json:"active"`
}

// CategoryCatalog envuelve la lista de categorías. No va paginada: el catálogo es
// corto (ordenable a mano) y el contrato la devuelve entera.
type CategoryCatalog struct {
	Categories []Category `json:"categories"`
}

// CategoryInput ≡ cuerpo de `POST /admin/categories` y `PATCH
// /admin/categories/{categoryId}`.
//
// No lleva `actor_id`: el administrador sale del token verificado (ver
// `admin.go`). `slug` vacío se deriva del nombre y NO se puede editar después, por
// eso solo está en el alta. En la edición, `position` no está en el cuerpo con
// puntero: un `0` se interpreta como «deja el orden intacto» (así lo define
// Aprendizaje), así que el administrador siempre reenvía nombre y descripción tal
// como están — no hay un tercer estado de «no lo toques» que transmitir.
type CategoryInput struct {
	Name        string `json:"name"`
	Slug        string `json:"slug,omitempty"`
	Description string `json:"description,omitempty"`
	Position    int32  `json:"position"`
}

// Indicator es una vigencia de indicador financiero (FR-055, T107).
//
// `value` es una CADENA decimal y no un número JSON: es la misma decisión que ya llevan
// los montos y las tasas del contrato (Principio VIII / D-10). Un `json.Number` o un
// `float64` en el borde empezaría a redondear en la primera operación que se hiciera con
// él, y el valor del UVT es exactamente el dato que la plataforma existe para no
// redondear.
type Indicator struct {
	IndicatorID  string `json:"indicator_id"`
	Name         string `json:"name"`
	Value        string `json:"value"`
	ValidFrom    string `json:"valid_from"`
	ValidTo      string `json:"valid_to"` // vacío ⇒ SIN fecha de fin; ver el mapeo del Simulador
	RegisteredBy string `json:"registered_by"`
}

// IndicatorInput ≡ cuerpo de `POST /admin/indicators` y `PUT /admin/indicators/{indicatorId}`.
//
// No lleva `actor_id`: sale de las marcas del token (FR-060). Tampoco `indicator_id`,
// que va en la RUTA para la corrección: el identificador de una vigencia no es un dato
// que se elija al crearla.
type IndicatorInput struct {
	Name      string `json:"name"`
	Value     string `json:"value"`
	ValidFrom string `json:"valid_from"`
	ValidTo   string `json:"valid_to"`
}

// IndicatorConflict es el `409` de FR-059 — dos vigencias del mismo indicador que se pisan.
//
// Lleva las vigencias que ya existen para ese nombre porque el mensaje del servicio no
// cruza la frontera gRPC (política de `httpFromGRPC`) y sin ellas el administrador leería
// «conflicto con el estado actual» sin saber cuál de las dos cifras sobra.
type IndicatorConflict struct {
	Code     string      `json:"code"`
	Message  string      `json:"message"`
	Existing []Indicator `json:"existing"`
}

// CurrentIndicators son los valores vigentes hoy y los nombres sin vigencia (FR-062).
//
// Las dos listas viajan juntas: quien las usa es el ejecutor de una calculadora, que
// necesita saber qué valor rige y si lo que la fórmula referencia está al día antes de
// dejar ejecutar.
type CurrentIndicators struct {
	Indicators   []Indicator `json:"indicators"`
	MissingNames []string    `json:"missing_names"`
}

// CalendarStatus es el estado del procedimiento anual (FR-061): lo que se quedó sin
// vigencia y lo que está por vencer dentro de la ventana de aviso.
type CalendarStatus struct {
	MissingNames []string            `json:"missing_names"`
	Expiring     []ExpiringIndicator `json:"expiring"`
}

// ExpiringIndicator es una vigencia próxima a terminar.
type ExpiringIndicator struct {
	Name          string `json:"name"`
	ValidTo       string `json:"valid_to"`
	DaysRemaining int32  `json:"days_remaining"`
}

// CategoryConflict es el `409` de desactivar una categoría con artículos
// publicados (FR-035). Lleva `published_count` para que el mensaje al
// administrador diga CUÁNTOS, no solo que no se puede.
type CategoryConflict struct {
	Code           string `json:"code"`
	Message        string `json:"message"`
	PublishedCount int    `json:"published_count"`
}

// ── DTO de aprendizaje (envío de cuestionario) ──────────────────────────────

// SubmitAttemptRequest ≡ `POST /quizzes/{quizId}/attempts`.
//
// `Answers` es `map[string]string` (pregunta → opción elegida) tal como lo declara el
// contrato gRPC. El Gateway no las interpreta: qué opción es correcta y cuánto pesa
// cada pregunta es dominio de Aprendizaje.
//
// `SessionID` es OBLIGATORIO (FR-040/FR-042): la calificación solo acepta respuestas
// contra la sesión emitida por `POST /quizzes/{quizId}/session`.
type SubmitAttemptRequest struct {
	SessionID string            `json:"session_id"`
	Answers   map[string]string `json:"answers"`
}

// QuizSession ≡ `POST /quizzes/{quizId}/session` (FR-038). Las preguntas ya vienen
// servidas y barajadas; ninguna lleva la clave correcta (la misma garantía que `Quiz`).
type QuizSession struct {
	SessionID     string     `json:"session_id"`
	QuizID        string     `json:"quiz_id"`
	Title         string     `json:"title"`
	PassThreshold string     `json:"pass_threshold"`
	ExpiresAt     string     `json:"expires_at"`
	Questions     []Question `json:"questions"`
}

// ── DTO de simuladores ──────────────────────────────────────────────────────

// SimulationRequest ≡ `POST /simulators/{calcType}/run`.
//
// `Inputs` es `map[string]string`, no `map[string]float64`: son montos, tasas y plazos
// que van al Simulador tal cual. El Gateway no los interpreta ni los valida más allá de
// su presencia — el dueño de esas reglas es el Simulador (Principio VIII + IX).
type SimulationRequest struct {
	Currency string            `json:"currency"`
	Inputs   map[string]string `json:"inputs"`
}

// SimulationResult ≡ `components.schemas.SimulationResult`.
type SimulationResult struct {
	SimulationID string            `json:"simulation_id"`
	Result       map[string]string `json:"result"`

	// Procedencia de la ejecución (FR-050, FR-058). La promete el delta REST para
	// `/calculators/{id}/run` —«resultados como `string` decimal, más `calculator_version` e
	// `indicators_used`»— y faltaba: el historial la llevaba y la respuesta de la ejecución no,
	// así que la única ejecución que no podía explicarse era la que se acababa de lanzar.
	//
	// `calculator_version` va SIN `omitempty` y `indicators_used` SIEMPRE como objeto, por el
	// mismo criterio que en el historial: un campo ausente y un campo vacío significan cosas
	// distintas, y el que recorre la procedencia no debería tener que adivinarlo.
	CalculatorVersion int32             `json:"calculator_version"`
	IndicatorsUsed    map[string]string `json:"indicators_used"`
}

// SimulationHistoryEntry ≡ un elemento de `GET /simulators/history` (FR-022).
//
// `CalcType` sale como el nombre en minúsculas de la ruta (`ahorro`, `credito`, …) y no
// como el entero del enum: el número es un detalle del transporte gRPC, y publicarlo
// obligaría al cliente a mantener su propia tabla de equivalencias que se desincroniza
// en cuanto el enum crezca.
type SimulationHistoryEntry struct {
	SimulationID string            `json:"simulation_id"`
	CalcType     string            `json:"calc_type"`
	Currency     string            `json:"currency"`
	Inputs       map[string]string `json:"inputs"`
	Result       map[string]string `json:"result"`
	CreatedAt    string            `json:"created_at"`

	// Procedencia de la simulación (FR-050, FR-058, T110). Los tres campos salen
	// SIEMPRE (vacíos si no hay dato) y no se omiten: el historial es lo que hace
	// reproducible un resultado, y una fila sin `calculator_version` no es una fila con
	// menos campos, es una fila que no se puede explicar.
	//
	// `calculator_id` y `calculator_version` dicen CON QUÉ se calculó: la definición
	// cambia con el tiempo y una simulación de hace un año se explicaría con la fórmula
	// de hoy si no se citara la versión.
	CalculatorID      string `json:"calculator_id"`
	CalculatorVersion int32  `json:"calculator_version"`
	// `indicators_used` son los valores de indicador que se USARON, resueltos el día de
	// la ejecución. Viajan como cadena decimal (Principio VIII) y son lo que permite
	// reconstruir el cálculo aunque el UVT haya cambiado desde entonces.
	IndicatorsUsed map[string]string `json:"indicators_used"`
}

// ── DTO del constructor de calculadoras (FR-043…FR-046) ─────────────────────

// Calculator ≡ `components.schemas.Calculator`.
//
// La definición viaja ENTERA y no como un resumen: el constructor visual reabre una
// calculadora para editarla, y eso exige las expresiones tal como las escribió su autor
// —`expression`, no el AST—. Devolver una versión «normalizada» obligaría al editor a
// reconstruir el texto, que es justo lo que D-15 prohíbe.
type Calculator struct {
	CalculatorID    string        `json:"calculator_id"`
	OwnerID         string        `json:"owner_id,omitempty"`
	Name            string        `json:"name"`
	Description     string        `json:"description"`
	IsBuiltin       bool          `json:"is_builtin"`
	State           string        `json:"state"`
	ApprovedBy      string        `json:"approved_by,omitempty"`
	RejectionReason string        `json:"rejection_reason,omitempty"`
	Version         int32         `json:"version"`
	Definition      CalculatorDef `json:"definition"`
	IndicatorsUsed  []string      `json:"indicators_used"`
}

// CalculatorApproval ≡ `POST /editorial/calculators/{id}/approve` (FR-053).
//
// Lleva la VERSIÓN publicada y no solo un «ok»: el autor puede haber escrito versiones nuevas
// mientras la propuesta esperaba, y la interfaz tiene que poder decir cuál de ellas quedó en el
// catálogo. Es el dato que distingue «se aprobó lo que revisé» de «se aprobó otra cosa».
type CalculatorApproval struct {
	CalculatorID string `json:"calculator_id"`
	Version      int32  `json:"version"`
}

// CalculatorRejection ≡ cuerpo de `POST /editorial/calculators/{id}/reject` (FR-054).
//
// Solo el motivo, y es obligatorio: el motivo es lo que el autor necesita para corregir, y un
// rechazo sin él lo deja sin saber qué cambiar.
type CalculatorRejection struct {
	Reason string `json:"reason"`
}

// stateEnRevision es el estado que filtra la bandeja de curaduría.
//
// Es una constante y no el literal «en_revision» repetido porque el valor es del CHECK de la
// columna del Simulador: escribirlo dos veces es como se llega a una bandeja que filtra por un
// estado que ya no existe y devuelve vacío sin decir nada.
const stateEnRevision = "en_revision"

// CalculatorDef ≡ la definición tal como la edita el constructor.
type CalculatorDef struct {
	Inputs      []CalculatorInput  `json:"inputs"`
	Validations []CalculatorRule   `json:"validations"`
	Outputs     []CalculatorResult `json:"outputs"`
}

// CalculatorInput ≡ una entrada declarada (FR-044).
//
// `type` es el nombre del tipo (`monto`, `tasa`, `entero`) y no el entero del enum: el
// número es un detalle del transporte gRPC, y publicarlo obligaría al cliente a mantener
// su propia tabla de equivalencias que se desincroniza en cuanto el enum crezca. Es la
// misma razón por la que `SimulationHistoryEntry.CalcType` sale como nombre.
//
// Las cotas y el valor por defecto son `string` decimal (Principio VIII). La cadena vacía
// significa «sin cota», que es distinto de cero: un mínimo de `0` prohíbe los negativos y
// la ausencia de mínimo no prohíbe nada.
type CalculatorInput struct {
	Key          string `json:"key"`
	Label        string `json:"label"`
	Type         string `json:"type"`
	Unit         string `json:"unit"`
	MinValue     string `json:"min_value,omitempty"`
	MaxValue     string `json:"max_value,omitempty"`
	DefaultValue string `json:"default_value,omitempty"`
	Required     bool   `json:"required"`
}

// CalculatorRule ≡ una regla de dominio del autor, con su mensaje.
type CalculatorRule struct {
	Expression string `json:"expression"`
	Message    string `json:"message"`
}

// CalculatorResult ≡ una salida calculada.
type CalculatorResult struct {
	Key        string `json:"key"`
	Label      string `json:"label"`
	Expression string `json:"expression"`
	Scale      int32  `json:"scale"`
	When       string `json:"when,omitempty"`
}

// CalculatorWriteRequest ≡ el cuerpo de `POST /calculators` y `PUT /calculators/{id}`.
type CalculatorWriteRequest struct {
	Name        string        `json:"name"`
	Description string        `json:"description"`
	Definition  CalculatorDef `json:"definition"`
}

// DefinitionReport ≡ la respuesta de `POST /calculators/validate`.
//
// Devuelve los problemas TODOS y no el primero: es lo que alimenta el aviso en vivo del
// constructor, y un autor con una errata en cada una de seis salidas no debería
// descubrirlas guardando seis veces. Es la misma promesa que hace `Draft::parse` en el
// Simulador, y este DTO es su forma en el borde.
type DefinitionReport struct {
	Valid  bool              `json:"valid"`
	Errors []DefinitionIssue `json:"errors"`
}

// DefinitionIssue ≡ un problema concreto, con la ubicación que lo señala (FR-046).
//
// `location` es lo que permite al constructor resaltar el campo exacto —`outputs[1].expression`—
// en vez de mostrar un mensaje suelto sobre la definición entera. Los tres campos salen del
// `DefinitionError` del contrato sin reinterpretarlos: el `code` es un vocabulario cerrado que
// el cliente ya conoce, y traducirlo aquí lo obligaría a mantener dos.
type DefinitionIssue struct {
	Location string `json:"location"`
	Code     string `json:"code"`
	Message  string `json:"message"`
}

// DefinitionRejected ≡ el cuerpo del 422 de `POST`/`PUT /calculators`.
//
// `code` y `message` están además de `errors[]` porque un cliente que solo sepa mostrar un
// mensaje tiene que poder hacerlo sin entender el vocabulario de los códigos, y porque el
// `ErrorBody` del resto del borde lleva esos dos campos: así el 422 no es un formato aparte.
type DefinitionRejected struct {
	Code    string            `json:"code"`
	Message string            `json:"message"`
	Errors  []DefinitionIssue `json:"errors"`
}

// ── DTO de perfil ───────────────────────────────────────────────────────────

// Profile ≡ `GET /me/profile`.
type Profile struct {
	UserID        string            `json:"user_id"`
	Email         string            `json:"email"`
	DisplayName   string            `json:"display_name"`
	EmailVerified bool              `json:"email_verified"`
	AccountStatus string            `json:"account_status"`
	Preferences   map[string]string `json:"preferences"`
	Roles         []string          `json:"roles"`
}

// UpdateProfileRequest ≡ `PATCH /me/profile`.
//
// Los campos son PUNTEROS porque un PATCH tiene tres estados por campo y no dos:
// ausente («no lo toques»), presente con valor y presente vacío. Con `string` a secas,
// los dos primeros son indistinguibles —ambos llegan como `""`— y actualizar solo las
// preferencias borraría el nombre para mostrar.
//
// LIMITACIÓN DEL CONTRATO, y hay que conocerla: `users.v1.UpdateProfileRequest` no
// tiene máscara de campos, así que lo único que el Gateway puede transmitir es «vacío».
// La convención que queda establecida —y que el Servicio de Usuarios debe respetar al
// implementarse (US1)— es «campo vacío ⇒ no cambiar». El efecto práctico es que el
// nombre para mostrar no se puede vaciar por esta ruta, lo cual es correcto: es
// obligatorio.
type UpdateProfileRequest struct {
	DisplayName *string            `json:"display_name,omitempty"`
	Preferences *map[string]string `json:"preferences,omitempty"`
}

// Progress ≡ `components.schemas.Progress`.
type Progress struct {
	UserID string `json:"user_id"`
	Points int32  `json:"points"`
}

// ActivityReport ≡ `GET /me/report` (FR-018).
type ActivityReport struct {
	UserID           string `json:"user_id"`
	Points           int32  `json:"points"`
	ArticlesViewed   int64  `json:"articles_viewed"`
	QuizzesAttempted int64  `json:"quizzes_attempted"`
	SimulationsRun   int64  `json:"simulations_run"`
}

// InAppNotification ≡ `components.schemas.InAppNotification` más `payload`.
//
// Ver `inAppToDTO` en `mapping.go` para por qué se añade el payload y por qué se
// reemite como JSON anidado en lugar de como cadena.
type InAppNotification struct {
	ID        string          `json:"id"`
	Type      string          `json:"type"`
	ReadState string          `json:"read_state"`
	CreatedAt string          `json:"created_at"`
	Payload   json.RawMessage `json:"payload,omitempty"`
}

// Page envuelve un listado paginado con su token de continuación.
type Page[T any] struct {
	Items         []T    `json:"items"`
	NextPageToken string `json:"next_page_token,omitempty"`
	TotalSize     int64  `json:"total_size"`
}

// ── DTO de contraseña y derechos Ley 1581 ───────────────────────────────────

// ChangePasswordRequest ≡ `PATCH /me/password` (FR-005).
//
// Exige la contraseña ACTUAL: quien llama ya está autenticado, así que la
// prueba de identidad apropiada para un cambio voluntario es la contraseña
// vigente, no un token de un solo uso (ese es el restablecimiento por correo,
// que no tiene ruta propia todavía — ver `auth.proto::ChangePasswordRequest`).
type ChangePasswordRequest struct {
	CurrentPassword string `json:"current_password"`
	NewPassword     string `json:"new_password"`
}

// QuizAttempt ≡ un elemento del historial de cuestionarios dentro de
// `GET /me/data` (FR-029). `Score` es `string` decimal, igual que en
// `QuizGradeResult` (Principio VIII).
type QuizAttempt struct {
	AttemptID string `json:"attempt_id"`
	AttemptNo int32  `json:"attempt_no"`
	Score     string `json:"score"`
	CreatedAt string `json:"created_at"`
}

// PersonalData ≡ `GET /me/data`: la vista de consulta completa del titular
// que exige el derecho de acceso de la Ley 1581 (FR-029).
//
// Combina cuatro fuentes con una sola llamada al borde para que el ejercicio
// del derecho no obligue al usuario a visitar cuatro pantallas distintas —
// perfil y progreso (Usuarios), cuestionarios (Aprendizaje) y simulaciones
// (Simulador) — cada una obtenida por gRPC y nunca por lectura cruzada de base
// de datos (Principio III).
type PersonalData struct {
	Profile      Profile                      `json:"profile"`
	Progress     Progress                     `json:"progress"`
	QuizAttempts Page[QuizAttempt]            `json:"quiz_attempts"`
	Simulations  Page[SimulationHistoryEntry] `json:"simulations"`
}

// ── serialización ───────────────────────────────────────────────────────────

// writeJSON escribe una respuesta JSON con su código.
//
// Fija el `Content-Type` ANTES de escribir el cuerpo: `net/http` lo deduce del primer
// `Write` si no está puesto, y para un JSON acierta por casualidad —hasta que el cuerpo
// empieza por un carácter que hace que la detección elija `text/plain`.
func writeJSON(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	if body == nil {
		return
	}
	if err := json.NewEncoder(w).Encode(body); err != nil {
		// La cabecera y el código ya salieron, así que no se puede cambiar la
		// respuesta. Lo único útil es no fingir que fue bien: el error se propaga por
		// el log del middleware, que aún tiene el contexto de la petición.
		_ = err
	}
}

// decodeJSON lee el cuerpo en `dst` rechazando lo que no encaje.
//
// `DisallowUnknownFields` es deliberado: un campo que el cliente cree estar enviando y
// el servidor ignora en silencio es un fallo que se descubre en producción («guardé mis
// preferencias y no se guardaron»). Rechazarlo lo convierte en un 400 inmediato y
// legible.
func decodeJSON(w http.ResponseWriter, r *http.Request, dst any) error {
	// Tope de tamaño ANTES de decodificar. Sin él, `json.Decoder` leería en memoria
	// todo lo que el cliente quisiera enviar: un cuerpo de un gigabyte contra una ruta
	// pública sin autenticar tumba la réplica sin necesidad de credenciales.
	r.Body = http.MaxBytesReader(w, r.Body, maxRequestBodyBytes)

	dec := json.NewDecoder(r.Body)
	dec.DisallowUnknownFields()
	if err := dec.Decode(dst); err != nil {
		return fmt.Errorf("%w: cuerpo JSON ilegible: %w", errBadRequest, err)
	}

	// Un segundo valor JSON en el mismo cuerpo se rechaza. `{"a":1}{"b":2}` decodifica
	// el primero y descarta el resto en silencio, que es una forma sutil de que el
	// cliente crea haber enviado algo que el servidor nunca vio.
	if dec.More() {
		return fmt.Errorf("%w: el cuerpo contiene más de un valor JSON", errBadRequest)
	}
	return nil
}

// maxRequestBodyBytes acota el cuerpo de cualquier petición del borde.
//
// 1 MiB es holgado para el mayor cuerpo real del contrato —un borrador de artículo— y
// suficientemente pequeño para que no sirva de vector de agotamiento.
const maxRequestBodyBytes int64 = 1 << 20

// noStore prohíbe cachear la respuesta (RFC 6749 §5.1).
//
// Obligatorio en las respuestas de token: sin él, un proxy intermedio o el propio
// navegador pueden guardar en disco un `access_token` y servirlo después a otra
// petición o a otro usuario del mismo equipo.
func noStore(w http.ResponseWriter) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Pragma", "no-cache")
}
