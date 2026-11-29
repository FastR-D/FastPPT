package product

import (
	"context"
	"database/sql"
	"encoding/json"
	"net/http"
	"os"
	"strings"
)

// Retained for internal callers; all user-facing paths use resolveAccess.
func (a *App) project(ctx context.Context, id, user string) (Project, error) {
	p, err := a.loadProject(ctx, id)
	if err != nil {
		return p, err
	}
	var u User
	u.ID = user
	if err = a.DB.QueryRowContext(ctx, `SELECT role FROM product_users WHERE id=$1`, user).Scan(&u.Role); err != nil {
		return p, err
	}
	p.ProjectAccess, err = a.resolveAccess(ctx, u, p)
	if err == nil && !p.HasAccess {
		err = sql.ErrNoRows
	}
	return p, err
}
func (a *App) projects(w http.ResponseWriter, r *http.Request, u User) {
	ctx := r.Context()
	if r.Method == "GET" {
		scope := r.URL.Query().Get("scope")
		if scope == "" {
			scope = "all"
		}
		if !strings.Contains("|all|personal|team|shared|archived|site|", "|"+scope+"|") {
			problem(w, 400, "项目范围无效")
			return
		}
		if scope == "site" && !require(w, u.Role == "admin") {
			return
		}
		rows, err := a.DB.QueryContext(ctx, projectSelect+` WHERE p.owner_id=$1 OR $2 OR EXISTS(SELECT 1 FROM product_project_members m WHERE m.project_id=p.id AND m.user_id=$1) OR EXISTS(SELECT 1 FROM product_team_members m WHERE m.team_id=p.team_id AND m.user_id=$1 AND (m.role IN ('owner','admin') OR p.visibility='team')) ORDER BY p.updated_at DESC`, u.ID, u.Role == "admin")
		if err != nil {
			problem(w, 503, "读取项目失败")
			return
		}
		candidates := []Project{}
		for rows.Next() {
			p, e := scanProject(rows)
			if e != nil {
				rows.Close()
				problem(w, 503, "读取项目失败")
				return
			}
			candidates = append(candidates, p)
		}
		err = rows.Err()
		rows.Close()
		if err != nil {
			problem(w, 503, "读取项目失败")
			return
		}
		items := []Project{}
		for _, p := range candidates {
			access, e := a.resolveAccess(ctx, u, p)
			if e != nil {
				problem(w, 503, "读取权限失败")
				return
			}
			p.ProjectAccess = access
			keep := scope == "all" || scope == "site" || scope == "archived" && p.Archived || !p.Archived && (scope == "personal" && p.TeamID == "" && p.OwnerID == u.ID || scope == "team" && p.TeamID != "" || scope == "shared" && p.OwnerID != u.ID)
			if keep && access.HasAccess {
				items = append(items, p)
			}
		}
		respond(w, 200, items)
		return
	}
	if r.Method == "POST" {
		var in struct {
			Name       string `json:"name"`
			TeamID     string `json:"teamId"`
			Visibility string `json:"visibility"`
		}
		if !body(w, r, &in) {
			return
		}
		in.Name = strings.TrimSpace(in.Name)
		if in.Visibility == "" {
			in.Visibility = "private"
		}
		if in.Name == "" || len(in.Name) > 200 || !validVisibility(in.Visibility) {
			problem(w, 400, "项目名称或可见性无效")
			return
		}
		if !a.canAssignTeam(w, r, u, in.TeamID) {
			return
		}
		id := randomID()
		_, err := a.DB.ExecContext(ctx, `INSERT INTO product_projects(id,owner_id,name,team_id,visibility) VALUES($1,$2,$3,NULLIF($4,''),$5)`, id, u.ID, in.Name, in.TeamID, in.Visibility)
		if err != nil {
			problem(w, 503, "创建失败")
			return
		}
		p, err := a.project(ctx, id, u.ID)
		if err != nil {
			problem(w, 503, "读取失败")
			return
		}
		a.recordActivity(u, "portal", "documents_created", 1, id)
		respond(w, 201, p)
		return
	}
	problem(w, 405, "method not allowed")
}
func validVisibility(s string) bool { return s == "private" || s == "team" }
func (a *App) canAssignTeam(w http.ResponseWriter, r *http.Request, u User, id string) bool {
	if id == "" {
		return true
	}
	role, err := a.teamRole(r.Context(), id, u)
	if err != nil {
		problem(w, 503, "读取团队失败")
		return false
	}
	return require(w, role == "owner" || role == "admin")
}
func (a *App) projectRoute(w http.ResponseWriter, r *http.Request, u User, p Project) {
	if r.Method == "GET" {
		respond(w, 200, p)
		return
	}
	if !require(w, p.CanManage || r.Method == "PUT" && p.CanWrite && !p.Archived) {
		return
	}
	if r.Method == "DELETE" {
		unlock := a.lockFiles(p.ID)
		defer unlock()
		tx, err := a.DB.BeginTx(r.Context(), nil)
		if err != nil {
			problem(w, 503, "删除失败")
			return
		}
		defer tx.Rollback()
		for _, table := range []string{"product_events", "product_records", "product_harness_resources"} {
			if _, err = tx.ExecContext(r.Context(), "DELETE FROM "+table+" WHERE project_id=$1", p.ID); err != nil {
				problem(w, 503, "删除失败")
				return
			}
		}
		if _, err = tx.ExecContext(r.Context(), `DELETE FROM product_invitations WHERE resource_type='project' AND resource_id=$1`, p.ID); err == nil {
			_, err = tx.ExecContext(r.Context(), `DELETE FROM product_projects WHERE id=$1`, p.ID)
		}
		if err != nil || tx.Commit() != nil {
			problem(w, 503, "删除失败")
			return
		}
		if a.render != nil {
			a.render.stop(p.ID)
		}
		dir, err := a.workspaceDir(p.ID)
		if err == nil {
			err = os.RemoveAll(dir)
		}
		if err != nil {
			problem(w, 503, "项目已删除，渲染缓存清理失败")
			return
		}
		respond(w, 200, object{"ok": true})
		return
	}
	if r.Method == "PUT" {
		var in struct {
			Name       string          `json:"name"`
			Revision   int             `json:"revision"`
			Payload    json.RawMessage `json:"payload"`
			Archived   bool            `json:"archived"`
			Visibility string          `json:"visibility"`
		}
		if !body(w, r, &in) {
			return
		}
		if in.Payload == nil {
			in.Payload = p.Payload
		}
		if in.Visibility == "" {
			in.Visibility = p.Visibility
		}
		if !require(w, p.CanManage || in.Archived == p.Archived && in.Visibility == p.Visibility) {
			return
		}
		if strings.TrimSpace(in.Name) == "" || len(in.Name) > 200 || !validPresentationPayload(in.Payload) || !validVisibility(in.Visibility) {
			problem(w, 400, "项目内容无效")
			return
		}
		result, err := a.DB.ExecContext(r.Context(), `UPDATE product_projects SET name=$1,payload=$2,archived=$3,visibility=$4,revision=revision+1,updated_at=now() WHERE id=$5 AND revision=$6`, in.Name, in.Payload, in.Archived, in.Visibility, p.ID, in.Revision)
		if err != nil {
			problem(w, 503, "保存失败")
			return
		}
		n, _ := result.RowsAffected()
		if n == 0 {
			problem(w, 409, "项目已更新，请刷新后重试")
			return
		}
		next, err := a.project(r.Context(), p.ID, u.ID)
		if err != nil {
			problem(w, 503, "读取失败")
			return
		}
		a.publish(r.Context(), p.ID, "project", "project.updated", object{})
		respond(w, 200, next)
		return
	}
	problem(w, 405, "method not allowed")
}
func (a *App) transfer(w http.ResponseWriter, r *http.Request, u User, p Project) {
	if r.Method != "POST" {
		problem(w, 405, "method not allowed")
		return
	}
	if !require(w, p.CanManage) {
		return
	}
	var in struct {
		TeamID     string `json:"teamId"`
		Visibility string `json:"visibility"`
	}
	if !body(w, r, &in) {
		return
	}
	if in.Visibility == "" {
		in.Visibility = "private"
	}
	if !validVisibility(in.Visibility) {
		problem(w, 400, "可见性无效")
		return
	}
	if !a.canAssignTeam(w, r, u, in.TeamID) {
		return
	}
	_, err := a.DB.ExecContext(r.Context(), `UPDATE product_projects SET team_id=NULLIF($1,''),visibility=$2,updated_at=now(),revision=revision+1 WHERE id=$3`, in.TeamID, in.Visibility, p.ID)
	if err != nil {
		problem(w, 503, "转移失败")
		return
	}
	a.publish(r.Context(), p.ID, "project", "project.updated", object{})
	respond(w, 200, object{"ok": true})
}
