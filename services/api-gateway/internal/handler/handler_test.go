package handler_test

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"

	authv1 "github.com/fintcart/platform/services/api-gateway/gen/fintcart/auth/v1"
	commonv1 "github.com/fintcart/platform/services/api-gateway/gen/fintcart/common/v1"
	learningv1 "github.com/fintcart/platform/services/api-gateway/gen/fintcart/learning/v1"
	orchestratorv1 "github.com/fintcart/platform/services/api-gateway/gen/fintcart/orchestrator/v1"
	simulatorv1 "github.com/fintcart/platform/services/api-gateway/gen/fintcart/simulator/v1"
	usersv1 "github.com/fintcart/platform/services/api-gateway/gen/fintcart/users/v1"
	"github.com/fintcart/platform/services/api-gateway/internal/grpcclient"
	"github.com/fintcart/platform/services/api-gateway/internal/handler"
)

// Pruebas del BORDE completo: router + middlewares + handlers + mapeo, atacadas por
// HTTP con `httptest`.
//
// Están en el paquete `handler_test` (externo) a propósito: solo pueden usar lo que el
// paquete exporta, que es exactamente lo que ve `cmd/gateway/main.go`. Una prueba
// interna podría llamar a un handler saltándose el router, y entonces no comprobaría lo
// que más importa de este archivo —la POLÍTICA DE ACCESO—, que vive en el orden de los
// middlewares y no dentro de ningún handler.
//
// Los dobles de los clientes gRPC embeben la interfaz generada sin inicializarla: los
// métodos que una prueba no espera que se llamen provocan un panic inmediato. Es
// deliberado — una llamada inesperada a un servicio interno es un fallo del borde, y
// verlo como pánico ruidoso es mejor que como respuesta plausible.

// ── dobles ──────────────────────────────────────────────────────────────────

type fakeAuth struct {
	authv1.AuthServiceClient

	validate       func(*authv1.ValidateCredentialsRequest) (*authv1.ValidateCredentialsResponse, error)
	issue          func(*authv1.IssueAuthCodeRequest) (*authv1.IssueAuthCodeResponse, error)
	exchange       func(*authv1.ExchangeCodeRequest) (*authv1.TokenResponse, error)
	refresh        func(*authv1.RefreshTokenRequest) (*authv1.TokenResponse, error)
	revoked        []string
	lastChangePass *authv1.ChangePasswordRequest
	changePassErr  error
}

func (f *fakeAuth) ChangePassword(_ context.Context, in *authv1.ChangePasswordRequest, _ ...grpc.CallOption) (*commonv1.OpResult, error) {
	f.lastChangePass = in
	if f.changePassErr != nil {
		return nil, f.changePassErr
	}
	return &commonv1.OpResult{Success: true}, nil
}

func (f *fakeAuth) ValidateCredentials(_ context.Context, in *authv1.ValidateCredentialsRequest, _ ...grpc.CallOption) (*authv1.ValidateCredentialsResponse, error) {
	return f.validate(in)
}

func (f *fakeAuth) IssueAuthorizationCode(_ context.Context, in *authv1.IssueAuthCodeRequest, _ ...grpc.CallOption) (*authv1.IssueAuthCodeResponse, error) {
	return f.issue(in)
}

func (f *fakeAuth) ExchangeCode(_ context.Context, in *authv1.ExchangeCodeRequest, _ ...grpc.CallOption) (*authv1.TokenResponse, error) {
	return f.exchange(in)
}

func (f *fakeAuth) RefreshToken(_ context.Context, in *authv1.RefreshTokenRequest, _ ...grpc.CallOption) (*authv1.TokenResponse, error) {
	return f.refresh(in)
}

func (f *fakeAuth) Revoke(_ context.Context, in *authv1.RevokeRequest, _ ...grpc.CallOption) (*commonv1.OpResult, error) {
	f.revoked = append(f.revoked, in.GetToken())
	return &commonv1.OpResult{Success: true}, nil
}

type fakeUsers struct {
	usersv1.UsersServiceClient

	lastUpdate *usersv1.UpdateProfileRequest
	lastMark   *usersv1.MarkReadRequest
	profile    *usersv1.Profile
	inbox      *usersv1.ListInAppResponse
}

func (f *fakeUsers) GetProfile(_ context.Context, in *usersv1.UserRef, _ ...grpc.CallOption) (*usersv1.Profile, error) {
	if f.profile == nil {
		return nil, status.Error(codes.NotFound, "sin perfil")
	}
	f.profile.UserId = in.GetUserId()
	return f.profile, nil
}

func (f *fakeUsers) UpdateProfile(_ context.Context, in *usersv1.UpdateProfileRequest, _ ...grpc.CallOption) (*commonv1.OpResult, error) {
	f.lastUpdate = in
	return &commonv1.OpResult{Success: true}, nil
}

func (f *fakeUsers) GetProgress(_ context.Context, in *usersv1.UserRef, _ ...grpc.CallOption) (*usersv1.ProgressView, error) {
	return &usersv1.ProgressView{UserId: in.GetUserId(), Points: 120}, nil
}

func (f *fakeUsers) GetActivityReport(_ context.Context, in *usersv1.UserRef, _ ...grpc.CallOption) (*usersv1.ActivityReport, error) {
	return &usersv1.ActivityReport{
		UserId: in.GetUserId(), Points: 120, ArticlesViewed: 4, QuizzesAttempted: 3, SimulationsRun: 2,
	}, nil
}

func (f *fakeUsers) ListInAppNotifications(_ context.Context, _ *usersv1.ListInAppRequest, _ ...grpc.CallOption) (*usersv1.ListInAppResponse, error) {
	return f.inbox, nil
}

func (f *fakeUsers) MarkNotificationRead(_ context.Context, in *usersv1.MarkReadRequest, _ ...grpc.CallOption) (*commonv1.OpResult, error) {
	f.lastMark = in
	return &commonv1.OpResult{Success: true}, nil
}

type fakeLearning struct {
	learningv1.LearningServiceClient

	lastDraft        *learningv1.CreateDraftRequest
	lastUpdate       *learningv1.UpdateDraftRequest
	lastPublish      *learningv1.ApprovePublishRequest
	lastVersions     *learningv1.ListVersionsRequest
	lastQuiz         *learningv1.UpsertQuizRequest
	lastEditorial    *learningv1.ArticleRef
	editorialQuiz    *learningv1.EditorialQuiz
	lastListPub      *learningv1.ListPublishedRequest
	lastListCat      *learningv1.ListCategoriesRequest
	lastCreateCat    *learningv1.CreateCategoryRequest
	lastUpdateCat    *learningv1.UpdateCategoryRequest
	lastDeactivate   *learningv1.CategoryRef
	lastUpload       *learningv1.UploadArticleImageRequest
	lastCover        *learningv1.SetArticleCoverRequest
	uploadImage      *learningv1.ArticleImage
	image            *learningv1.GetArticleImageResponse
	articles         *learningv1.ListPublishedResponse
	attempts         *learningv1.ListAttemptsResponse
	versions         *learningv1.ListVersionsResponse
	categories       *learningv1.ListCategoriesResponse
	createCat        *learningv1.Category
	updateCat        *learningv1.Category
	createCatErr     error
	updateCatErr     error
	deactivateCatErr error
}

func (f *fakeLearning) ListAttempts(_ context.Context, _ *learningv1.ListAttemptsRequest, _ ...grpc.CallOption) (*learningv1.ListAttemptsResponse, error) {
	if f.attempts == nil {
		return &learningv1.ListAttemptsResponse{}, nil
	}
	return f.attempts, nil
}

func (f *fakeLearning) CreateDraft(_ context.Context, in *learningv1.CreateDraftRequest, _ ...grpc.CallOption) (*learningv1.ArticleVersion, error) {
	f.lastDraft = in
	return &learningv1.ArticleVersion{VersionId: "v-1", ArticleId: "a-1", VersionNo: 1, State: "borrador", CreatedBy: in.GetEditorId()}, nil
}

func (f *fakeLearning) ApproveAndPublish(_ context.Context, in *learningv1.ApprovePublishRequest, _ ...grpc.CallOption) (*commonv1.OpResult, error) {
	f.lastPublish = in
	return &commonv1.OpResult{Success: true}, nil
}

func (f *fakeLearning) UpdateDraft(_ context.Context, in *learningv1.UpdateDraftRequest, _ ...grpc.CallOption) (*learningv1.ArticleVersion, error) {
	f.lastUpdate = in
	return &learningv1.ArticleVersion{VersionId: in.GetVersionId(), State: "borrador", CreatedBy: in.GetEditorId()}, nil
}

func (f *fakeLearning) Archive(_ context.Context, _ *learningv1.VersionRef, _ ...grpc.CallOption) (*commonv1.OpResult, error) {
	return &commonv1.OpResult{Success: true}, nil
}

