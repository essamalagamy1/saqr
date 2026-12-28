package internal

import (
	"github.com/gofiber/fiber/v2"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/rased/api/internal/ai_service"
	"github.com/rased/api/internal/auth"
	"github.com/rased/api/internal/branch"
	"github.com/rased/api/internal/camera"
	"github.com/rased/api/internal/company"
	"github.com/rased/api/internal/detection"
	"github.com/rased/api/internal/events"
	"github.com/rased/api/internal/notification"
	"github.com/rased/api/internal/task"
	"github.com/rased/api/internal/user"
	"github.com/rased/api/internal/zone"
	"github.com/rased/api/pkg/config"
	"github.com/rased/api/pkg/middleware"
	"github.com/rased/api/pkg/redis"
)

// SetupRoutes registers all API routes
func SetupRoutes(app *fiber.App, db *pgxpool.Pool, redisClient *redis.Client, notifier *notification.TelegramNotifier, cfg *config.Config) {
	// Health check
	app.Get("/health", func(c *fiber.Ctx) error {
		return c.JSON(fiber.Map{
			"status":  "ok",
			"service": "rased-api",
		})
	})

	api := app.Group("/api/v1")

	// Public Auth routes
	authHandler := auth.NewHandler(db, cfg)
	authGroup := api.Group("/auth")
	authGroup.Post("/login", authHandler.Login)
	authGroup.Post("/register", authHandler.Register)
	authGroup.Post("/refresh", authHandler.RefreshToken)
	authGroup.Post("/logout", authHandler.Logout)

	// Protected routes (require JWT + live user access & permissions from DB)
	protected := api.Group("", middleware.Auth(cfg.JWTSecret), middleware.Tenant(), middleware.LoadUserAccess(db))

	// Users & Supervisors
	userHandler := user.NewHandler(db)
	userGroup := protected.Group("/users")
	userGroup.Get("/me", userHandler.Me)
	userGroup.Get("/", middleware.RequirePermission("users.view"), userHandler.List)
	userGroup.Post("/", middleware.RequirePermission("users.manage"), userHandler.Create)
	userGroup.Patch("/:id", middleware.RequirePermission("users.manage"), userHandler.Update)
	userGroup.Put("/:id", middleware.RequirePermission("users.manage"), userHandler.Update)
	userGroup.Patch("/:id/status", middleware.RequirePermission("users.manage"), userHandler.ToggleStatus)
	userGroup.Delete("/:id", middleware.RequirePermission("users.manage"), userHandler.Delete)

	// Company
	compHandler := company.NewHandler(db)
	compGroup := protected.Group("/company")
	compGroup.Get("/current", compHandler.GetCurrent)
	compGroup.Put("/current", middleware.RequirePermission("company.manage"), compHandler.UpdateCurrent)

	// Branches
	branchHandler := branch.NewHandler(db)
	branchGroup := protected.Group("/branches")
	branchGroup.Get("/", middleware.RequireAnyPermission("branches.view", "cameras.view", "live.view", "detections.view", "dashboard.view", "analytics.view", "users.view", "users.manage"), branchHandler.List)
	branchGroup.Post("/", middleware.RequirePermission("branches.manage"), branchHandler.Create)
	branchGroup.Delete("/:id", middleware.RequirePermission("branches.manage"), branchHandler.Delete)

	// Zones
	zoneHandler := zone.NewHandler(db)
	zoneGroup := protected.Group("/zones")
	zoneGroup.Get("/", middleware.RequireAnyPermission("branches.view", "cameras.view"), zoneHandler.List)
	zoneGroup.Post("/", middleware.RequirePermission("branches.manage"), zoneHandler.Create)
	zoneGroup.Delete("/:id", middleware.RequirePermission("branches.manage"), zoneHandler.Delete)

	// Cameras
	cameraHandler := camera.NewHandler(db)
	camGroup := protected.Group("/cameras")
	camGroup.Get("/", middleware.RequireAnyPermission("cameras.view", "live.view", "dashboard.view", "detections.view", "analytics.view"), cameraHandler.List)
	camGroup.Post("/", middleware.RequirePermission("cameras.manage"), cameraHandler.Create)
	camGroup.Patch("/:id", middleware.RequirePermission("cameras.manage"), cameraHandler.Update)
	camGroup.Put("/:id", middleware.RequirePermission("cameras.manage"), cameraHandler.Update)
	camGroup.Patch("/:id/status", middleware.RequirePermission("cameras.manage"), cameraHandler.UpdateStatus)
	camGroup.Patch("/:id/config", middleware.RequirePermission("cameras.manage"), cameraHandler.UpdateConfig)
	camGroup.Delete("/bulk/all", middleware.RequirePermission("cameras.delete"), cameraHandler.DeleteAll)
	camGroup.Delete("/:id", middleware.RequirePermission("cameras.delete"), cameraHandler.Delete)

	// Detections
	detectHandler := detection.NewHandler(db, redisClient, notifier)
	detectGroup := protected.Group("/detections")
	detectGroup.Get("/", middleware.RequireAnyPermission("detections.view", "dashboard.view", "analytics.view", "detections.export_zip", "training.run"), detectHandler.List)
	detectGroup.Post("/ingest", detectHandler.Ingest)
	detectGroup.Get("/stats", middleware.RequireAnyPermission("dashboard.view", "detections.view", "analytics.view", "live.view"), detectHandler.Stats)
	detectGroup.Get("/storage/stats", middleware.RequireAnyPermission("detections.view", "analytics.view"), detectHandler.StorageStats)
	detectGroup.Post("/storage/process-tiers", middleware.RequirePermission("detections.delete"), detectHandler.ProcessTiers)
	detectGroup.Patch("/read-all", middleware.RequireAnyPermission("detections.view", "detections.review", "dashboard.view"), detectHandler.MarkAllAsRead)
	detectGroup.Patch("/:id/read", middleware.RequirePermission("detections.review"), detectHandler.MarkAsRead)
	detectGroup.Patch("/:id/acknowledge", middleware.RequirePermission("detections.review"), detectHandler.Acknowledge)
	detectGroup.Patch("/:id/pin", middleware.RequirePermission("detections.review"), detectHandler.Pin)
	detectGroup.Post("/:id/feedback", middleware.RequirePermission("detections.review"), detectHandler.SubmitFeedback)
	detectGroup.Get("/training/stats", middleware.RequireAnyPermission("training.view", "detections.view"), detectHandler.TrainingStats)
	detectGroup.Post("/training/export", middleware.RequirePermission("detections.export_zip"), detectHandler.ExportDataset)
	detectGroup.Delete("/all", middleware.RequirePermission("detections.delete"), detectHandler.DeleteAll)
	detectGroup.Delete("/:id", middleware.RequirePermission("detections.delete"), detectHandler.Delete)

	// Real-time Event Stream (SSE)
	eventsHandler := events.NewHandler(redisClient)
	protected.Get("/events/stream", eventsHandler.Stream)

	// Tasks
	taskHandler := task.NewHandler(db)
	taskGroup := protected.Group("/tasks")
	taskGroup.Get("/", taskHandler.List)
	taskGroup.Post("/", taskHandler.Create)
	taskGroup.Patch("/:id/status", taskHandler.UpdateStatus)
	taskGroup.Delete("/:id", taskHandler.Delete)

	// AI Services
	aiHandler := ai_service.NewHandler(db)
	aiGroup := protected.Group("/ai-services")
	aiGroup.Get("/", middleware.RequireAnyPermission("ai_services.view", "dashboard.view", "cameras.view"), aiHandler.List)
	aiGroup.Patch("/:id/status", middleware.RequirePermission("ai_services.manage"), aiHandler.ToggleStatus)
}
