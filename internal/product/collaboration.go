package product

import (
	"context"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

type Presence struct {
	ClientID   string    `json:"clientId"`
	UserID     string    `json:"userId"`
	Name       string    `json:"name"`
	FilePath   string    `json:"filePath"`
	SlideIndex int       `json:"slideIndex"`
	SeenAt     time.Time `json:"seenAt"`
}
type presenceTracker struct {
	mu       sync.Mutex
	projects map[string]map[string]Presence
}

func (t *presenceTracker) list(project string, now time.Time) []Presence {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.listLocked(project, now)
}
func (t *presenceTracker) listLocked(project string, now time.Time) []Presence {
	out := []Presence{}
	for id, p := range t.projects[project] {
		if now.Sub(p.SeenAt) >= 35*time.Second {
			delete(t.projects[project], id)
		} else {
			out = append(out, p)
		}
	}
	if len(t.projects[project]) == 0 {
		delete(t.projects, project)
	}
	return out
}
func (t *presenceTracker) touch(project string, p Presence, now time.Time) bool {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.listLocked(project, now)
	if t.projects == nil {
		t.projects = map[string]map[string]Presence{}
	}
	if t.projects[project] == nil {
		t.projects[project] = map[string]Presence{}
	}
	old, exists := t.projects[project][p.ClientID]
	if exists && old.UserID != p.UserID {
		return false
	}
	p.SeenAt = now
	t.projects[project][p.ClientID] = p
	return true
}
func (t *presenceTracker) remove(project, client, user string) bool {
	t.mu.Lock()
	defer t.mu.Unlock()
	p, ok := t.projects[project][client]
	if !ok || p.UserID != user {
		return false
	}
	delete(t.projects[project], client)
	return true
}
func (a *App) collaborationRoute(w http.ResponseWriter, r *http.Request, u User, p Project, path string) bool {
	first := strings.Split(path, "/")[0]
	if first != "transfer" && first != "members" && first != "invitations" && first != "access-requests" && first != "shares" && first != "collaboration" && first != "comments" && first != "checkpoints" {
		return false
	}
	if p.Archived && r.Method != "GET" {
		problem(w, 409, "项目已归档")
		return true
	}
	switch first {
	case "transfer":
		a.transfer(w, r, u, p)
	case "members":
		a.members(w, r, u, p, path)
	case "invitations":
		if require(w, p.CanInvite) {
			a.invitations(w, r, u, "project", p.ID)
		}
	case "access-requests":
		a.accessRequests(w, r, u, p, path)
	case "shares":
		a.shares(w, r, u, p, path)
	case "collaboration":
		a.presenceRoute(w, r, u, p, path)
	case "comments":
		a.comments(w, r, u, p, path, "")
	case "checkpoints":
		a.checkpoints(w, r, u, p, path)
	}
	return true
}
func (a *App) presenceRoute(w http.ResponseWriter, r *http.Request, u User, p Project, path string) {
	parts := strings.Split(path, "/")
	if len(parts) < 2 || parts[1] != "presence" {
		problem(w, 404, "接口不存在")
		return
	}
	if len(parts) == 2 && r.Method == "GET" {
		respond(w, 200, a.presence.list(p.ID, time.Now()))
		return
	}
	if len(parts) == 2 && r.Method == "POST" {
		var in struct {
			ClientID   string `json:"clientId"`
			FilePath   string `json:"filePath"`
			SlideIndex int    `json:"slideIndex"`
		}
		if !body(w, r, &in) {
			return
		}
		if in.ClientID == "" || len(in.ClientID) > 100 || len(in.FilePath) > 1000 || in.SlideIndex < 0 {
			problem(w, 400, "在线状态无效")
			return
		}
		if !a.presence.touch(p.ID, Presence{ClientID: in.ClientID, UserID: u.ID, Name: u.Name, FilePath: in.FilePath, SlideIndex: in.SlideIndex}, time.Now()) {
			problem(w, 409, "客户端标识已使用")
			return
		}
	} else if len(parts) == 3 && r.Method == "DELETE" {
		a.presence.remove(p.ID, parts[2], u.ID)
	} else {
		problem(w, 405, "method not allowed")
		return
	}
	a.publish(r.Context(), p.ID, "presence", "presence.updated", object{})
	respond(w, 200, a.presence.list(p.ID, time.Now()))
}
func (a *App) members(w http.ResponseWriter, r *http.Request, u User, p Project, path string) {
	parts := strings.Split(path, "/")
	if len(parts) == 1 && r.Method == "GET" {
		a.listJSON(w, r, `SELECT json_build_object('userId',u.id,'name',u.name,'email',u.email,'role',m.role,'inherited',false) FROM (SELECT owner_id user_id,'owner' role FROM product_projects WHERE id=$1 UNION ALL SELECT user_id,role FROM product_project_members WHERE project_id=$1 AND user_id<>$2) m JOIN product_users u ON u.id=m.user_id UNION ALL SELECT json_build_object('userId',u.id,'name',u.name,'email',u.email,'role',CASE WHEN m.role IN ('owner','admin') THEN 'maintainer' ELSE 'viewer' END,'inherited',true) FROM product_team_members m JOIN product_users u ON u.id=m.user_id WHERE m.team_id=$3 AND (m.role IN ('owner','admin') OR $4='team') AND m.user_id<>$2 AND NOT EXISTS(SELECT 1 FROM product_project_members pm WHERE pm.project_id=$1 AND pm.user_id=m.user_id)`, p.ID, p.OwnerID, p.TeamID, p.Visibility)
		return
	}
	if len(parts) != 2 || (r.Method != "PATCH" && r.Method != "DELETE") {
		problem(w, 405, "method not allowed")
		return
	}
	if !require(w, p.CanInvite && parts[1] != p.OwnerID) {
		return
	}
	var current string
	err := a.DB.QueryRowContext(r.Context(), `SELECT role FROM product_project_members WHERE project_id=$1 AND user_id=$2`, p.ID, parts[1]).Scan(&current)
	if err != nil && err != sql.ErrNoRows {
		problem(w, 503, "读取失败")
		return
	}
	if current == "owner" && !require(w, p.CanManage) {
		return
	}
	if r.Method == "DELETE" {
		res, e := a.DB.ExecContext(r.Context(), `DELETE FROM product_project_members WHERE project_id=$1 AND user_id=$2`, p.ID, parts[1])
		if !mutation(w, res, e) {
			return
		}
	} else {
		var in struct {
			Role string `json:"role"`
		}
		if !body(w, r, &in) {
			return
		}
		if !validProjectRole(in.Role) || in.Role == "owner" && !p.CanManage {
			problem(w, 400, "角色无效")
			return
		}
		_, e := a.DB.ExecContext(r.Context(), `INSERT INTO product_project_members(project_id,user_id,role) VALUES($1,$2,$3) ON CONFLICT(project_id,user_id) DO UPDATE SET role=excluded.role,updated_at=now()`, p.ID, parts[1], in.Role)
		if e != nil {
			problem(w, 503, "成员更新失败")
			return
		}
	}
	a.publish(r.Context(), p.ID, "project", "members.updated", object{})
	respond(w, 200, object{"ok": true})
}
func (a *App) accessRequests(w http.ResponseWriter, r *http.Request, u User, p Project, path string) {
	parts := strings.Split(path, "/")
	ctx := r.Context()
	if len(parts) == 1 && r.Method == "POST" {
		var in struct {
			RequestedRole string `json:"requestedRole"`
			Message       string `json:"message"`
		}
		if !body(w, r, &in) {
			return
		}
		if !invitationRole("project", in.RequestedRole) || len(in.Message) > 4000 {
			problem(w, 400, "申请参数无效")
			return
		}
		id := randomID()
		_, err := a.DB.ExecContext(ctx, `INSERT INTO product_access_requests(id,project_id,user_id,requested_role,message) VALUES($1,$2,$3,$4,$5) ON CONFLICT(project_id,user_id) WHERE status='pending' DO UPDATE SET requested_role=excluded.requested_role,message=excluded.message`, id, p.ID, u.ID, in.RequestedRole, in.Message)
		if err != nil {
			problem(w, 503, "申请失败")
			return
		}
		a.publish(ctx, p.ID, "project", "access-request.updated", object{})
		respond(w, 201, object{"ok": true})
		return
	}
	if !require(w, p.CanInvite) {
		return
	}
	if len(parts) == 1 && r.Method == "GET" {
		a.listJSON(w, r, `SELECT json_build_object('id',a.id,'userId',a.user_id,'name',u.name,'requestedRole',a.requested_role,'message',a.message,'status',a.status,'createdAt',a.created_at) FROM product_access_requests a JOIN product_users u ON u.id=a.user_id WHERE a.project_id=$1 ORDER BY a.created_at DESC`, p.ID)
		return
	}
	if len(parts) == 3 && parts[2] == "decision" && r.Method == "POST" {
		var in struct {
			Decision string `json:"decision"`
		}
		if !body(w, r, &in) {
			return
		}
		if in.Decision != "approved" && in.Decision != "rejected" {
			problem(w, 400, "决定无效")
			return
		}
		tx, err := a.DB.BeginTx(ctx, nil)
		if err != nil {
			problem(w, 503, "审批失败")
			return
		}
		defer tx.Rollback()
		var user, role string
		err = tx.QueryRowContext(ctx, `UPDATE product_access_requests SET status=$1,decided_by=$2,decided_at=now() WHERE id=$3 AND project_id=$4 AND status='pending' RETURNING user_id,requested_role`, in.Decision, u.ID, parts[1], p.ID).Scan(&user, &role)
		if err != nil {
			problem(w, 404, "申请不存在或已处理")
			return
		}
		if in.Decision == "approved" {
			_, err = tx.ExecContext(ctx, `INSERT INTO product_project_members(project_id,user_id,role) VALUES($1,$2,$3) ON CONFLICT(project_id,user_id) DO UPDATE SET role=excluded.role,updated_at=now() WHERE product_project_members.role<>'owner'`, p.ID, user, role)
		}
		if err != nil || tx.Commit() != nil {
			problem(w, 503, "审批失败")
			return
		}
		a.publish(ctx, p.ID, "project", "members.updated", object{})
		respond(w, 200, object{"ok": true})
		return
	}
	problem(w, 405, "method not allowed")
}
func (a *App) shares(w http.ResponseWriter, r *http.Request, u User, p Project, path string) {
	if !require(w, p.CanInvite) {
		return
	}
	parts := strings.Split(path, "/")
	if len(parts) == 1 && r.Method == "GET" {
		a.listJSON(w, r, `SELECT json_build_object('id',id,'permission',permission,'label',label,'expiresAt',expires_at,'revokedAt',revoked_at,'createdAt',created_at) FROM product_shares WHERE project_id=$1 ORDER BY created_at DESC`, p.ID)
		return
	}
	if len(parts) == 1 && r.Method == "POST" {
		var in struct {
			Permission string     `json:"permission"`
			Label      string     `json:"label"`
			ExpiresAt  *time.Time `json:"expiresAt"`
		}
		if !body(w, r, &in) {
			return
		}
		if (in.Permission != "read" && in.Permission != "comment") || len(in.Label) > 200 || in.ExpiresAt != nil && !in.ExpiresAt.After(time.Now()) {
			problem(w, 400, "分享参数无效")
			return
		}
		id, token := randomID(), randomID()
		_, err := a.DB.ExecContext(r.Context(), `INSERT INTO product_shares(id,project_id,token_hash,permission,label,created_by,expires_at) VALUES($1,$2,$3,$4,$5,$6,$7)`, id, p.ID, digest(token), in.Permission, in.Label, u.ID, in.ExpiresAt)
		if err != nil {
			problem(w, 503, "分享失败")
			return
		}
		a.recordActivity(u, "collaboration", "shares_created", 1, p.ID)
		respond(w, 201, object{"id": id, "token": token, "url": a.Public + "/shared/" + token})
		return
	}
	if len(parts) == 2 && r.Method == "DELETE" {
		res, e := a.DB.ExecContext(r.Context(), `UPDATE product_shares SET revoked_at=now() WHERE id=$1 AND project_id=$2 AND revoked_at IS NULL`, parts[1], p.ID)
		if mutation(w, res, e) {
			respond(w, 200, object{"ok": true})
		}
		return
	}
	problem(w, 405, "method not allowed")
}

const commentQuery = `SELECT json_build_object('id',t.id,'shareId',t.share_id,'authorId',t.author_id,'guestName',t.guest_name,'targetType',t.target_type,'targetRef',t.target_ref,'status',t.status,'createdAt',t.created_at,'messages',COALESCE((SELECT json_agg(json_build_object('id',m.id,'authorId',m.author_id,'name',COALESCE(u.name,m.guest_name),'body',m.body,'createdAt',m.created_at) ORDER BY m.created_at) FROM product_comment_messages m LEFT JOIN product_users u ON u.id=m.author_id WHERE m.thread_id=t.id),'[]'::json)) FROM product_comment_threads t WHERE t.project_id=$1 AND ($2='' OR t.share_id=$2) ORDER BY t.created_at`

func (a *App) comments(w http.ResponseWriter, r *http.Request, u User, p Project, path, share string) {
	parts := strings.Split(path, "/")
	ctx := r.Context()
	if len(parts) == 1 && r.Method == "GET" {
		a.listJSON(w, r, commentQuery, p.ID, share)
		return
	}
	if !require(w, share != "" || p.CanComment) {
		return
	}
	if len(parts) == 2 && r.Method == "PATCH" && share == "" {
		var in struct {
			Status string `json:"status"`
		}
		if !body(w, r, &in) {
			return
		}
		if in.Status != "open" && in.Status != "resolved" {
			problem(w, 400, "讨论状态无效")
			return
		}
		res, err := a.DB.ExecContext(ctx, `UPDATE product_comment_threads SET status=$1,resolved_by=CASE WHEN $1='resolved' THEN $2 ELSE NULL END,resolved_at=CASE WHEN $1='resolved' THEN now() ELSE NULL END,updated_at=now() WHERE id=$3 AND project_id=$4`, in.Status, u.ID, parts[1], p.ID)
		if !mutation(w, res, err) {
			return
		}
	} else if r.Method == "POST" && (len(parts) == 1 || len(parts) == 3 && parts[2] == "messages") {
		var in struct {
			Body       string          `json:"body"`
			GuestName  string          `json:"guestName"`
			ThreadID   string          `json:"threadId"`
			TargetType string          `json:"targetType"`
			TargetRef  json.RawMessage `json:"targetRef"`
		}
		if !body(w, r, &in) {
			return
		}
		if len(parts) == 3 {
			in.ThreadID = parts[1]
		}
		if strings.TrimSpace(in.Body) == "" || len(in.Body) > 20000 || len(in.GuestName) > 100 || share != "" && strings.TrimSpace(in.GuestName) == "" {
			problem(w, 400, "请填写姓名和讨论内容，内容不超过 20000 字节")
			return
		}
		if in.TargetType == "" {
			in.TargetType = "project"
		}
		if in.TargetType != "project" && in.TargetType != "file" && in.TargetType != "slide" {
			problem(w, 400, "讨论位置无效")
			return
		}
		if in.TargetRef == nil {
			in.TargetRef = json.RawMessage(`{}`)
		}
		if !validPresentationPayload(in.TargetRef) || len(in.TargetRef) > 4000 {
			problem(w, 400, "讨论位置无效")
			return
		}
		tx, err := a.DB.BeginTx(ctx, nil)
		if err != nil {
			problem(w, 503, "讨论保存失败")
			return
		}
		defer tx.Rollback()
		if in.ThreadID == "" {
			in.ThreadID = randomID()
			_, err = tx.ExecContext(ctx, `INSERT INTO product_comment_threads(id,project_id,share_id,author_id,guest_name,target_type,target_ref) VALUES($1,$2,NULLIF($3,''),NULLIF($4,''),NULLIF($5,''),$6,$7)`, in.ThreadID, p.ID, share, u.ID, in.GuestName, in.TargetType, in.TargetRef)
		} else {
			var exists bool
			err = tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM product_comment_threads WHERE id=$1 AND project_id=$2 AND ($3='' OR share_id=$3))`, in.ThreadID, p.ID, share).Scan(&exists)
			if err == nil && !exists {
				problem(w, 404, "讨论不存在")
				return
			}
		}
		if err == nil {
			_, err = tx.ExecContext(ctx, `INSERT INTO product_comment_messages(id,thread_id,author_id,guest_name,body) VALUES($1,$2,NULLIF($3,''),NULLIF($4,''),$5)`, randomID(), in.ThreadID, u.ID, in.GuestName, strings.TrimSpace(in.Body))
		}
		if err == nil {
			_, err = tx.ExecContext(ctx, `UPDATE product_comment_threads SET updated_at=now() WHERE id=$1`, in.ThreadID)
		}
		if err != nil || tx.Commit() != nil {
			problem(w, 503, "讨论保存失败")
			return
		}
		a.recordActivity(u, "collaboration", "comments_count", 1, p.ID)
	} else {
		problem(w, 405, "method not allowed")
		return
	}
	a.publish(ctx, p.ID, "comment", "comment.updated", object{})
	respond(w, 200, object{"ok": true})
}
func (a *App) shared(w http.ResponseWriter, r *http.Request) {
	parts := strings.Split(strings.TrimPrefix(r.URL.Path, "/api/shared/"), "/")
	if len(parts) > 2 || len(parts) == 2 && parts[1] != "comments" {
		problem(w, 404, "分享不存在")
		return
	}
	var id, project, permission, label string
	err := a.DB.QueryRowContext(r.Context(), `SELECT s.id,s.project_id,s.permission,s.label FROM product_shares s JOIN product_projects p ON p.id=s.project_id WHERE s.token_hash=$1 AND s.revoked_at IS NULL AND (s.expires_at IS NULL OR s.expires_at>now()) AND NOT p.archived`, digest(parts[0])).Scan(&id, &project, &permission, &label)
	if err != nil {
		problem(w, 404, "分享已失效或不存在")
		return
	}
	p, err := a.loadProject(r.Context(), project)
	if err != nil {
		problem(w, 404, "分享不存在")
		return
	}
	if len(parts) == 2 && r.Method == "POST" {
		if require(w, permission == "comment") {
			a.comments(w, r, User{}, p, "comments", id)
		}
		return
	}
	if len(parts) != 1 || r.Method != "GET" {
		problem(w, 405, "method not allowed")
		return
	}
	unlock := a.lockFiles(project)
	defer unlock()
	dir, err := a.workspaceDir(project)
	if err == nil {
		err = a.hydrateProjectDir(r.Context(), project, dir)
	}
	if err != nil {
		problem(w, 503, "云端文件读取失败")
		return
	}
	files, err := cloudFiles(r.Context(), a.DB, project)
	if err != nil {
		problem(w, 503, "文件读取失败")
		return
	}
	out := []object{}
	for _, f := range files {
		b, _ := base64.StdEncoding.DecodeString(f.Base64)
		binary := !utf8.Valid(b) || strings.IndexByte(string(b), 0) >= 0
		content := string(b)
		if binary {
			content = f.Base64
		}
		out = append(out, object{"path": f.Path, "content": content, "isBinary": binary, "sizeBytes": len(b)})
	}
	comments, err := a.jsonRows(r.Context(), commentQuery, p.ID, id)
	if err != nil {
		problem(w, 503, "讨论读取失败")
		return
	}
	respond(w, 200, object{"share": object{"id": id, "permission": permission, "label": label}, "project": object{"id": p.ID, "name": p.Name, "updatedAt": p.UpdatedAt}, "files": out, "comments": comments})
}
func saveCheckpoint(ctx context.Context, tx *sql.Tx, p, user, label, note, source string, files []syncFile) (string, error) {
	id := randomID()
	raw, err := json.Marshal(files)
	if err != nil {
		return "", err
	}
	summary, _ := json.Marshal(object{"fileCount": len(files)})
	_, err = tx.ExecContext(ctx, `INSERT INTO product_checkpoints(id,project_id,label,note,created_by,source,snapshot,summary) VALUES($1,$2,$3,$4,$5,$6,$7,$8)`, id, p, label, note, user, source, raw, summary)
	return id, err
}
func (a *App) checkpoints(w http.ResponseWriter, r *http.Request, u User, p Project, path string) {
	parts := strings.Split(path, "/")
	ctx := r.Context()
	if len(parts) == 1 && r.Method == "GET" {
		a.listJSON(w, r, `SELECT json_build_object('id',id,'label',label,'note',note,'source',source,'summary',summary,'createdAt',created_at) FROM product_checkpoints WHERE project_id=$1 ORDER BY created_at DESC`, p.ID)
		return
	}
	if r.Method != "POST" || !(len(parts) == 1 || len(parts) == 3 && parts[2] == "restore") {
		problem(w, 405, "method not allowed")
		return
	}
	if !require(w, p.CanWrite) {
		return
	}
	var in struct {
		Label string `json:"label"`
		Note  string `json:"note"`
	}
	if !body(w, r, &in) {
		return
	}
	if len(parts) == 1 && (strings.TrimSpace(in.Label) == "" || len(in.Label) > 200 || len(in.Note) > 4000) {
		problem(w, 400, "快照名称或备注无效")
		return
	}
	unlock := a.lockFiles(p.ID)
	defer unlock()
	dir, err := a.workspaceDir(p.ID)
	if err == nil {
		err = a.hydrateProjectDir(ctx, p.ID, dir)
	}
	if err != nil {
		problem(w, 503, "同步失败")
		return
	}
	tx, err := a.DB.BeginTx(ctx, nil)
	if err != nil {
		problem(w, 503, "快照保存失败")
		return
	}
	defer tx.Rollback()
	if err = lockCloud(ctx, tx, p.ID); err != nil {
		problem(w, 503, "项目不可用")
		return
	}
	current, err := cloudFiles(ctx, tx, p.ID)
	if err != nil {
		problem(w, 503, "快照读取失败")
		return
	}
	var id string
	var restored []syncFile
	if len(parts) == 1 {
		id, err = saveCheckpoint(ctx, tx, p.ID, u.ID, in.Label, in.Note, "manual", current)
	} else {
		var raw []byte
		err = tx.QueryRowContext(ctx, `SELECT snapshot FROM product_checkpoints WHERE id=$1 AND project_id=$2`, parts[1], p.ID).Scan(&raw)
		if err != nil {
			problem(w, 404, "快照不存在")
			return
		}
		if json.Unmarshal(raw, &restored) != nil {
			problem(w, 503, "快照无效")
			return
		}
		id, err = saveCheckpoint(ctx, tx, p.ID, u.ID, "恢复前自动备份", "", "pre_restore", current)
		if err == nil {
			_, err = tx.ExecContext(ctx, `DELETE FROM product_project_files WHERE project_id=$1`, p.ID)
		}
		for _, f := range restored {
			if err != nil {
				break
			}
			b, e := base64.StdEncoding.DecodeString(f.Base64)
			if e != nil || digest(string(b)) != f.SHA256 {
				problem(w, 400, "快照校验失败")
				return
			}
			err = storeCloudFile(ctx, tx, p.ID, u.ID, f.Path, b)
		}
		if err == nil {
			err = bumpCloud(ctx, tx, p.ID)
		}
	}
	if err != nil || tx.Commit() != nil {
		problem(w, 503, "快照操作失败")
		return
	}
	if len(parts) == 1 {
		a.recordActivity(u, "collaboration", "checkpoints_created", 1, p.ID)
	}
	if len(parts) > 1 {
		if err = materializeFiles(dir, restored, true); err != nil {
			problem(w, 503, "云端已恢复，渲染缓存需要重新同步")
			return
		}
		a.publish(ctx, p.ID, "workspace", "file.changed", object{"path": "", "isDirectory": true, "type": "changed"})
	}
	a.publish(ctx, p.ID, "checkpoint", "checkpoint.updated", object{"id": id})
	respond(w, 200, object{"id": id, "ok": true})
}