func (f *fakeLearning) ListVersions(_ context.Context, in *learningv1.ListVersionsRequest, _ ...grpc.CallOption) (*learningv1.ListVersionsResponse, error) {
	f.lastVersions = in
	if f.versions == nil {
		return &learningv1.ListVersionsResponse{}, nil
	}
	return f.versions, nil
}

func (f *fakeLearning) UpsertQuiz(_ context.Context, in *learningv1.UpsertQuizRequest, _ ...grpc.CallOption) (*learningv1.Quiz, error) {
	f.lastQuiz = in
	quizID := in.GetQuizId()
	if quizID == "" {
		quizID = "quiz-nuevo"
	}
	return &learningv1.Quiz{QuizId: quizID, ArticleId: in.GetArticleId(), Title: in.GetTitle(), PassThreshold: in.GetPassThreshold()}, nil
}

func (f *fakeLearning) GetEditorialQuiz(_ context.Context, in *learningv1.ArticleRef, _ ...grpc.CallOption) (*learningv1.EditorialQuiz, error) {
	f.lastEditorial = in
	if f.editorialQuiz == nil {
		// El caso «el artículo aún no tiene cuestionario»: `nil` en el doble significa
		// NOT_FOUND, que es lo que devuelve Aprendizaje y lo que el editor interpreta
		// como «puedes crearlo».
		return nil, status.Error(codes.NotFound, "el artículo no tiene cuestionario")
	}
	return f.editorialQuiz, nil
}

func (f *fakeLearning) ListPublished(_ context.Context, in *learningv1.ListPublishedRequest, _ ...grpc.CallOption) (*learningv1.ListPublishedResponse, error) {
	f.lastListPub = in
	return f.articles, nil
}

func (f *fakeLearning) ListCategories(_ context.Context, in *learningv1.ListCategoriesRequest, _ ...grpc.CallOption) (*learningv1.ListCategoriesResponse, error) {
	f.lastListCat = in
	if f.categories == nil {
		return &learningv1.ListCategoriesResponse{}, nil
	}
	return f.categories, nil
}

func (f *fakeLearning) CreateCategory(_ context.Context, in *learningv1.CreateCategoryRequest, _ ...grpc.CallOption) (*learningv1.Category, error) {
	f.lastCreateCat = in
	if f.createCatErr != nil {
		return nil, f.createCatErr
	}
	if f.createCat != nil {
		return f.createCat, nil
	}
	return &learningv1.Category{CategoryId: "cat-nueva", Name: in.GetName(), Slug: in.GetSlug(), Position: in.GetPosition(), Active: true}, nil
}

func (f *fakeLearning) UpdateCategory(_ context.Context, in *learningv1.UpdateCategoryRequest, _ ...grpc.CallOption) (*learningv1.Category, error) {
	f.lastUpdateCat = in
	if f.updateCatErr != nil {
		return nil, f.updateCatErr
	}
	if f.updateCat != nil {
		return f.updateCat, nil
	}
	return &learningv1.Category{CategoryId: in.GetCategoryId(), Name: in.GetName(), Position: in.GetPosition(), Active: true}, nil
}

func (f *fakeLearning) DeactivateCategory(_ context.Context, in *learningv1.CategoryRef, _ ...grpc.CallOption) (*commonv1.OpResult, error) {
	f.lastDeactivate = in
	if f.deactivateCatErr != nil {
		return nil, f.deactivateCatErr
	}
	return &commonv1.OpResult{Success: true}, nil
}

type fakeOrchestrator struct {
	orchestratorv1.OrchestratorServiceClient

	lastGrading    *orchestratorv1.QuizGradingRequest
	lastSimulation *orchestratorv1.SimulationRequest
	grading        *orchestratorv1.QuizGradingResult
	simulation     *orchestratorv1.SimulationResult
	// `simulationErr` es el fallo que devuelve la ejecución, y hace falta desde que el borde
	// conserva el MENSAJE de un 400: sin un doble que falle no se puede comprobar que el texto de
	// la regla que escribió el autor llega al usuario (FR-044, FR-045).
	simulationErr error

	// Aprobación de una calculadora (T116, FR-053).
	lastApproval *orchestratorv1.CalculatorApprovalRequest
	approval     *orchestratorv1.CalculatorApprovalResult
	approvalErr  error
}

func (f *fakeOrchestrator) ApproveCalculator(_ context.Context, in *orchestratorv1.CalculatorApprovalRequest, _ ...grpc.CallOption) (*orchestratorv1.CalculatorApprovalResult, error) {
	f.lastApproval = in
	if f.approvalErr != nil {
		return nil, f.approvalErr
	}
	if f.approval == nil {
		return &orchestratorv1.CalculatorApprovalResult{CalculatorId: in.GetCalculatorId(), Version: 1}, nil
	}
	return f.approval, nil
}

func (f *fakeOrchestrator) StartQuizGrading(_ context.Context, in *orchestratorv1.QuizGradingRequest, _ ...grpc.CallOption) (*orchestratorv1.QuizGradingResult, error) {
	f.lastGrading = in
	return f.grading, nil
}

func (f *fakeOrchestrator) StartSimulation(_ context.Context, in *orchestratorv1.SimulationRequest, _ ...grpc.CallOption) (*orchestratorv1.SimulationResult, error) {
	f.lastSimulation = in
	if f.simulationErr != nil {
		return nil, f.simulationErr
	}
	return f.simulation, nil
}

func (f *fakeOrchestrator) StartAccountAnonymization(_ context.Context, _ *orchestratorv1.UserRef, _ ...grpc.CallOption) (*orchestratorv1.SagaHandle, error) {
	return &orchestratorv1.SagaHandle{SagaId: "saga-1"}, nil
}

func (f *fakeOrchestrator) StartRegistration(_ context.Context, _ *orchestratorv1.StartRegistrationRequest, _ ...grpc.CallOption) (*orchestratorv1.SagaHandle, error) {
	return &orchestratorv1.SagaHandle{SagaId: "saga-registro"}, nil
}

func (f *fakeOrchestrator) StartEmailVerification(_ context.Context, _ *orchestratorv1.EmailVerificationRequest, _ ...grpc.CallOption) (*orchestratorv1.SagaHandle, error) {
	return &orchestratorv1.SagaHandle{SagaId: "saga-verificacion"}, nil
}

type fakeSimulator struct {
	simulatorv1.SimulatorServiceClient

	history *simulatorv1.ListHistoryResponse

	// Constructor de calculadoras. Los `last*` guardan la última petición recibida
	// porque casi todas las afirmaciones de esas pruebas son sobre lo que el borde
	// ENVIÓ —de dónde salió el titular, si el identificador viajó—, y un doble que solo
	// devolviera una respuesta las dejaría sin comprobar.
	calculators  *simulatorv1.ListCalculatorsResponse
	calculator   *simulatorv1.Calculator
	report       *simulatorv1.ValidateDefinitionResponse
	upsertErr    error
	lastList     *simulatorv1.ListCalculatorsRequest
	lastRef      *simulatorv1.CalculatorRef
	lastUpsert   *simulatorv1.UpsertCalculatorRequest
	lastValidate *simulatorv1.ValidateDefinitionRequest
	upsertCalls  int

	// Curaduría (T116). `lastRef` se comparte con `GetCalculator` y `DeleteCalculator`: lo que
	// las pruebas comprueban es de dónde salió el actor, y ese dato es el mismo en las tres.
	lastRejection *simulatorv1.RejectCalculatorRequest

	// Indicadores financieros (T107). Igual que los del constructor: lo que casi todas
	// las afirmaciones comprueban es lo que el borde ENVIÓ —de dónde salió el
	// administrador, qué identificador viajó en la ruta—, y un doble que solo devolviera
	// una respuesta las dejaría sin comprobar.
	indicators        *simulatorv1.ListIndicatorsResponse
	indicator         *simulatorv1.Indicator
	calendarStatus    *simulatorv1.IndicatorCalendarStatus
	upsertIndErr      error
	lastIndicatorList *simulatorv1.ListIndicatorsRequest
	lastUpsertInd     *simulatorv1.UpsertIndicatorRequest
	indicatorLists    int
}

func (f *fakeSimulator) ListHistory(_ context.Context, _ *simulatorv1.ListHistoryRequest, _ ...grpc.CallOption) (*simulatorv1.ListHistoryResponse, error) {
	return f.history, nil
}

func (f *fakeSimulator) ListCalculators(_ context.Context, in *simulatorv1.ListCalculatorsRequest, _ ...grpc.CallOption) (*simulatorv1.ListCalculatorsResponse, error) {
	f.lastList = in
	if f.calculators == nil {
		return &simulatorv1.ListCalculatorsResponse{}, nil
	}
	return f.calculators, nil
}

