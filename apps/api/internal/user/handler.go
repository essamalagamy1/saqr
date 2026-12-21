package user

import (
	"strings"
	"time"

	"github.com/gofiber/fiber/v2"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/rased/api/pkg/middleware"
	"golang.org/x/crypto/bcrypt"
)

type UserDTO struct {
	ID               string          `json:"id"`
	CompanyID        string          `json:"company_id"`
	Name             string          `json:"name"`
	Email            string          `json:"email"`
	Role             string          `json:"role"`
	Permissions      map[string]bool `json:"permissions"`
	AllowedBranchIDs []string        `json:"allowed_branch_ids"`
	IsActive         bool            `json:"is_active"`
	CreatedAt        time.Time       `json:"created_at"`
	UpdatedAt        time.Time       `json:"updated_at"`
}

type CreateUserRequest struct {
	Name             string          `json:"name"`
	Email            string          `json:"email"`
	Password         string          `json:"password"`
	Role             string          `json:"role"`
	Permissions      map[string]bool `json:"permissions"`
	AllowedBranchIDs []string        `json:"allowed_branch_ids"`
	IsActive         *bool           `json:"is_active"`
}

type UpdateUserRequest struct {
	Name             *string         `json:"name"`
	Email            *string         `json:"email"`
	Password         *string         `json:"password"`
	Role             *string         `json:"role"`
	Permissions      map[string]bool `json:"permissions"`
	AllowedBranchIDs *[]string       `json:"allowed_branch_ids"`
	IsActive         *bool           `json:"is_active"`
}

type Handler struct {
	db *pgxpool.Pool
}

func NewHandler(db *pgxpool.Pool) *Handler {
	return &Handler{db: db}
}

func (h *Handler) sanitizeAllowedBranches(c *fiber.Ctx, companyID string, requested []string) []string {
	if len(requested) == 0 {
		return []string{}
	}
	clean := make([]string, 0, len(requested))
	seen := make(map[string]struct{}, len(requested))
	for _, id := range requested {
		id = strings.TrimSpace(id)
		if len(id) != 36 {
			continue
		}
		if _, ok := seen[id]; ok {
			continue
		}
		var exists bool
		_ = h.db.QueryRow(c.Context(), `SELECT EXISTS(SELECT 1 FROM branches WHERE id = $1 AND company_id = $2)`, id, companyID).Scan(&exists)
		if exists {
			seen[id] = struct{}{}
			clean = append(clean, id)
		}
	}
	return clean
}

// Me returns the authenticated user's live profile, permissions, and branch restrictions.
func (h *Handler) Me(c *fiber.Ctx) error {
	userID, _ := c.Locals("user_id").(string)
	companyID, _ := c.Locals("company_id").(string)

	var u UserDTO
	var rawPerms string
	err := h.db.QueryRow(c.Context(), `
		SELECT id, company_id, name, email, role, COALESCE(permissions::text, '{}'), is_active, created_at, updated_at
		FROM users
		WHERE id = $1 AND company_id = $2
	`, userID, companyID).Scan(
		&u.ID, &u.CompanyID, &u.Name, &u.Email, &u.Role, &rawPerms, &u.IsActive, &u.CreatedAt, &u.UpdatedAt,
	)
	if err != nil {
		return c.Status(fiber.StatusNotFound).JSON(fiber.Map{
			"success": false,
			"error":   "المستخدم غير موجود.",
		})
	}

	perms, branches := middleware.ParsePermissionsJSON(rawPerms)
	if u.Role == "admin" {
		branches = []string{}
	} else if branches == nil {
		branches = []string{}
	}
	u.Permissions = perms
	u.AllowedBranchIDs = branches

	return c.JSON(fiber.Map{
		"success": true,
		"data":    u,
	})
}

