package product

import (
	"context"
	"database/sql"
	"encoding/json"
	"net/http"
	"strings"
	"time"
)

func (a *App) jsonRows(ctx context.Context, query string, args ...any) ([]object, error) {
	rows, err := a.DB.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []object{}
	for rows.Next() {
		var raw []byte
		var item object
		if err = rows.Scan(&raw); err != nil {
			return nil, err
		}
		if err = json.Unmarshal(raw, &item); err != nil {
			return nil, err
		}
		out = append(out, item)
	}
	return out, rows.Err()
}
func (a *App) listJSON(w http.ResponseWriter, r *http.Request, query string, args ...any) {
	items, err := a.jsonRows(r.Context(), query, args...)
	if err != nil {
		problem(w, 503, "读取失败")
		return
	}
	respond(w, 200, items)
}
func mutation(w http.ResponseWriter, result sql.Result, err error) bool {
	if err != nil {
		problem(w, 503, "操作失败，请重试")
		return false
	}
	n, _ := result.RowsAffected()
	if n == 0 {
		problem(w, 404, "记录不存在或已处理")
		return false
	}
	return true
}
func (a *App) teams(w http.ResponseWriter, r *http.Request, u User) {
	parts := strings.Split(strings.TrimPrefix(r.URL.Path, "/api/teams"), "/")
	ctx := r.Context()
	if len(parts) == 1 {
		if r.Method == "GET" {
			a.listJSON(w, r, `SELECT json_build_object('id',t.id,'name',t.name,'slug',t.slug,'myRole',m.role,'memberCount',(SELECT count(*) FROM product_team_members WHERE team_id=t.id),'projectCount',(SELECT count(*) FROM product_projects WHERE team_id=t.id)) FROM product_teams t JOIN product_team_members m ON m.team_id=t.id WHERE m.user_id=$1 ORDER BY t.name`, u.ID)
			return
		}
		if r.Method == "POST" {
			var in struct {
				Name string `json:"name"`
				Slug string `json:"slug"`
			}
			if !body(w, r, &in) {
				return
			}
			in.Name = strings.TrimSpace(in.Name)
			if in.Name == "" || len(in.Name) > 200 {
				problem(w, 400, "团队名称无效")
				return
			}
			id := randomID()
			if in.Slug == "" {
				in.Slug = id
			}
			if len(in.Slug) > 100 {
				problem(w, 400, "标识过长")
				return
			}
			tx, err := a.DB.BeginTx(ctx, nil)
			if err != nil {
				problem(w, 503, "创建失败")
				return
			}
			defer tx.Rollback()
			_, err = tx.ExecContext(ctx, `INSERT INTO product_teams(id,name,slug,created_by) VALUES($1,$2,$3,$4)`, id, in.Name, in.Slug, u.ID)
			if err == nil {
				_, err = tx.ExecContext(ctx, `INSERT INTO product_team_members(team_id,user_id,role) VALUES($1,$2,'owner')`, id, u.ID)
			}
			if err != nil || tx.Commit() != nil {
				problem(w, 409, "团队标识重复或创建失败")
				return
			}
			respond(w, 201, object{"id": id, "name": in.Name})
			return
		}
		problem(w, 405, "method not allowed")
		return
	}
	id := parts[1]
	role, err := a.teamRole(ctx, id, u)
	if err != nil {
		problem(w, 503, "读取权限失败")
		return
	}
	if !require(w, role != "") {
		return
	}
	manage := role == "owner" || role == "admin"
	if len(parts) == 2 {
		if r.Method == "PATCH" {
			if !require(w, manage) {
				return
			}
			var in struct {
				Name string `json:"name"`
				Slug string `json:"slug"`
			}
			if !body(w, r, &in) {
				return
			}
			if strings.TrimSpace(in.Name) == "" || len(in.Name) > 200 || len(in.Slug) > 100 {
				problem(w, 400, "团队信息无效")
				return
			}
			res, e := a.DB.ExecContext(ctx, `UPDATE product_teams SET name=$1,slug=COALESCE(NULLIF($2,''),slug),updated_at=now() WHERE id=$3`, in.Name, in.Slug, id)
			if mutation(w, res, e) {
				respond(w, 200, object{"ok": true})
			}
			return
		}
		if r.Method == "DELETE" {
			if !require(w, role == "owner") {
				return
			}
			tx, e := a.DB.BeginTx(ctx, nil)
			if e != nil {
				problem(w, 503, "删除失败")
				return
			}
			defer tx.Rollback()
			_, e = tx.ExecContext(ctx, `DELETE FROM product_invitations WHERE resource_type='team' AND resource_id=$1`, id)
			if e == nil {
				_, e = tx.ExecContext(ctx, `UPDATE product_projects SET visibility='private',revision=revision+1,updated_at=now() WHERE team_id=$1`, id)
			}
			if e == nil {
				_, e = tx.ExecContext(ctx, `DELETE FROM product_teams WHERE id=$1`, id)
			}
			if e != nil || tx.Commit() != nil {
				problem(w, 503, "删除失败")
				return
			}
			respond(w, 200, object{"ok": true})
			return
		}
	}
	if len(parts) == 3 && parts[2] == "invitations" {
		if require(w, manage) {
			a.invitations(w, r, u, "team", id)
		}
		return
	}
	if len(parts) >= 3 && parts[2] == "members" {
		if len(parts) == 3 && r.Method == "GET" {
			a.listJSON(w, r, `SELECT json_build_object('userId',u.id,'name',u.name,'email',u.email,'role',m.role) FROM product_team_members m JOIN product_users u ON u.id=m.user_id WHERE m.team_id=$1 ORDER BY m.created_at`, id)
			return
		}
		if len(parts) == 4 && (r.Method == "PATCH" || r.Method == "DELETE") {
			if !require(w, manage) {
				return
			}
			target := parts[3]
			var desired string
			if r.Method == "PATCH" {
				var in struct {
					Role string `json:"role"`
				}
				if !body(w, r, &in) {
					return
				}
				desired = in.Role
				if desired != "admin" && desired != "member" {
					problem(w, 400, "角色无效")
					return
				}
				if desired == "admin" && !require(w, role == "owner") {
					return
				}
			}
			// Owners are immutable here. Admins may manage ordinary members only.
			query := `DELETE FROM product_team_members WHERE team_id=$1 AND user_id=$2 AND role<>'owner' AND (role='member' OR $3)`
			args := []any{id, target, role == "owner"}
			if r.Method == "PATCH" {
				query = `UPDATE product_team_members SET role=$4 WHERE team_id=$1 AND user_id=$2 AND role<>'owner' AND (role='member' OR $3)`
				args = append(args, desired)
			}
			res, e := a.DB.ExecContext(ctx, query, args...)
			if mutation(w, res, e) {
				respond(w, 200, object{"ok": true})
			}
			return
		}
	}
	problem(w, 405, "method not allowed")
}
func invitationRole(kind, role string) bool {
	if kind == "team" {
		return role == "admin" || role == "member"
	}
	return validProjectRole(role) && role != "owner"
}
func (a *App) invitations(w http.ResponseWriter, r *http.Request, u User, kind, id string) {
	if r.Method == "GET" {
		a.listJSON(w, r, `SELECT json_build_object('id',id,'email',email_normalized,'role',role,'message',message,'status',CASE WHEN status='pending' AND expires_at<=now() THEN 'expired' ELSE status END,'expiresAt',expires_at,'createdAt',created_at) FROM product_invitations WHERE resource_type=$1 AND resource_id=$2 ORDER BY created_at DESC`, kind, id)
		return
	}
	if r.Method == "POST" {
		var in struct {
			Email   string `json:"email"`
			Role    string `json:"role"`
			Message string `json:"message"`
		}
		if !body(w, r, &in) {
			return
		}
		if !invitationRole(kind, in.Role) || len(in.Email) > 254 || len(in.Message) > 4000 {
			problem(w, 400, "邀请参数无效")
			return
		}
		if kind == "team" && in.Role == "admin" {
			role, e := a.teamRole(r.Context(), id, u)
			if e != nil || !require(w, role == "owner") {
				return
			}
		}
		token, inv := randomID(), randomID()
		expires := time.Now().Add(7 * 24 * time.Hour)
		_, err := a.DB.ExecContext(r.Context(), `INSERT INTO product_invitations(id,token_hash,resource_type,resource_id,email_normalized,role,invited_by,message,expires_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`, inv, digest(token), kind, id, strings.ToLower(strings.TrimSpace(in.Email)), in.Role, u.ID, in.Message, expires)
		if err != nil {
			problem(w, 503, "邀请创建失败")
			return
		}
		respond(w, 201, object{"id": inv, "token": token, "url": a.Public + "/panel?invite=" + token, "expiresAt": expires})
		return
	}
	problem(w, 405, "method not allowed")
}
func (a *App) canInviteResource(ctx context.Context, u User, kind, id string) bool {
	if kind == "team" {
		role, e := a.teamRole(ctx, id, u)
		return e == nil && (role == "owner" || role == "admin")
	}
	p, e := a.loadProject(ctx, id)
	if e != nil {
		return false
	}
	access, e := a.resolveAccess(ctx, u, p)
	return e == nil && access.CanInvite && !p.Archived
}
func (a *App) invitationRoute(w http.ResponseWriter, r *http.Request, u User) {
	parts := strings.Split(strings.TrimPrefix(r.URL.Path, "/api/invitations/"), "/")
	ctx := r.Context()
	if len(parts) == 2 && parts[1] == "accept" && r.Method == "POST" {
		tx, err := a.DB.BeginTx(ctx, nil)
		if err != nil {
			problem(w, 503, "接受失败")
			return
		}
		defer tx.Rollback()
		var id, kind, resource, email, role, inviter string
		err = tx.QueryRowContext(ctx, `SELECT id,resource_type,resource_id,email_normalized,role,invited_by FROM product_invitations WHERE token_hash=$1 AND status='pending' AND expires_at>now() FOR UPDATE`, digest(parts[0])).Scan(&id, &kind, &resource, &email, &role, &inviter)
		if err != nil {
			problem(w, 404, "邀请不存在、已使用或已过期")
			return
		}
		if email != "" && !strings.EqualFold(email, strings.TrimSpace(u.Email)) {
			problem(w, 403, "请使用受邀邮箱登录")
			return
		}
		// Recheck the inviter's current authority; revoked membership cannot leave valid invitations behind.
		var sender User
		sender.ID = inviter
		if a.DB.QueryRowContext(ctx, `SELECT role FROM product_users WHERE id=$1 AND enabled`, inviter).Scan(&sender.Role) != nil || !a.canInviteResource(ctx, sender, kind, resource) {
			problem(w, 403, "邀请者已失去邀请权限")
			return
		}
		if kind == "team" {
			_, err = tx.ExecContext(ctx, `INSERT INTO product_team_members(team_id,user_id,role) VALUES($1,$2,$3) ON CONFLICT DO NOTHING`, resource, u.ID, role)
		} else {
			_, err = tx.ExecContext(ctx, `INSERT INTO product_project_members(project_id,user_id,role) VALUES($1,$2,$3) ON CONFLICT DO NOTHING`, resource, u.ID, role)
		}
		if err == nil {
			_, err = tx.ExecContext(ctx, `UPDATE product_invitations SET status='accepted',accepted_by=$1,accepted_at=now() WHERE id=$2`, u.ID, id)
		}
		if err != nil || tx.Commit() != nil {
			problem(w, 503, "接受邀请失败")
			return
		}
		if kind == "project" {
			a.publish(ctx, resource, "project", "members.updated", object{})
		}
		respond(w, 200, object{"resourceType": kind, "resourceId": resource})
		return
	}
	if !(len(parts) == 1 && r.Method == "DELETE" || len(parts) == 2 && parts[1] == "resend" && r.Method == "POST") {
		problem(w, 405, "method not allowed")
		return
	}
	var kind, resource, role string
	if a.DB.QueryRowContext(ctx, `SELECT resource_type,resource_id,role FROM product_invitations WHERE id=$1`, parts[0]).Scan(&kind, &resource, &role) != nil {
		problem(w, 404, "邀请不存在")
		return
	}
	if !require(w, a.canInviteResource(ctx, u, kind, resource)) {
		return
	}
	if kind == "team" && role == "admin" {
		tr, e := a.teamRole(ctx, resource, u)
		if e != nil || !require(w, tr == "owner") {
			return
		}
	}
	if r.Method == "DELETE" {
		res, e := a.DB.ExecContext(ctx, `UPDATE product_invitations SET status='revoked' WHERE id=$1 AND status IN ('pending','expired')`, parts[0])
		if mutation(w, res, e) {
			respond(w, 200, object{"ok": true})
		}
		return
	}
	token := randomID()
	res, e := a.DB.ExecContext(ctx, `UPDATE product_invitations SET token_hash=$1,status='pending',expires_at=now()+interval '7 days',invited_by=$3 WHERE id=$2 AND status IN ('pending','expired')`, digest(token), parts[0], u.ID)
	if mutation(w, res, e) {
		respond(w, 200, object{"token": token, "url": a.Public + "/panel?invite=" + token})
	}
}