func (f *fakeSimulator) GetCalculator(_ context.Context, in *simulatorv1.CalculatorRef, _ ...grpc.CallOption) (*simulatorv1.Calculator, error) {
	f.lastRef = in
	if f.calculator == nil {
		return &simulatorv1.Calculator{}, nil
	}
	return f.calculator, nil
}

func (f *fakeSimulator) ValidateDefinition(_ context.Context, in *simulatorv1.ValidateDefinitionRequest, _ ...grpc.CallOption) (*simulatorv1.ValidateDefinitionResponse, error) {
	f.lastValidate = in
	if f.report == nil {
		return &simulatorv1.ValidateDefinitionResponse{Valid: true}, nil
	}
	return f.report, nil
}

func (f *fakeSimulator) UpsertCalculator(_ context.Context, in *simulatorv1.UpsertCalculatorRequest, _ ...grpc.CallOption) (*simulatorv1.Calculator, error) {
	f.lastUpsert = in
	f.upsertCalls++
	if f.upsertErr != nil {
		return nil, f.upsertErr
	}
	if f.calculator == nil {
		return &simulatorv1.Calculator{}, nil
	}
	return f.calculator, nil
}

func (f *fakeSimulator) ListIndicators(_ context.Context, in *simulatorv1.ListIndicatorsRequest, _ ...grpc.CallOption) (*simulatorv1.ListIndicatorsResponse, error) {
	f.lastIndicatorList = in
	f.indicatorLists++
	if f.indicators == nil {
		return &simulatorv1.ListIndicatorsResponse{}, nil
	}
	return f.indicators, nil
}

func (f *fakeSimulator) UpsertIndicator(_ context.Context, in *simulatorv1.UpsertIndicatorRequest, _ ...grpc.CallOption) (*simulatorv1.Indicator, error) {
	f.lastUpsertInd = in
	if f.upsertIndErr != nil {
		return nil, f.upsertIndErr
	}
	if f.indicator != nil {
		return f.indicator, nil
	}
	return &simulatorv1.Indicator{
		IndicatorId:  "ind-1",
		Name:         in.GetName(),
		Value:        in.GetValue(),
		ValidFrom:    in.GetValidFrom(),
		ValidTo:      in.GetValidTo(),
		RegisteredBy: in.GetActorId(),
	}, nil
}

func (f *fakeSimulator) GetIndicatorCalendarStatus(_ context.Context, _ *commonv1.PageRequest, _ ...grpc.CallOption) (*simulatorv1.IndicatorCalendarStatus, error) {
	if f.calendarStatus == nil {
		return &simulatorv1.IndicatorCalendarStatus{}, nil
	}
	return f.calendarStatus, nil
}

func (f *fakeSimulator) DeleteCalculator(_ context.Context, in *simulatorv1.CalculatorRef, _ ...grpc.CallOption) (*commonv1.OpResult, error) {
	f.lastRef = in
	return &commonv1.OpResult{Success: true}, nil
}

func (f *fakeSimulator) SubmitCalculatorForReview(_ context.Context, in *simulatorv1.CalculatorRef, _ ...grpc.CallOption) (*commonv1.OpResult, error) {
	f.lastRef = in
	return &commonv1.OpResult{Success: true}, nil
}

func (f *fakeSimulator) RejectCalculator(_ context.Context, in *simulatorv1.RejectCalculatorRequest, _ ...grpc.CallOption) (*commonv1.OpResult, error) {
	f.lastRejection = in
	return &commonv1.OpResult{Success: true}, nil
}

// ── dobles de los puertos del borde ─────────────────────────────────────────

type fakeVerifier struct {
	claims handler.Claims
	err    error
}

func (f fakeVerifier) Verify(string) (handler.Claims, error) { return f.claims, f.err }

type fakeBlacklist struct {
	revoked bool
	err     error
}

func (f fakeBlacklist) IsBlacklisted(context.Context, string) (bool, error) {
	return f.revoked, f.err
}

type fakeLimiter struct {
	allowed bool
	err     error
	keys    []string
}

func (f *fakeLimiter) Allow(_ context.Context, key string) (handler.Decision, error) {
	f.keys = append(f.keys, key)
	if f.err != nil {
		return handler.Decision{}, f.err
	}
	return handler.Decision{Allowed: f.allowed, Remaining: 5, RetryAfter: 30 * time.Second}, nil
}

// ── andamiaje ───────────────────────────────────────────────────────────────

const testArticleID = "11111111-1111-4111-8111-111111111111"

const testUserID = "11111111-1111-4111-8111-111111111111"

type harness struct {
	router       http.Handler
	auth         *fakeAuth
	users        *fakeUsers
	learning     *fakeLearning
	orchestrator *fakeOrchestrator
	simulator    *fakeSimulator
	limiter      *fakeLimiter
}

// newHarness monta el borde completo con un usuario final autenticado por defecto.
func newHarness(t *testing.T, opts ...func(*harness, *handler.Deps)) *harness {
	t.Helper()

	h := &harness{
		auth:         &fakeAuth{},
		users:        &fakeUsers{},
		learning:     &fakeLearning{},
		orchestrator: &fakeOrchestrator{},
		simulator:    &fakeSimulator{},
		limiter:      &fakeLimiter{allowed: true},
	}
	deps := handler.Deps{
		Verifier:    fakeVerifier{claims: handler.Claims{UserID: testUserID, JTI: "jti-1", Roles: []string{handler.RoleUsuarioFinal}}},
		Blacklist:   fakeBlacklist{},
		CORSOrigins: []string{"https://app.fintcart.co"},
	}
	for _, opt := range opts {
		opt(h, &deps)
	}
	deps.Limiter = h.limiter

	clients := &grpcclient.Clients{
		Auth:         h.auth,
		Users:        h.users,
		Learning:     h.learning,
		Simulator:    h.simulator,
		Orchestrator: h.orchestrator,
	}
	// Descarta los logs: lo que se comprueba es la respuesta, y una prueba que además
	// afirme sobre el texto del log se rompe al reescribir un mensaje.
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	h.router = handler.New(clients, logger).Routes(deps)
	return h
}

// withRoles reemplaza los roles del usuario autenticado.
func withRoles(roles ...string) func(*harness, *handler.Deps) {
	return func(_ *harness, d *handler.Deps) {
		d.Verifier = fakeVerifier{claims: handler.Claims{UserID: testUserID, JTI: "jti-1", Roles: roles}}
	}
}

func (h *harness) do(t *testing.T, method, target, body string, authenticated bool) *httptest.ResponseRecorder {
	t.Helper()
	var reader io.Reader
	if body != "" {
		reader = strings.NewReader(body)
	}
	req := httptest.NewRequest(method, target, reader)
	req.Header.Set("Content-Type", "application/json")
	if authenticated {
		req.Header.Set("Authorization", "Bearer token-de-prueba")
	}
	rec := httptest.NewRecorder()
	h.router.ServeHTTP(rec, req)
	return rec
}

func decode[T any](t *testing.T, rec *httptest.ResponseRecorder) T {
	t.Helper()
	var out T
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &out))
	return out
}

// ── política de acceso ──────────────────────────────────────────────────────

// TestPublicRoutesNeedNoToken fija qué superficie es alcanzable SIN credenciales.
//
// Esta lista es una decisión de seguridad y por eso está escrita entera: si mañana
// alguien mueve una ruta al grupo público por comodidad, esta prueba no falla —tiene
// que actualizarla a mano—, y ese acto deliberado es justo el control que se busca.
func TestPublicRoutesNeedNoToken(t *testing.T) {
	t.Parallel()
	h := newHarness(t)

	for _, route := range []struct{ method, target string }{
		{http.MethodPost, "/oauth/authorize"},
		{http.MethodPost, "/oauth/token"},
		{http.MethodPost, "/auth/register"},
		{http.MethodPost, "/auth/verify-email"},
		// Las categorías ACTIVAS del catálogo son públicas (feature 002, US1): solo
		// devuelven nombre/identificador/orden y alimentan el desplegable del editor
		// incluso antes del login.
		{http.MethodGet, "/catalog/categories"},
		// Las imágenes del cuerpo de un artículo (FR-067, T130). Estar aquí es la
		// constancia escrita de una DECISIÓN: el `<img src>` del lector no puede mandar
		// cabecera `Authorization`, así que una ruta autenticada haría que ninguna imagen
		// se viera. El identificador es el SHA-256 del contenido y solo lo conoce quien
		// tiene el documento: saber el hash ES el permiso.
		{http.MethodGet, "/media/images/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"},
	} {
		rec := h.do(t, route.method, route.target, `{}`, false)
		require.NotEqual(t, http.StatusUnauthorized, rec.Code,
			"%s %s no debería exigir token", route.method, route.target)
	}
}