// List returns all users (admins & supervisors) belonging to the company.
func (h *Handler) List(c *fiber.Ctx) error {
	companyID := c.Locals("company_id").(string)

	rows, err := h.db.Query(c.Context(), `
		SELECT id, company_id, name, email, role, COALESCE(permissions::text, '{}'), is_active, created_at, updated_at
		FROM users
		WHERE company_id = $1
		ORDER BY (role = 'admin') DESC, created_at DESC
	`, companyID)
	if err != nil {
		return c.Status(fiber.StatusInternalServerError).JSON(fiber.Map{
			"success": false,
			"error":   err.Error(),
		})
	}
	defer rows.Close()

	users := []UserDTO{}
	for rows.Next() {
		var u UserDTO
		var rawPerms string
		if err := rows.Scan(&u.ID, &u.CompanyID, &u.Name, &u.Email, &u.Role, &rawPerms, &u.IsActive, &u.CreatedAt, &u.UpdatedAt); err != nil {
			return c.Status(fiber.StatusInternalServerError).JSON(fiber.Map{
				"success": false,
				"error":   err.Error(),
			})
		}
		perms, branches := middleware.ParsePermissionsJSON(rawPerms)
		if u.Role == "admin" || branches == nil {
			branches = []string{}
		}
		u.Permissions = perms
		u.AllowedBranchIDs = branches
		users = append(users, u)
	}

	return c.JSON(fiber.Map{
		"success": true,
		"data":    users,
	})
}

// Create adds a new supervisor/admin account inside the same company.
func (h *Handler) Create(c *fiber.Ctx) error {
	companyID := c.Locals("company_id").(string)
	actorAccess := middleware.GetUserAccess(c)

	var req CreateUserRequest
	if err := c.BodyParser(&req); err != nil {
		return c.Status(fiber.StatusBadRequest).JSON(fiber.Map{
			"success": false,
			"error":   "بيانات الطلب غير صالحة.",
		})
	}

	req.Name = strings.TrimSpace(req.Name)
	req.Email = strings.ToLower(strings.TrimSpace(req.Email))
	req.Password = strings.TrimSpace(req.Password)

	if req.Name == "" || req.Email == "" || req.Password == "" {
		return c.Status(fiber.StatusBadRequest).JSON(fiber.Map{
			"success": false,
			"error":   "الاسم والبريد الإلكتروني وكلمة المرور مطلوبة.",
		})
	}
	if len(req.Password) < 6 {
		return c.Status(fiber.StatusBadRequest).JSON(fiber.Map{
			"success": false,
			"error":   "كلمة المرور يجب أن تكون 6 أحرف على الأقل.",
		})
	}

	role := strings.ToLower(strings.TrimSpace(req.Role))
	if role != "admin" {
		role = "supervisor"
	}
	// Only an existing admin can create another admin
	if role == "admin" && (actorAccess == nil || actorAccess.Role != "admin") {
		return c.Status(fiber.StatusForbidden).JSON(fiber.Map{
			"success": false,
			"error":   "فقط مدير النظام يمكنه إنشاء حساب مدير آخر.",
		})
	}

	isActive := true
	if req.IsActive != nil {
		isActive = *req.IsActive
	}

	var exists bool
	_ = h.db.QueryRow(c.Context(), `SELECT EXISTS(SELECT 1 FROM users WHERE LOWER(email) = LOWER($1))`, req.Email).Scan(&exists)
	if exists {
		return c.Status(fiber.StatusConflict).JSON(fiber.Map{
			"success": false,
			"error":   "البريد الإلكتروني مستخدم بالفعل.",
		})
	}

	hashBytes, err := bcrypt.GenerateFromPassword([]byte(req.Password), bcrypt.DefaultCost)
	if err != nil {
		return c.Status(fiber.StatusInternalServerError).JSON(fiber.Map{
			"success": false,
			"error":   "تعذر تشفير كلمة المرور.",
		})
	}

	allowedBranches := []string{}
	if role != "admin" {
		allowedBranches = h.sanitizeAllowedBranches(c, companyID, req.AllowedBranchIDs)
	}
	permsJSON := middleware.BuildPermissionsJSON(req.Permissions, allowedBranches)

	var u UserDTO
	var rawPerms string
	err = h.db.QueryRow(c.Context(), `
		INSERT INTO users (company_id, name, email, password_hash, role, permissions, is_active)
		VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)
		RETURNING id, company_id, name, email, role, COALESCE(permissions::text, '{}'), is_active, created_at, updated_at
	`, companyID, req.Name, req.Email, string(hashBytes), role, permsJSON, isActive).Scan(
		&u.ID, &u.CompanyID, &u.Name, &u.Email, &u.Role, &rawPerms, &u.IsActive, &u.CreatedAt, &u.UpdatedAt,
	)
	if err != nil {
		return c.Status(fiber.StatusInternalServerError).JSON(fiber.Map{
			"success": false,
			"error":   "تعذر إنشاء حساب المشرف: " + err.Error(),
		})
	}

	u.Permissions, u.AllowedBranchIDs = middleware.ParsePermissionsJSON(rawPerms)
	if u.AllowedBranchIDs == nil {
		u.AllowedBranchIDs = []string{}
	}

	return c.Status(fiber.StatusCreated).JSON(fiber.Map{
		"success": true,
		"data":    u,
	})
}

