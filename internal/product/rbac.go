package product

import (
	"context"
	"database/sql"
	"errors"
	"net/http"
	"strings"
)

type ProjectAccess struct {
	Archived         bool   `json:"archived"`
	HasAccess        bool   `json:"hasAccess"`
	ProjectID        string `json:"projectId"`
	ProjectName      string `json:"projectName"`
	MyRole           string `json:"myRole"`
	CanRead          bool   `json:"canRead"`
	CanWrite         bool   `json:"canWrite"`
	CanComment       bool   `json:"canComment"`
	CanInvite        bool   `json:"canInvite"`
	CanManage        bool   `json:"canManage"`
	CanUseHarness    bool   `json:"canUseHarness"`
	CanRequestAccess bool   `json:"canRequestAccess"`
}

func effectiveRole(u User, p Project, explicit, team string) string {
	if u.Role == "admin" || p.OwnerID == u.ID {
		return "owner"
	}
	if validProjectRole(explicit) {
		return explicit
	}
	if p.TeamID != "" {
		if team == "owner" || team == "admin" {
			return "maintainer"
		}
		if team == "member" && p.Visibility == "team" {
			return "viewer"
		}
	}
	return ""
}
func validProjectRole(role string) bool {
	return role == "owner" || role == "maintainer" || role == "editor" || role == "commenter" || role == "viewer"
}
func accessFor(p Project, role string) ProjectAccess {
	read := validProjectRole(role)
	write := role == "owner" || role == "maintainer" || role == "editor"
	return ProjectAccess{Archived: p.Archived, HasAccess: read, ProjectID: p.ID, ProjectName: p.Name, MyRole: role, CanRead: read, CanWrite: write, CanComment: write || role == "commenter", CanInvite: role == "owner" || role == "maintainer", CanManage: role == "owner", CanUseHarness: write, CanRequestAccess: !read && !p.Archived}
}
func (a *App) resolveAccess(ctx context.Context, u User, p Project) (ProjectAccess, error) {
	var explicit, team string
	err := a.DB.QueryRowContext(ctx, `SELECT COALESCE((SELECT role FROM product_project_members WHERE project_id=$1 AND user_id=$2),''),COALESCE((SELECT role FROM product_team_members WHERE team_id=$3 AND user_id=$2),'')`, p.ID, u.ID, p.TeamID).Scan(&explicit, &team)
	return accessFor(p, effectiveRole(u, p, explicit, team)), err
}

const projectSelect = `SELECT p.id,p.name,p.revision,p.payload,p.updated_at,p.archived,p.owner_id,u.name,COALESCE(p.team_id,''),COALESCE(t.name,''),p.visibility,(SELECT count(*) FROM product_project_members m WHERE m.project_id=p.id AND m.user_id<>p.owner_id)+1 FROM product_projects p JOIN product_users u ON u.id=p.owner_id LEFT JOIN product_teams t ON t.id=p.team_id`

func scanProject(row interface{ Scan(...any) error }) (p Project, err error) {
	err = row.Scan(&p.ID, &p.Name, &p.Revision, &p.Payload, &p.UpdatedAt, &p.Archived, &p.OwnerID, &p.OwnerName, &p.TeamID, &p.TeamName, &p.Visibility, &p.MemberCount)
	return
}
func (a *App) loadProject(ctx context.Context, id string) (Project, error) {
	return scanProject(a.DB.QueryRowContext(ctx, projectSelect+` WHERE p.id=$1`, id))
}
func (a *App) teamRole(ctx context.Context, id string, u User) (string, error) {
	var role string
	err := a.DB.QueryRowContext(ctx, `SELECT role FROM product_team_members WHERE team_id=$1 AND user_id=$2`, id, u.ID).Scan(&role)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	return role, err
}
func require(w http.ResponseWriter, allowed bool) bool {
	if !allowed {
		problem(w, 403, "当前角色没有此操作权限")
	}
	return allowed
}
func gatewayAllowed(access ProjectAccess, method, path string) bool {
	if method == "GET" || method == "HEAD" {
		return access.CanRead
	}
	if readOnlyRenderAction(method, path) {
		return access.CanRead
	}
	if strings.HasPrefix(path, "api/v1/sessions") || strings.HasPrefix(path, "api/v1/approvals") || strings.HasPrefix(path, "api/v1/harnesses") {
		return access.CanUseHarness
	}
	return access.CanWrite
}

func readOnlyRenderAction(method, path string) bool {
	if method != "POST" {
		return false
	}
	parts := strings.Split(path, "/")
	return len(parts) == 6 && parts[0] == "api" && parts[1] == "v1" && parts[2] == "decks" && parts[4] == "preview" && (parts[5] == "start" || parts[5] == "stop" || parts[5] == "restart") || len(parts) == 5 && parts[0] == "api" && parts[1] == "v1" && parts[2] == "decks" && parts[4] == "validate"
}