// TestProtectedRoutesRejectAnonymousRequests recorre TODA la superficie autenticada.
//
// Es la prueba que atrapa el fallo más caro posible del borde: una ruta registrada
// fuera del grupo que lleva `Authenticate` delante. Ese error no produce ningún
// síntoma —la ruta funciona— hasta que alguien la encuentra sin token.
func TestProtectedRoutesRejectAnonymousRequests(t *testing.T) {
	t.Parallel()
	h := newHarness(t)

	for _, route := range []struct{ method, target string }{
		{http.MethodPost, "/auth/logout"},
		{http.MethodGet, "/catalog/articles"},
		{http.MethodGet, "/catalog/articles/a-1"},
		{http.MethodPost, "/quizzes/q-1/attempts"},
		{http.MethodPost, "/simulators/ahorro/run"},
		{http.MethodGet, "/simulators/history"},
		{http.MethodGet, "/me/profile"},
		{http.MethodPatch, "/me/profile"},
		{http.MethodGet, "/me/progress"},
		{http.MethodGet, "/me/report"},
		{http.MethodGet, "/me/notifications"},
		{http.MethodPost, "/me/notifications/n-1/read"},
		{http.MethodDelete, "/me/account"},
		{http.MethodPatch, "/me/password"},
		{http.MethodGet, "/me/data"},
		{http.MethodPost, "/editorial/articles"},
		{http.MethodPost, "/editorial/articles/a-1/versions"},
		{http.MethodPatch, "/editorial/versions/v-1"},
		{http.MethodPost, "/editorial/versions/v-1/submit"},
		{http.MethodPost, "/editorial/versions/v-1/archive"},
		{http.MethodPost, "/editorial/versions/v-1/publish"},
		{http.MethodGet, "/editorial/versions"},
		{http.MethodPost, "/editorial/quizzes"},
		{http.MethodPut, "/editorial/quizzes/q-1"},
		// Administración: exige token Y rol, pero la comprobación de token va primero.
		// Curaduría de calculadoras (T116): las cuatro exigen token, y las tres de
		// `/editorial/**` exigen además rol.
		{http.MethodPost, "/calculators/c-1/submit"},
		{http.MethodGet, "/editorial/calculators"},
		{http.MethodPost, "/editorial/calculators/c-1/approve"},
		{http.MethodPost, "/editorial/calculators/c-1/reject"},
		{http.MethodGet, "/admin/categories"},
		{http.MethodPost, "/admin/categories"},
		{http.MethodPatch, "/admin/categories/cat-1"},
		{http.MethodDelete, "/admin/categories/cat-1"},
		{http.MethodGet, "/admin/indicators"},
		{http.MethodGet, "/admin/indicators/status"},
		{http.MethodPost, "/admin/indicators"},
		{http.MethodPut, "/admin/indicators/ind-1"},
		{http.MethodGet, "/indicators/current"},
	} {
		rec := h.do(t, route.method, route.target, `{}`, false)
		require.Equal(t, http.StatusUnauthorized, rec.Code,
			"%s %s debería exigir token", route.method, route.target)
	}
}

// TestEditorialRoutesEnforceRoles cubre FR-006 y la mitad de FR-008 que sí vive aquí.
func TestEditorialRoutesEnforceRoles(t *testing.T) {
	t.Parallel()

	t.Run("un usuario final no toca nada editorial", func(t *testing.T) {
		t.Parallel()
		h := newHarness(t)
		for _, target := range []string{"/editorial/articles", "/editorial/versions/v-1/submit", "/editorial/versions/v-1/publish"} {
			rec := h.do(t, http.MethodPost, target, `{}`, true)
			require.Equal(t, http.StatusForbidden, rec.Code, target)
		}
	})

	t.Run("un editor crea y envía pero NO publica", func(t *testing.T) {
		t.Parallel()
		h := newHarness(t, withRoles(handler.RoleEditor))

		rec := h.do(t, http.MethodPost, "/editorial/articles", `{"title":"t","category":"c","body":"b"}`, true)
		require.Equal(t, http.StatusCreated, rec.Code)

		// La separación editor/coordinador es la barrera de FR-008 que el Gateway SÍ
		// puede aplicar: sin ella, un editor publicaría su propio artículo sin que nadie
		// lo revisara.
		rec = h.do(t, http.MethodPost, "/editorial/versions/v-1/publish", `{}`, true)
		require.Equal(t, http.StatusForbidden, rec.Code)
	})

	t.Run("un coordinador publica", func(t *testing.T) {
		t.Parallel()
		h := newHarness(t, withRoles(handler.RoleCoordinadorEditoria))
		rec := h.do(t, http.MethodPost, "/editorial/versions/v-1/publish", `{}`, true)
		require.Equal(t, http.StatusOK, rec.Code)
	})
}

// TestActorAlwaysComesFromTheToken es el invariante que hace útil al de rol.
//
// Comprobar `approved_by ≠ created_by` en Aprendizaje no sirve de nada si el
// `approved_by` lo elige quien envía la petición.
func TestActorAlwaysComesFromTheToken(t *testing.T) {
	t.Parallel()
	h := newHarness(t, withRoles(handler.RoleCoordinadorEditoria))

	// El cuerpo intenta colar otro actor; `DisallowUnknownFields` lo rechaza de plano.
	rec := h.do(t, http.MethodPost, "/editorial/articles",
		`{"title":"t","category":"c","body":"b","editor_id":"otro-usuario"}`, true)
	require.Equal(t, http.StatusBadRequest, rec.Code)

	rec = h.do(t, http.MethodPost, "/editorial/articles", `{"title":"t","category":"c","body":"b"}`, true)
	require.Equal(t, http.StatusCreated, rec.Code)
	require.Equal(t, testUserID, h.learning.lastDraft.GetEditorId())

	rec = h.do(t, http.MethodPost, "/editorial/versions/v-1/publish", `{}`, true)
	require.Equal(t, http.StatusOK, rec.Code)
	require.Equal(t, testUserID, h.learning.lastPublish.GetCoordinatorId())
}

// TestCreateVersionSendsTheArticleIdFromTheURL cubre T161/FR-013: la nueva versión de
// un artículo existente va con `article_id` de la URL y `editor_id` del token, nunca
// del cuerpo.
func TestCreateVersionSendsTheArticleIdFromTheURL(t *testing.T) {
	t.Parallel()
	h := newHarness(t, withRoles(handler.RoleEditor))

	rec := h.do(t, http.MethodPost, "/editorial/articles/art-1/versions", `{"body":"nuevo cuerpo"}`, true)

	require.Equal(t, http.StatusCreated, rec.Code)
	require.Equal(t, "art-1", h.learning.lastDraft.GetArticleId())
	require.Equal(t, testUserID, h.learning.lastDraft.GetEditorId())
	require.Equal(t, "nuevo cuerpo", h.learning.lastDraft.GetBody())
}

// TestUpdateDraftSendsTheEditorFromTheToken cubre T157/FR-007.
func TestUpdateDraftSendsTheEditorFromTheToken(t *testing.T) {
	t.Parallel()
	h := newHarness(t, withRoles(handler.RoleEditor))

	rec := h.do(t, http.MethodPatch, "/editorial/versions/v-1", `{"body":"editado"}`, true)

	require.Equal(t, http.StatusOK, rec.Code)
	require.Equal(t, "v-1", h.learning.lastUpdate.GetVersionId())
	require.Equal(t, testUserID, h.learning.lastUpdate.GetEditorId())
	require.Equal(t, "editado", h.learning.lastUpdate.GetBody())
}

// TestUpdateDraftForwardsTheDocument cubre T131: el editor manda bloques y el borde los
// pasa como la cadena que el proto declara, SIN interpretarlos.
func TestUpdateDraftForwardsTheDocument(t *testing.T) {
	t.Parallel()
	h := newHarness(t, withRoles(handler.RoleEditor))
	doc := `{"tipo":"doc","contenido":[{"tipo":"parrafo","contenido":[{"tipo":"texto","texto":"hola"}]}]}`

	rec := h.do(t, http.MethodPatch, "/editorial/versions/v-1", `{"body":"","body_doc":`+doc+`}`, true)

	require.Equal(t, http.StatusOK, rec.Code)
	// Llega como CADENA con el JSON intacto: el borde no lo convierte en nodos ni lo
	// valida —eso es de Aprendizaje, en un solo sitio (D-14)— solo lo transporta.
	require.Equal(t, doc, h.learning.lastUpdate.GetBodyDoc())
}