// Update modifies a supervisor's profile, password, permissions, allowed branches, or status.
func (h *Handler) Update(c *fiber.Ctx) error {
	targetID := c.Params("id")
	companyID := c.Locals("company_id").(string)
	actorID, _ := c.Locals("user_id").(string)
	actorAccess := middleware.GetUserAccess(c)

	var curName, curEmail, curRole, curPermsRaw string
	var curActive bool
	err := h.db.QueryRow(c.Context(), `
		SELECT name, email, role, COALESCE(permissions::text, '{}'), is_active
		FROM users
		WHERE id = $1 AND company_id = $2
	`, targetID, companyID).Scan(&curName, &curEmail, &curRole, &curPermsRaw, &curActive)
	if err != nil {
		return c.Status(fiber.StatusNotFound).JSON(fiber.Map{
			"success": false,
			"error":   "المشرف غير موجود.",
		})
	}

	// Non-admins cannot edit an admin account
	if curRole == "admin" && (actorAccess == nil || actorAccess.Role != "admin") {
		return c.Status(fiber.StatusForbidden).JSON(fiber.Map{
			"success": false,
			"error":   "لا يمكن تعديل حساب مدير النظام.",
		})
	}

	var req UpdateUserRequest
	if err := c.BodyParser(&req); err != nil {
		return c.Status(fiber.StatusBadRequest).JSON(fiber.Map{
			"success": false,
			"error":   "بيانات التحديث غير صالحة.",
		})
	}

	newName := curName
	if req.Name != nil && strings.TrimSpace(*req.Name) != "" {
		newName = strings.TrimSpace(*req.Name)
	}

	newEmail := curEmail
	if req.Email != nil && strings.TrimSpace(*req.Email) != "" {
		candidate := strings.ToLower(strings.TrimSpace(*req.Email))
		if candidate != strings.ToLower(curEmail) {
			var emailTaken bool
			_ = h.db.QueryRow(c.Context(), `SELECT EXISTS(SELECT 1 FROM users WHERE LOWER(email) = LOWER($1) AND id <> $2)`, candidate, targetID).Scan(&emailTaken)
			if emailTaken {
				return c.Status(fiber.StatusConflict).JSON(fiber.Map{
					"success": false,
					"error":   "البريد الإلكتروني مستخدم لحساب آخر.",
				})
			}
			newEmail = candidate
		}
	}

	newRole := curRole
	if req.Role != nil {
		r := strings.ToLower(strings.TrimSpace(*req.Role))
		if r == "admin" || r == "supervisor" {
			if r == "admin" && (actorAccess == nil || actorAccess.Role != "admin") {
				return c.Status(fiber.StatusForbidden).JSON(fiber.Map{
					"success": false,
					"error":   "فقط مدير النظام يمكنه منح دور مدير.",
				})
			}
			newRole = r
		}
	}

	newActive := curActive
	if req.IsActive != nil {
		newActive = *req.IsActive
	}

	// Prevent self-deactivation or demoting/deactivating the last active admin
	if targetID == actorID && !newActive {
		return c.Status(fiber.StatusBadRequest).JSON(fiber.Map{
			"success": false,
			"error":   "لا يمكنك تعطيل حسابك الشخصي.",
		})
	}
	if curRole == "admin" && (newRole != "admin" || !newActive) {
		var otherAdmins int
		_ = h.db.QueryRow(c.Context(), `
			SELECT COUNT(*) FROM users
			WHERE company_id = $1 AND role = 'admin' AND is_active = true AND id <> $2
		`, companyID, targetID).Scan(&otherAdmins)
		if otherAdmins == 0 {
			return c.Status(fiber.StatusBadRequest).JSON(fiber.Map{
				"success": false,
				"error":   "لا يمكن تعطيل أو تخفيض صلاحيات آخر مدير نشط في النظام.",
			})
		}
	}

	curPerms, curBranches := middleware.ParsePermissionsJSON(curPermsRaw)
	finalPerms := curPerms
	if req.Permissions != nil {
		// Prevent a non-admin from editing their own permissions
		if targetID == actorID && (actorAccess == nil || actorAccess.Role != "admin") {
			return c.Status(fiber.StatusForbidden).JSON(fiber.Map{
				"success": false,
				"error":   "لا يمكنك تعديل صلاحياتك بنفسك.",
			})
		}
		finalPerms = req.Permissions
	}

	finalBranches := curBranches
	if newRole == "admin" {
		finalBranches = []string{}
	} else if req.AllowedBranchIDs != nil {
		finalBranches = h.sanitizeAllowedBranches(c, companyID, *req.AllowedBranchIDs)
	}
	permsJSON := middleware.BuildPermissionsJSON(finalPerms, finalBranches)

	var u UserDTO
	var rawPerms string
	if req.Password != nil && strings.TrimSpace(*req.Password) != "" {
		pwd := strings.TrimSpace(*req.Password)
		if len(pwd) < 6 {
			return c.Status(fiber.StatusBadRequest).JSON(fiber.Map{
				"success": false,
				"error":   "كلمة المرور يجب أن تكون 6 أحرف على الأقل.",
			})
		}
		hashBytes, err := bcrypt.GenerateFromPassword([]byte(pwd), bcrypt.DefaultCost)
		if err != nil {
			return c.Status(fiber.StatusInternalServerError).JSON(fiber.Map{
				"success": false,
				"error":   "تعذر تشفير كلمة المرور.",
			})
		}
		err = h.db.QueryRow(c.Context(), `
			UPDATE users
			SET name = $1, email = $2, password_hash = $3, role = $4, permissions = $5::jsonb, is_active = $6, updated_at = NOW()
			WHERE id = $7 AND company_id = $8
			RETURNING id, company_id, name, email, role, COALESCE(permissions::text, '{}'), is_active, created_at, updated_at
		`, newName, newEmail, string(hashBytes), newRole, permsJSON, newActive, targetID, companyID).Scan(
			&u.ID, &u.CompanyID, &u.Name, &u.Email, &u.Role, &rawPerms, &u.IsActive, &u.CreatedAt, &u.UpdatedAt,
		)
		if err != nil {
			return c.Status(fiber.StatusInternalServerError).JSON(fiber.Map{"success": false, "error": err.Error()})
		}
	} else {
		err = h.db.QueryRow(c.Context(), `
			UPDATE users
			SET name = $1, email = $2, role = $3, permissions = $4::jsonb, is_active = $5, updated_at = NOW()
			WHERE id = $6 AND company_id = $7
			RETURNING id, company_id, name, email, role, COALESCE(permissions::text, '{}'), is_active, created_at, updated_at
		`, newName, newEmail, newRole, permsJSON, newActive, targetID, companyID).Scan(
			&u.ID, &u.CompanyID, &u.Name, &u.Email, &u.Role, &rawPerms, &u.IsActive, &u.CreatedAt, &u.UpdatedAt,
		)
		if err != nil {
			return c.Status(fiber.StatusInternalServerError).JSON(fiber.Map{"success": false, "error": err.Error()})
		}
	}

	u.Permissions, u.AllowedBranchIDs = middleware.ParsePermissionsJSON(rawPerms)
	if u.Role == "admin" || u.AllowedBranchIDs == nil {
		u.AllowedBranchIDs = []string{}
	}

	return c.JSON(fiber.Map{
		"success": true,
		"data":    u,
	})
}

