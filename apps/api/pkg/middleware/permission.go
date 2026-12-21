package middleware

import (
	"encoding/json"
	"strings"

	"github.com/gofiber/fiber/v2"
	"github.com/jackc/pgx/v5/pgxpool"
)

const AllowedBranchesMetaKey = "_allowed_branch_ids"

// UserAccess represents the live authorization state loaded from PostgreSQL.
type UserAccess struct {
	UserID           string
	CompanyID        string
	Role             string
	IsActive         bool
	Permissions      map[string]bool
	AllowedBranchIDs []string
}

// ParsePermissionsJSON parses the users.permissions JSONB column into
// a flat boolean permission map and an optional list of allowed branch UUIDs.
func ParsePermissionsJSON(raw string) (map[string]bool, []string) {
	perms := make(map[string]bool)
	var branches []string

	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || trimmed == "{}" || trimmed == "null" {
		return perms, branches
	}

	var rawMap map[string]interface{}
	if err := json.Unmarshal([]byte(trimmed), &rawMap); err != nil {
		return perms, branches
	}

	for k, v := range rawMap {
		if k == AllowedBranchesMetaKey {
			if arr, ok := v.([]interface{}); ok {
				for _, item := range arr {
					if s, ok := item.(string); ok {
						s = strings.TrimSpace(s)
						if len(s) == 36 {
							branches = append(branches, s)
						}
					}
				}
			}
			continue
		}
		if b, ok := v.(bool); ok {
			perms[k] = b
		}
	}

	return perms, branches
}

// BuildPermissionsJSON serializes boolean permissions and optional allowed branch IDs
// into a single JSON string stored in users.permissions (JSONB).
func BuildPermissionsJSON(perms map[string]bool, allowedBranchIDs []string) string {
	out := make(map[string]interface{}, len(perms)+1)
	for k, v := range perms {
		if k == AllowedBranchesMetaKey || strings.TrimSpace(k) == "" {
			continue
		}
		out[k] = v
	}

	cleanBranches := make([]string, 0, len(allowedBranchIDs))
	seen := make(map[string]struct{}, len(allowedBranchIDs))
	for _, b := range allowedBranchIDs {
		b = strings.TrimSpace(b)
		if len(b) == 36 {
			if _, ok := seen[b]; !ok {
				seen[b] = struct{}{}
				cleanBranches = append(cleanBranches, b)
			}
		}
	}
	if len(cleanBranches) > 0 {
		out[AllowedBranchesMetaKey] = cleanBranches
	}

	encoded, err := json.Marshal(out)
	if err != nil {
		return "{}"
	}
	return string(encoded)
}

// LoadUserAccess loads the live role, is_active flag, permissions, and allowed branches
// from PostgreSQL so revoked permissions or deactivated accounts take effect immediately.
func LoadUserAccess(db *pgxpool.Pool) fiber.Handler {
	return func(c *fiber.Ctx) error {
		userID, _ := c.Locals("user_id").(string)
		companyID, _ := c.Locals("company_id").(string)
		if userID == "" {
			return c.Status(fiber.StatusUnauthorized).JSON(fiber.Map{
				"success": false,
				"error":   "غير مصرح بالوصول. يرجى تسجيل الدخول.",
			})
		}

		var role string
		var isActive bool
		var rawPerms string
		var dbCompanyID string

		err := db.QueryRow(c.Context(), `
			SELECT company_id, role, is_active, COALESCE(permissions::text, '{}')
			FROM users
			WHERE id = $1
		`, userID).Scan(&dbCompanyID, &role, &isActive, &rawPerms)
		if err != nil {
			return c.Status(fiber.StatusUnauthorized).JSON(fiber.Map{
				"success": false,
				"error":   "الحساب غير موجود أو انتهت الجلسة.",
			})
		}

		if !isActive {
			return c.Status(fiber.StatusUnauthorized).JSON(fiber.Map{
				"success": false,
				"error":   "تم تعطيل هذا الحساب. يرجى التواصل مع مدير النظام.",
			})
		}

		if companyID != "" && dbCompanyID != "" && dbCompanyID != companyID {
			return c.Status(fiber.StatusUnauthorized).JSON(fiber.Map{
				"success": false,
				"error":   "جلسة غير صالحة.",
			})
		}

		perms, allowedBranches := ParsePermissionsJSON(rawPerms)
		if role == "admin" {
			// Admins are never restricted to a subset of branches
			allowedBranches = nil
		}

		access := &UserAccess{
			UserID:           userID,
			CompanyID:        dbCompanyID,
			Role:             role,
			IsActive:         isActive,
			Permissions:      perms,
			AllowedBranchIDs: allowedBranches,
		}

		c.Locals("role", role)
		c.Locals("user_access", access)
		c.Locals("allowed_branch_ids", allowedBranches)

		return c.Next()
	}
}

// GetUserAccess retrieves the loaded UserAccess from the Fiber context.
func GetUserAccess(c *fiber.Ctx) *UserAccess {
	access, _ := c.Locals("user_access").(*UserAccess)
	return access
}

// AllowedBranches returns the restricted branch UUIDs for the current user,
// or nil if the user has access to all branches.
func AllowedBranches(c *fiber.Ctx) []string {
	access := GetUserAccess(c)
	if access == nil || access.Role == "admin" || len(access.AllowedBranchIDs) == 0 {
		return nil
	}
	return access.AllowedBranchIDs
}

// IsBranchAllowed returns true if the user can access the specified branch ID.
func IsBranchAllowed(c *fiber.Ctx, branchID string) bool {
	allowed := AllowedBranches(c)
	if len(allowed) == 0 {
		return true
	}
	for _, id := range allowed {
		if id == branchID {
			return true
		}
	}
	return false
}

// RequirePermission enforces that the current user is an admin or holds the given permission key.
func RequirePermission(perm string) fiber.Handler {
	return RequireAnyPermission(perm)
}

// RequireAnyPermission enforces that the current user is an admin or holds at least one of the given permissions.
func RequireAnyPermission(perms ...string) fiber.Handler {
	return func(c *fiber.Ctx) error {
		access := GetUserAccess(c)
		if access == nil {
			return c.Status(fiber.StatusUnauthorized).JSON(fiber.Map{
				"success": false,
				"error":   "غير مصرح بالوصول.",
			})
		}

		if access.Role == "admin" {
			return c.Next()
		}

		for _, p := range perms {
			if access.Permissions[p] {
				return c.Next()
			}
		}

		return c.Status(fiber.StatusForbidden).JSON(fiber.Map{
			"success": false,
			"error":   "ليس لديك صلاحية تنفيذ هذا الإجراء.",
		})
	}
}