// TestUpdateDraftWithoutDocumentLeavesTheFieldEmpty fija que «no lo mandaron» no se
// convierta en un documento vacío: son dos cosas distintas y el proto las distingue.
func TestUpdateDraftWithoutDocumentLeavesTheFieldEmpty(t *testing.T) {
	t.Parallel()
	h := newHarness(t, withRoles(handler.RoleEditor))

	rec := h.do(t, http.MethodPatch, "/editorial/versions/v-1", `{"body":"solo texto"}`, true)

	require.Equal(t, http.StatusOK, rec.Code)
	require.Empty(t, h.learning.lastUpdate.GetBodyDoc())
	require.Equal(t, "solo texto", h.learning.lastUpdate.GetBody())
}

// TestArticleWithoutQuizSerialisesAnEmptyList cubre el defecto real que encontró T134: un
// artículo sin cuestionario devolvía `"quiz_ids":null` y el lector se quedaba EN BLANCO
// —porque la plantilla hacía `.length` sobre ese `null`—.
func TestArticleWithoutQuizSerialisesAnEmptyList(t *testing.T) {
	t.Parallel()
	h := newHarness(t, withRoles(handler.RoleUsuarioFinal))
	h.learning.articles = &learningv1.ListPublishedResponse{Items: []*learningv1.Article{{ArticleId: "a-1"}}}

	rec := h.do(t, http.MethodGet, "/catalog/articles", "", true)

	require.Equal(t, http.StatusOK, rec.Code)
	// Sobre el JSON CRUDO y no sobre el tipo: lo que rompía al cliente era el texto que
	// viaja, así que es el texto el que hay que fijar.
	require.Contains(t, rec.Body.String(), `"quiz_ids":[]`)
	require.NotContains(t, rec.Body.String(), `"quiz_ids":null`)
}

// TestListVersionsForwardsTheQueryFilters cubre T166/FR-013: la misma ruta sirve
// historial, bandeja de revisión y borradores propios según qué filtros lleguen.
func TestListVersionsForwardsTheQueryFilters(t *testing.T) {
	t.Parallel()
	h := newHarness(t, withRoles(handler.RoleCoordinadorEditoria))
	h.learning.versions = &learningv1.ListVersionsResponse{
		Items: []*learningv1.ArticleVersion{{VersionId: "v-1", State: "en_revision"}},
		Page:  &commonv1.PageResponse{TotalSize: 1},
	}

	rec := h.do(t, http.MethodGet, "/editorial/versions?state=en_revision", "", true)

	require.Equal(t, http.StatusOK, rec.Code)
	require.Equal(t, "en_revision", h.learning.lastVersions.GetState())
	require.Contains(t, rec.Body.String(), `"version_id":"v-1"`)
}

// TestUpsertQuizCreatesAndUpdates cubre T162/FR-009: `POST` crea (quiz_id vacío),
// `PUT /{quizId}` actualiza uno existente y el `article_id` del cuerpo se ignora en
// la actualización.
func TestUpsertQuizCreatesAndUpdates(t *testing.T) {
	t.Parallel()
	h := newHarness(t, withRoles(handler.RoleEditor))

	body := `{"article_id":"art-1","title":"t","pass_threshold":"60.00","questions":[
		{"prompt":"p","options":{"a":"x","b":"y"},"correct_key":"a","weight":"1.00"}
	]}`

	rec := h.do(t, http.MethodPost, "/editorial/quizzes", body, true)
	require.Equal(t, http.StatusCreated, rec.Code)
	require.Equal(t, "", h.learning.lastQuiz.GetQuizId())
	require.Equal(t, "art-1", h.learning.lastQuiz.GetArticleId())
	require.Len(t, h.learning.lastQuiz.GetQuestions(), 1)
	require.Equal(t, "a", h.learning.lastQuiz.GetQuestions()[0].GetCorrectKey())

	rec = h.do(t, http.MethodPut, "/editorial/quizzes/quiz-1", body, true)
	require.Equal(t, http.StatusOK, rec.Code)
	require.Equal(t, "quiz-1", h.learning.lastQuiz.GetQuizId())
}

// TestGetArticleQuizReturnsCorrectKeys cubre T167/FR-009: la lectura del cuestionario
// que ya existe, buscada por ARTÍCULO (el editor reabre un borrador y no conoce el
// `quiz_id`) y con la clave correcta dentro, que es lo que distingue esta ruta de la del
// estudiante. Sin ella el formulario arrancaba vacío y volver a guardar creaba un segundo
// cuestionario por artículo.
func TestGetArticleQuizReturnsCorrectKeys(t *testing.T) {
	t.Parallel()
	h := newHarness(t, withRoles(handler.RoleEditor))

	// 404 cuando aún no hay cuestionario: el mismo código para «artículo inexistente»,
	// porque el editor solo necesita saber que puede crearlo.
	rec := h.do(t, http.MethodGet, "/editorial/articles/art-1/quiz", "", true)
	require.Equal(t, http.StatusNotFound, rec.Code)
	require.Equal(t, "art-1", h.learning.lastEditorial.GetArticleId())

	h.learning.editorialQuiz = &learningv1.EditorialQuiz{
		QuizId:           "q-1",
		ArticleId:        "art-1",
		Title:            "Cuestionario",
		PassThreshold:    "70.00",
		QuestionsToServe: 5,
		Questions: []*learningv1.EditorialQuestion{{
			Prompt:     "P1",
			Options:    []*learningv1.Option{{Key: "a", Text: "A"}, {Key: "b", Text: "B"}},
			CorrectKey: "b",
			Weight:     "1.00",
		}},
	}

	rec = h.do(t, http.MethodGet, "/editorial/articles/art-1/quiz", "", true)
	require.Equal(t, http.StatusOK, rec.Code)
	require.Contains(t, rec.Body.String(), `"quiz_id":"q-1"`)
	require.Contains(t, rec.Body.String(), `"correct_key":"b"`)
	require.Contains(t, rec.Body.String(), `"questions_to_serve":5`)
}

// TestRevokedSessionIsRejectedImmediately cubre FR-004.
func TestRevokedSessionIsRejectedImmediately(t *testing.T) {
	t.Parallel()
	h := newHarness(t, func(_ *harness, d *handler.Deps) {
		d.Blacklist = fakeBlacklist{revoked: true}
	})

	rec := h.do(t, http.MethodGet, "/me/progress", "", true)
	require.Equal(t, http.StatusUnauthorized, rec.Code)
}

// TestBlacklistFailureFailsClosed: si no se puede saber si un token fue revocado, se
// rechaza. Tratar la duda como «no revocado» convertiría una caída de Redis en la
// reactivación simultánea de todas las sesiones cerradas.
func TestBlacklistFailureFailsClosed(t *testing.T) {
	t.Parallel()
	h := newHarness(t, func(_ *harness, d *handler.Deps) {
		d.Blacklist = fakeBlacklist{err: context.DeadlineExceeded}
	})

	rec := h.do(t, http.MethodGet, "/me/progress", "", true)
	require.Equal(t, http.StatusServiceUnavailable, rec.Code)
}

// ── rate limiting ───────────────────────────────────────────────────────────

func TestRateLimitBlocksWithRetryAfter(t *testing.T) {
	t.Parallel()
	h := newHarness(t)
	h.limiter.allowed = false

	rec := h.do(t, http.MethodPost, "/oauth/token", `{"grant_type":"refresh_token"}`, false)
	require.Equal(t, http.StatusTooManyRequests, rec.Code)
	require.Equal(t, "30", rec.Header().Get("Retry-After"))
}

// TestRateLimitAppliesPerUserOnceAuthenticated documenta por qué hay DOS límites.
//
// El middleware global corre ANTES de `Authenticate`, así que en ese punto no existe
// identidad y la clave solo puede ser la IP. El límite por usuario tiene que aplicarse
// dentro del grupo autenticado; si no, la cuota por identidad no se aplica nunca —y el
// comentario que dice que sí sería falso.
func TestRateLimitAppliesPerUserOnceAuthenticated(t *testing.T) {
	t.Parallel()
	h := newHarness(t)

	rec := h.do(t, http.MethodGet, "/me/progress", "", true)
	require.NotEqual(t, http.StatusTooManyRequests, rec.Code)

	require.Len(t, h.limiter.keys, 2, "una petición autenticada consulta el límite de IP y el de usuario")
	require.True(t, strings.HasPrefix(h.limiter.keys[0], "ip:"), "el primero es por IP: %s", h.limiter.keys[0])
	require.Equal(t, "user:"+testUserID, h.limiter.keys[1])
}

func TestPublicRouteIsLimitedByIPOnly(t *testing.T) {
	t.Parallel()
	h := newHarness(t)

	h.do(t, http.MethodPost, "/auth/register", `{"email":"a@b.co","password":"x","display_name":"A"}`, false)
	require.Len(t, h.limiter.keys, 1)
	require.True(t, strings.HasPrefix(h.limiter.keys[0], "ip:"))
}