// ToggleStatus activates or deactivates a supervisor immediately.
func (h *Handler) ToggleStatus(c *fiber.Ctx) error {
	targetID := c.Params("id")
	companyID := c.Locals("company_id").(string)
	actorID, _ := c.Locals("user_id").(string)
	actorAccess := middleware.GetUserAccess(c)

	if targetID == actorID {
		return c.Status(fiber.StatusBadRequest).JSON(fiber.Map{
			"success": false,
			"error":   "لا يمكنك تعطيل حسابك الشخصي.",
		})
	}

	var body struct {
		IsActive bool `json:"is_active"`
	}
	if err := c.BodyParser(&body); err != nil {
		return c.Status(fiber.StatusBadRequest).JSON(fiber.Map{"success": false, "error": "بيانات غير صالحة."})
	}

	var curRole string
	err := h.db.QueryRow(c.Context(), `SELECT role FROM users WHERE id = $1 AND company_id = $2`, targetID, companyID).Scan(&curRole)
	if err != nil {
		return c.Status(fiber.StatusNotFound).JSON(fiber.Map{"success": false, "error": "المشرف غير موجود."})
	}

	if curRole == "admin" && (actorAccess == nil || actorAccess.Role != "admin") {
		return c.Status(fiber.StatusForbidden).JSON(fiber.Map{"success": false, "error": "لا يمكن تعديل حالة مدير النظام."})
	}

	if curRole == "admin" && !body.IsActive {
		var otherAdmins int
		_ = h.db.QueryRow(c.Context(), `
			SELECT COUNT(*) FROM users WHERE company_id = $1 AND role = 'admin' AND is_active = true AND id <> $2
		`, companyID, targetID).Scan(&otherAdmins)
		if otherAdmins == 0 {
			return c.Status(fiber.StatusBadRequest).JSON(fiber.Map{
				"success": false,
				"error":   "لا يمكن تعطيل آخر مدير نشط في النظام.",
			})
		}
	}

	_, err = h.db.Exec(c.Context(), `UPDATE users SET is_active = $1, updated_at = NOW() WHERE id = $2 AND company_id = $3`, body.IsActive, targetID, companyID)
	if err != nil {
		return c.Status(fiber.StatusInternalServerError).JSON(fiber.Map{"success": false, "error": err.Error()})
	}

	return c.JSON(fiber.Map{
		"success":   true,
		"is_active": body.IsActive,
	})
}