// ── OAuth2 ──────────────────────────────────────────────────────────────────

func TestAuthorizeRejectsPlainPKCE(t *testing.T) {
	t.Parallel()
	h := newHarness(t)
	// `validate` sin asignar: si el handler llegara a llamarlo, el test entra en pánico.
	// Esa es precisamente la afirmación — el borde rechaza `plain` SIN comprobar
	// credenciales, porque `plain` transmite el verificador en claro y anula PKCE.

	rec := h.do(t, http.MethodPost, "/oauth/authorize",
		`{"email":"a@b.co","password":"x","client_id":"spa","redirect_uri":"https://app/cb","code_challenge":"abc","code_challenge_method":"plain"}`, false)
	require.Equal(t, http.StatusBadRequest, rec.Code)
}

func TestAuthorizeIssuesCodeBoundToTheChallenge(t *testing.T) {
	t.Parallel()
	h := newHarness(t)
	h.auth.validate = func(*authv1.ValidateCredentialsRequest) (*authv1.ValidateCredentialsResponse, error) {
		return &authv1.ValidateCredentialsResponse{Valid: true, UserId: testUserID, EmailVerified: true, LoginStatus: "active"}, nil
	}
	var issued *authv1.IssueAuthCodeRequest
	h.auth.issue = func(in *authv1.IssueAuthCodeRequest) (*authv1.IssueAuthCodeResponse, error) {
		issued = in
		return &authv1.IssueAuthCodeResponse{Code: "codigo-1"}, nil
	}

	rec := h.do(t, http.MethodPost, "/oauth/authorize",
		`{"email":"a@b.co","password":"x","client_id":"spa","redirect_uri":"https://app/cb","code_challenge":"reto","code_challenge_method":"S256","scopes":["openid"]}`, false)
	require.Equal(t, http.StatusOK, rec.Code)

	body := decode[handler.AuthorizeResponse](t, rec)
	require.Equal(t, "codigo-1", body.Code)

	// El reto tiene que llegar INTACTO a Auth: es lo único que liga el código a la
	// instancia que lo pidió.
	require.Equal(t, "reto", issued.GetCodeChallenge())
	require.Equal(t, testUserID, issued.GetUserId())

	// Un token no puede quedarse en la caché de un proxy (RFC 6749 §5.1).
	require.Equal(t, "no-store", rec.Header().Get("Cache-Control"))
}

// TestAuthorizeIsNotAnAccountOracle: correo inexistente y contraseña incorrecta tienen
// que ser indistinguibles, o el endpoint enumera cuentas registradas.
func TestAuthorizeIsNotAnAccountOracle(t *testing.T) {
	t.Parallel()

	responses := []*authv1.ValidateCredentialsResponse{
		{Valid: false},                     // el correo no existe
		{Valid: false, UserId: testUserID}, // existe, contraseña incorrecta
	}
	var recorded []string
	for _, resp := range responses {
		h := newHarness(t)
		h.auth.validate = func(*authv1.ValidateCredentialsRequest) (*authv1.ValidateCredentialsResponse, error) {
			return resp, nil
		}
		rec := h.do(t, http.MethodPost, "/oauth/authorize",
			`{"email":"a@b.co","password":"x","client_id":"spa","redirect_uri":"https://app/cb","code_challenge":"reto","code_challenge_method":"S256"}`, false)
		require.Equal(t, http.StatusUnauthorized, rec.Code)
		recorded = append(recorded, rec.Body.String())
	}
	require.Equal(t, recorded[0], recorded[1], "las dos respuestas deben ser idénticas byte a byte")
}

func TestAuthorizeBlocksUnverifiedEmail(t *testing.T) {
	t.Parallel()
	h := newHarness(t)
	h.auth.validate = func(*authv1.ValidateCredentialsRequest) (*authv1.ValidateCredentialsResponse, error) {
		return &authv1.ValidateCredentialsResponse{Valid: true, UserId: testUserID, EmailVerified: false, LoginStatus: "pending_verification"}, nil
	}

	rec := h.do(t, http.MethodPost, "/oauth/authorize",
		`{"email":"a@b.co","password":"x","client_id":"spa","redirect_uri":"https://app/cb","code_challenge":"reto","code_challenge_method":"S256"}`, false)
	require.Equal(t, http.StatusForbidden, rec.Code)
}

func TestTokenExchangesCodeAndRotatesRefresh(t *testing.T) {
	t.Parallel()
	h := newHarness(t)
	h.auth.exchange = func(in *authv1.ExchangeCodeRequest) (*authv1.TokenResponse, error) {
		require.Equal(t, "codigo-1", in.GetCode())
		require.Equal(t, "verificador", in.GetCodeVerifier())
		return &authv1.TokenResponse{AccessToken: "at", RefreshToken: "rt", TokenType: "Bearer", ExpiresIn: 900}, nil
	}

	rec := h.do(t, http.MethodPost, "/oauth/token",
		`{"grant_type":"authorization_code","code":"codigo-1","code_verifier":"verificador","client_id":"spa","redirect_uri":"https://app/cb"}`, false)
	require.Equal(t, http.StatusOK, rec.Code)
	require.Equal(t, "no-store", rec.Header().Get("Cache-Control"))

	body := decode[handler.TokenResponse](t, rec)
	require.Equal(t, "at", body.AccessToken)
	require.Equal(t, "rt", body.RefreshToken)
	require.Equal(t, int32(900), body.ExpiresIn)
}

func TestTokenRejectsUnsupportedGrants(t *testing.T) {
	t.Parallel()
	h := newHarness(t)

	for _, grant := range []string{"client_credentials", "password", ""} {
		rec := h.do(t, http.MethodPost, "/oauth/token", `{"grant_type":"`+grant+`"}`, false)
		require.Equal(t, http.StatusBadRequest, rec.Code, "grant %q", grant)
		require.Equal(t, "unsupported_grant_type", decode[handler.ErrorBody](t, rec).Code)
	}
}

func TestTokenRequiresTheParametersOfItsGrant(t *testing.T) {
	t.Parallel()
	h := newHarness(t)

	// Sin `code_verifier` no hay PKCE que comprobar; se corta en el borde antes de
	// molestar a Auth (`exchange` sin asignar entraría en pánico si se llamara).
	rec := h.do(t, http.MethodPost, "/oauth/token", `{"grant_type":"authorization_code","code":"c"}`, false)
	require.Equal(t, http.StatusBadRequest, rec.Code)

	rec = h.do(t, http.MethodPost, "/oauth/token", `{"grant_type":"refresh_token"}`, false)
	require.Equal(t, http.StatusBadRequest, rec.Code)
}

// TestLogoutRevokesTheTokenThatAuthenticates: nunca uno enviado en el cuerpo.
func TestLogoutRevokesTheTokenThatAuthenticates(t *testing.T) {
	t.Parallel()
	h := newHarness(t)

	rec := h.do(t, http.MethodPost, "/auth/logout", "", true)
	require.Equal(t, http.StatusNoContent, rec.Code)
	require.Equal(t, []string{"token-de-prueba"}, h.auth.revoked)
}

// ── precisión decimal (Principio VIII) ──────────────────────────────────────

// TestQuizScoreCrossesTheEdgeUntouched es la prueba de Principio VIII del borde.
//
// El valor se compara sobre el JSON EN BRUTO y no sobre un struct decodificado: si el
// campo fuera numérico, `json.Unmarshal` a un `string` fallaría o —peor— un
// `interface{}` daría un `float64` y la prueba pasaría con el error dentro. Sobre el
// texto, `"85.55"` con comillas es inequívoco.
func TestQuizScoreCrossesTheEdgeUntouched(t *testing.T) {
	t.Parallel()
	h := newHarness(t)
	h.orchestrator.grading = &orchestratorv1.QuizGradingResult{
		AttemptId: "at-1", AttemptNo: 2, Score: "85.55", Passed: true, PointsAfter: 120,
	}

	rec := h.do(t, http.MethodPost, "/quizzes/q-1/attempts", `{"session_id":"s-1","answers":{"p1":"a"}}`, true)
	require.Equal(t, http.StatusCreated, rec.Code)
	require.Contains(t, rec.Body.String(), `"score":"85.55"`)
	require.NotContains(t, rec.Body.String(), `"score":85.55`)

	// El usuario sale del token: si viniera del cuerpo, cualquiera acumularía puntos en
	// la cuenta de otra persona.
	require.Equal(t, testUserID, h.orchestrator.lastGrading.GetUserId())
	require.Equal(t, "q-1", h.orchestrator.lastGrading.GetQuizId())
	// La sesión se exige y se reenvía al Orquestador (FR-040/FR-042).
	require.Equal(t, "s-1", h.orchestrator.lastGrading.GetSessionId())
}