// Delete permanently removes a supervisor account.
func (h *Handler) Delete(c *fiber.Ctx) error {
	targetID := c.Params("id")
	companyID := c.Locals("company_id").(string)
	actorID, _ := c.Locals("user_id").(string)
	actorAccess := middleware.GetUserAccess(c)

	if targetID == actorID {
		return c.Status(fiber.StatusBadRequest).JSON(fiber.Map{
			"success": false,
			"error":   "لا يمكنك حذف حسابك الشخصي.",
		})
	}

	var curRole string
	err := h.db.QueryRow(c.Context(), `SELECT role FROM users WHERE id = $1 AND company_id = $2`, targetID, companyID).Scan(&curRole)
	if err != nil {
		return c.Status(fiber.StatusNotFound).JSON(fiber.Map{"success": false, "error": "المشرف غير موجود."})
	}

	if curRole == "admin" && (actorAccess == nil || actorAccess.Role != "admin") {
		return c.Status(fiber.StatusForbidden).JSON(fiber.Map{"success": false, "error": "لا يمكن حذف مدير النظام."})
	}

	if curRole == "admin" {
		var otherAdmins int
		_ = h.db.QueryRow(c.Context(), `
			SELECT COUNT(*) FROM users WHERE company_id = $1 AND role = 'admin' AND is_active = true AND id <> $2
		`, companyID, targetID).Scan(&otherAdmins)
		if otherAdmins == 0 {
			return c.Status(fiber.StatusBadRequest).JSON(fiber.Map{
				"success": false,
				"error":   "لا يمكن حذف آخر مدير نشط في النظام.",
			})
		}
	}

	res, err := h.db.Exec(c.Context(), `DELETE FROM users WHERE id = $1 AND company_id = $2`, targetID, companyID)
	if err != nil {
		return c.Status(fiber.StatusInternalServerError).JSON(fiber.Map{"success": false, "error": err.Error()})
	}
	if res.RowsAffected() == 0 {
		return c.Status(fiber.StatusNotFound).JSON(fiber.Map{"success": false, "error": "المشرف غير موجود."})
	}

	return c.JSON(fiber.Map{
		"success": true,
		"message": "تم حذف المشرف بنجاح.",
	})
}