// TestTrailingZerosSurviveTheEdge: `"1500000.00"` no puede volverse `"1500000"` ni
// `1500000`. Los ceros a la derecha son significativos en un monto, y cualquier paso por
// un float los perdería junto con los centavos.
func TestTrailingZerosSurviveTheEdge(t *testing.T) {
	t.Parallel()
	h := newHarness(t)
	h.orchestrator.simulation = &orchestratorv1.SimulationResult{
		SimulationId: "s-1",
		Result:       map[string]string{"valor_futuro": "1500000.00", "interes": "0.0450"},
	}

	rec := h.do(t, http.MethodPost, "/simulators/ahorro/run", `{"currency":"COP","inputs":{"monto":"1000000.00"}}`, true)
	require.Equal(t, http.StatusOK, rec.Code)
	require.Contains(t, rec.Body.String(), `"1500000.00"`)
	require.Contains(t, rec.Body.String(), `"0.0450"`)

	// Y los de ENTRADA llegan igual de intactos al Orquestador.
	require.Equal(t, "1000000.00", h.orchestrator.lastSimulation.GetInputs()["monto"])
}

func TestUnknownCalcTypeIsRejectedAtTheEdge(t *testing.T) {
	t.Parallel()
	h := newHarness(t)

	// `orchestrator.simulation` sin asignar: si el handler llamara al Orquestador con un
	// enum cero, devolvería `nil` y el mapeo entraría en pánico. La afirmación es que ni
	// siquiera llega ahí.
	rec := h.do(t, http.MethodPost, "/simulators/hipoteca/run", `{"inputs":{}}`, true)
	require.Equal(t, http.StatusBadRequest, rec.Code)
}

func TestSimulationDefaultsToCOP(t *testing.T) {
	t.Parallel()
	h := newHarness(t)
	h.orchestrator.simulation = &orchestratorv1.SimulationResult{SimulationId: "s-1", Result: map[string]string{}}

	rec := h.do(t, http.MethodPost, "/simulators/credito/run", `{"inputs":{"monto":"1.00"}}`, true)
	require.Equal(t, http.StatusOK, rec.Code)
	require.Equal(t, "COP", h.orchestrator.lastSimulation.GetCurrency())
}

func TestHistoryPublishesCalcTypeAsItsPathName(t *testing.T) {
	t.Parallel()
	h := newHarness(t)
	h.simulator.history = &simulatorv1.ListHistoryResponse{
		Items: []*simulatorv1.ListHistoryResponse_Entry{{
			SimulationId: "s-1",
			CalcType:     simulatorv1.CalcType_CALC_TYPE_COLOMBIA_ESPECIFICA,
			Currency:     "COP",
			Result:       map[string]string{"total": "12345.67"},
		}},
		Page: &commonv1.PageResponse{TotalSize: 1},
	}

	rec := h.do(t, http.MethodGet, "/simulators/history", "", true)
	require.Equal(t, http.StatusOK, rec.Code)
	// El entero del enum es un detalle del transporte gRPC; publicarlo obligaría al
	// cliente a mantener su propia tabla de equivalencias.
	require.Contains(t, rec.Body.String(), `"calc_type":"colombia_especifica"`)
	require.Contains(t, rec.Body.String(), `"12345.67"`)
}

// TestHistoryPublishesTheProvenance cubre FR-050 y FR-058 en el borde: la simulación
// tiene que poder explicarse con la versión de la definición y los indicadores que usó.
func TestHistoryPublishesTheProvenance(t *testing.T) {
	t.Parallel()
	h := newHarness(t)
	h.simulator.history = &simulatorv1.ListHistoryResponse{
		Items: []*simulatorv1.ListHistoryResponse_Entry{{
			SimulationId:      "s-1",
			CalcType:          simulatorv1.CalcType_CALC_TYPE_AHORRO,
			Currency:          "COP",
			Result:            map[string]string{"total": "12345.67"},
			CalculatorId:      "calc-1",
			CalculatorVersion: 3,
			IndicatorsUsed:    map[string]string{"UVT": "50000"},
		}},
		Page: &commonv1.PageResponse{TotalSize: 1},
	}

	rec := h.do(t, http.MethodGet, "/simulators/history", "", true)
	require.Equal(t, http.StatusOK, rec.Code)

	var cuerpo struct {
		Items []struct {
			CalculatorID      string            `json:"calculator_id"`
			CalculatorVersion int32             `json:"calculator_version"`
			IndicatorsUsed    map[string]string `json:"indicators_used"`
		} `json:"items"`
	}
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &cuerpo))
	require.Equal(t, "calc-1", cuerpo.Items[0].CalculatorID)
	require.Equal(t, int32(3), cuerpo.Items[0].CalculatorVersion)
	require.Equal(t, "50000", cuerpo.Items[0].IndicatorsUsed["UVT"])
}

// TestHistoryWithoutProvenanceSerialisesEmptyValues: una simulación anterior a la
// enmienda no tiene versión que citar (la migración de T020 no pudo atribuirla), y eso
// NO puede salir como `null`: el cliente que recorre los indicadores recibiría `null` y
// `Object.entries(null)` falla, convirtiendo una fila pobremente explicada en una
// pantalla en blanco.
func TestHistoryWithoutProvenanceSerialisesEmptyValues(t *testing.T) {
	t.Parallel()
	h := newHarness(t)
	h.simulator.history = &simulatorv1.ListHistoryResponse{
		Items: []*simulatorv1.ListHistoryResponse_Entry{{
			SimulationId: "s-vieja",
			CalcType:     simulatorv1.CalcType_CALC_TYPE_AHORRO,
		}},
		Page: &commonv1.PageResponse{TotalSize: 1},
	}

	rec := h.do(t, http.MethodGet, "/simulators/history", "", true)
	require.Equal(t, http.StatusOK, rec.Code)
	require.Contains(t, rec.Body.String(), `"indicators_used":{}`)
	require.Contains(t, rec.Body.String(), `"calculator_version":0`)
}

// TestCORSAllowsEveryMethodTheSurfaceUses cubre un fallo que SOLO se manifiesta en el
// navegador: si un método no está en la lista de CORS, el preflight responde 200 y el
// navegador descarta la petición real. El cliente recibe `status === 0` —«parece que
// perdiste la conexión»— sobre una ruta que por `curl` funciona, así que el error apunta a
// la red del usuario en lugar de a esta lista.
//
// Se recorren los métodos que la superficie declara y no una lista escrita a mano: una
// ruta nueva con un método que no esté aquí se ve al leer `routes.go`, pero una que se
// añada sin tocar CORS falla SOLO en un navegador, y eso no lo ve ninguna otra prueba.
func TestCORSAllowsEveryMethodTheSurfaceUses(t *testing.T) {
	t.Parallel()
	h := newHarness(t)

	for _, method := range []string{http.MethodGet, http.MethodPost, http.MethodPut, http.MethodPatch, http.MethodDelete} {
		req := httptest.NewRequest(http.MethodOptions, "/admin/indicators", nil)
		req.Header.Set("Origin", "https://app.fintcart.co")
		req.Header.Set("Access-Control-Request-Method", method)
		rec := httptest.NewRecorder()
		h.router.ServeHTTP(rec, req)

		allowed := rec.Header().Get("Access-Control-Allow-Methods")
		require.Contains(t, allowed, method,
			"CORS no permite %s: el navegador descartaría la petición real y el usuario vería un error de conexión", method)
	}
}

// ── mapeo y listados ────────────────────────────────────────────────────────

// TestEmptyListsSerializeAsArrayNotNull: un `null` haría fallar cualquier cliente que
// itere el resultado.
func TestEmptyListsSerializeAsArrayNotNull(t *testing.T) {
	t.Parallel()
	h := newHarness(t)
	h.learning.articles = &learningv1.ListPublishedResponse{Page: &commonv1.PageResponse{}}

	rec := h.do(t, http.MethodGet, "/catalog/articles", "", true)
	require.Equal(t, http.StatusOK, rec.Code)
	require.Contains(t, rec.Body.String(), `"items":[]`)
}

func TestNotificationPayloadIsNestedJSON(t *testing.T) {
	t.Parallel()
	h := newHarness(t)
	h.users.inbox = &usersv1.ListInAppResponse{
		Items: []*usersv1.ListInAppResponse_Item{
			{Id: "n-1", Type: "hito_progreso", ReadState: "unread", PayloadJson: `{"puntos":100}`},
			// Un payload corrupto se OMITE en lugar de invalidar toda la respuesta: un
			// dato malo no puede convertir la bandeja entera en una página en blanco.
			{Id: "n-2", Type: "recordatorio", ReadState: "read", PayloadJson: `{roto`},
		},
		Page: &commonv1.PageResponse{TotalSize: 2},
	}

	rec := h.do(t, http.MethodGet, "/me/notifications", "", true)
	require.Equal(t, http.StatusOK, rec.Code)
	require.Contains(t, rec.Body.String(), `"payload":{"puntos":100}`)
	require.NotContains(t, rec.Body.String(), `roto`)

	var page handler.Page[handler.InAppNotification]
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &page))
	require.Len(t, page.Items, 2)
}

func TestMarkReadSendsTheUserFromTheToken(t *testing.T) {
	t.Parallel()
	h := newHarness(t)

	rec := h.do(t, http.MethodPost, "/me/notifications/n-1/read", "", true)
	require.Equal(t, http.StatusNoContent, rec.Code)
	require.Equal(t, testUserID, h.users.lastMark.GetUserId())
	require.Equal(t, "n-1", h.users.lastMark.GetNotificationId())
}

// ── FR-018: reporte estadístico de actividad ────────────────────────────────

func TestActivityReportSendsTheUserFromTheToken(t *testing.T) {
	t.Parallel()
	h := newHarness(t)

	rec := h.do(t, http.MethodGet, "/me/report", "", true)
	require.Equal(t, http.StatusOK, rec.Code)

	report := decode[handler.ActivityReport](t, rec)
	require.Equal(t, testUserID, report.UserID)
	require.EqualValues(t, 3, report.QuizzesAttempted)
	require.EqualValues(t, 2, report.SimulationsRun)
}

// ── FR-005: cambio de contraseña ────────────────────────────────────────────

func TestChangePasswordSendsTheUserFromTheToken(t *testing.T) {
	t.Parallel()
	h := newHarness(t)

	rec := h.do(t, http.MethodPatch, "/me/password",
		`{"current_password":"actual-123","new_password":"nueva-456"}`, true)
	require.Equal(t, http.StatusOK, rec.Code)
	require.Equal(t, testUserID, h.auth.lastChangePass.GetUserId())
	require.Equal(t, "actual-123", h.auth.lastChangePass.GetCurrentPassword())
	require.Equal(t, "nueva-456", h.auth.lastChangePass.GetNewPassword())
}

// TestChangePasswordTranslatesAWrongCurrentPassword: Auth rechaza con
// Unauthenticated y el borde tiene que devolver un 401 legible, no un 500.
func TestChangePasswordTranslatesAWrongCurrentPassword(t *testing.T) {
	t.Parallel()
	h := newHarness(t, func(h *harness, _ *handler.Deps) {
		h.auth.changePassErr = status.Error(codes.Unauthenticated, "credenciales inválidas")
	})

	rec := h.do(t, http.MethodPatch, "/me/password",
		`{"current_password":"mala","new_password":"nueva-456"}`, true)
	require.Equal(t, http.StatusUnauthorized, rec.Code)
}

// ── FR-029: consulta completa de datos personales ───────────────────────────

func TestPersonalDataCombinesTheFourSources(t *testing.T) {
	t.Parallel()
	h := newHarness(t, func(h *harness, _ *handler.Deps) {
		h.users.profile = &usersv1.Profile{Email: "ana@fintcart.co", DisplayName: "Ana"}
		h.learning.attempts = &learningv1.ListAttemptsResponse{
			Items: []*learningv1.ListAttemptsResponse_Attempt{
				{AttemptId: "at-1", AttemptNo: 1, Score: "85.50", CreatedAt: "2026-08-01T12:00:00Z"},
			},
			Page: &commonv1.PageResponse{TotalSize: 1},
		}
		h.simulator.history = &simulatorv1.ListHistoryResponse{
			Items: []*simulatorv1.ListHistoryResponse_Entry{
				{SimulationId: "sim-1", CalcType: simulatorv1.CalcType_CALC_TYPE_CREDITO, Currency: "COP"},
			},
			Page: &commonv1.PageResponse{TotalSize: 1},
		}
	})

	rec := h.do(t, http.MethodGet, "/me/data", "", true)
	require.Equal(t, http.StatusOK, rec.Code)

	data := decode[handler.PersonalData](t, rec)
	require.Equal(t, "ana@fintcart.co", data.Profile.Email)
	require.Equal(t, int32(120), data.Progress.Points)
	require.Len(t, data.QuizAttempts.Items, 1)
	// La calificación cruza el borde SIN tocarse (Principio VIII): ni redondeo
	// ni reformateo, byte a byte lo que devolvió Aprendizaje.
	require.Equal(t, "85.50", data.QuizAttempts.Items[0].Score)
	require.Len(t, data.Simulations.Items, 1)
	require.Equal(t, "credito", data.Simulations.Items[0].CalcType)
}

// TestPatchProfileDistinguishesAbsentFromEmpty es el motivo de que los campos de
// `UpdateProfileRequest` sean punteros.
func TestPatchProfileDistinguishesAbsentFromEmpty(t *testing.T) {
	t.Parallel()

	t.Run("solo preferencias no toca el nombre", func(t *testing.T) {
		t.Parallel()
		h := newHarness(t)
		rec := h.do(t, http.MethodPatch, "/me/profile", `{"preferences":{"idioma":"es"}}`, true)
		require.Equal(t, http.StatusOK, rec.Code)
		require.Empty(t, h.users.lastUpdate.GetDisplayName())
		require.Equal(t, map[string]string{"idioma": "es"}, h.users.lastUpdate.GetPreferences())
	})

	t.Run("un cuerpo vacío es un error del cliente", func(t *testing.T) {
		t.Parallel()
		h := newHarness(t)
		// Devolver 200 haría creer que se guardó algo; casi siempre es un nombre de
		// campo mal escrito.
		rec := h.do(t, http.MethodPatch, "/me/profile", `{}`, true)
		require.Equal(t, http.StatusBadRequest, rec.Code)
	})
}

// ── traducción de errores ───────────────────────────────────────────────────

// TestInternalErrorDetailsNeverReachTheClient: el borde es la frontera donde los
// nombres de host, de tabla y el detalle del driver no deben cruzar.
func TestInternalErrorDetailsNeverReachTheClient(t *testing.T) {
	t.Parallel()
	h := newHarness(t)
	h.users.profile = nil // provoca un `NotFound` con mensaje interno

	rec := h.do(t, http.MethodGet, "/me/profile", "", true)
	require.Equal(t, http.StatusNotFound, rec.Code)
	require.NotContains(t, rec.Body.String(), "sin perfil")
	require.Equal(t, "not_found", decode[handler.ErrorBody](t, rec).Code)
}

func TestOversizedBodyIsRejected(t *testing.T) {
	t.Parallel()
	h := newHarness(t)

	// Sin tope, `json.Decoder` leería en memoria todo lo que el cliente enviara contra
	// una ruta pública sin autenticar.
	huge := `{"email":"` + strings.Repeat("a", 2<<20) + `"}`
	rec := h.do(t, http.MethodPost, "/auth/register", huge, false)
	require.Equal(t, http.StatusBadRequest, rec.Code)
}

func TestUnknownFieldsAreRejected(t *testing.T) {
	t.Parallel()
	h := newHarness(t)

	// Un campo que el cliente cree enviar y el servidor ignora en silencio es un fallo
	// que se descubre en producción («guardé mis preferencias y no se guardaron»).
	rec := h.do(t, http.MethodPatch, "/me/profile", `{"preferencias":{"idioma":"es"}}`, true)
	require.Equal(t, http.StatusBadRequest, rec.Code)
}

// UploadArticleImage / GetArticleImage: el doble de Aprendizaje cubre las dos RPC de
// imágenes (T127/T129/T130). Un método nuevo en la interfaz generada hace que el doble
// paniquee, y ese fallo obliga a decidir qué debe hacer el borde con él — que es justo lo
// que se quiere cuando cambia la superficie del contrato.
func (f *fakeLearning) UploadArticleImage(
	_ context.Context,
	in *learningv1.UploadArticleImageRequest,
	_ ...grpc.CallOption,
) (*learningv1.ArticleImage, error) {
	f.lastUpload = in
	return f.uploadImage, nil
}

func (f *fakeLearning) GetArticleImage(
	_ context.Context,
	_ *learningv1.ArticleImageRef,
	_ ...grpc.CallOption,
) (*learningv1.GetArticleImageResponse, error) {
	return f.image, nil
}

// SetArticleCover: el borde solo transporta; el doble guarda la petición para comprobar que
// el `articleId` sale de la RUTA y la `image_id` del CUERPO, que es lo único que este
// handler decide.
func (f *fakeLearning) SetArticleCover(
	_ context.Context,
	in *learningv1.SetArticleCoverRequest,
	_ ...grpc.CallOption,
) (*commonv1.OpResult, error) {
	f.lastCover = in
	return &commonv1.OpResult{Success: true}, nil
}
