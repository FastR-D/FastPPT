package product

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"golang.org/x/oauth2"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"
)

type object = map[string]any

func str(v any) string { s, _ := v.(string); return s }
func obj(v any) object {
	m, _ := v.(map[string]any)
	if m == nil {
		return object{}
	}
	return m
}
func array(v any) []any { a, _ := v.([]any); return a }
func (a *App) callHarness(r *http.Request, method, path string, data any) (object, error) {
	_, token, err := a.authenticate(r)
	if err != nil {
		return nil, err
	}
	return a.callToken(r, token, method, path, data)
}
func (a *App) callToken(r *http.Request, token *oauth2.Token, method, path string, data any) (object, error) {
	b, _ := json.Marshal(data)
	req := r.Clone(r.Context())
	req.Method = method
	parsed, _ := url.Parse(path)
	req.URL = &url.URL{RawQuery: parsed.RawQuery}
	resp, err := a.upstream(req, token, parsed.Path, b)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	var value any
	if json.NewDecoder(io.LimitReader(resp.Body, 24<<20)).Decode(&value) != nil {
		return nil, errors.New("invalid Harness response")
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("Harness: %s", str(obj(obj(value)["error"])["message"]))
	}
	if list, ok := value.([]any); ok {
		return object{"items": list}, nil
	}
	return obj(value), nil
}
func (a *App) record(ctx context.Context, project, kind, id string) object {
	var data []byte
	if a.DB.QueryRowContext(ctx, "SELECT data FROM product_records WHERE project_id=$1 AND kind=$2 AND id=$3", project, kind, id).Scan(&data) != nil {
		return nil
	}
	var value object
	_ = json.Unmarshal(data, &value)
	return value
}
func (a *App) saveRecord(ctx context.Context, project, kind, id string, data any) error {
	b, err := json.Marshal(data)
	if err != nil {
		return err
	}
	_, err = a.DB.ExecContext(ctx, "INSERT INTO product_records(project_id,kind,id,data) VALUES($1,$2,$3,$4) ON CONFLICT(project_id,kind,id) DO UPDATE SET data=excluded.data,revision=product_records.revision+1,updated_at=now()", project, kind, id, b)
	return err
}
func (a *App) owned(ctx context.Context, p Project, kind, id string) bool {
	var exists bool
	_ = a.DB.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM product_harness_resources WHERE id=$1 AND project_id=$2 AND kind=$3)", id, p.ID, kind).Scan(&exists)
	return exists
}
func (a *App) profiles(r *http.Request) ([]object, error) {
	result, err := a.callHarness(r, "GET", "profiles", nil)
	if err != nil {
		return nil, err
	}
	out := []object{}
	for _, v := range array(result["items"]) {
		p := obj(v)
		if p["policy"] != "workspace" {
			continue
		}
		for _, app := range array(p["apps"]) {
			if app == "fastppt" {
				out = append(out, p)
			}
		}
	}
	return out, nil
}
func (a *App) configuredProfile(r *http.Request, kind string) (object, error) {
	profiles, err := a.profiles(r)
	if err != nil {
		return nil, err
	}
	id := ""
	if r.Header.Get(harnessProviderHeader) == kind {
		id = r.Header.Get(harnessProfileHeader)
	}
	if id == "" {
		id = env("FASTPPT_"+strings.ToUpper(kind)+"_PROFILE", "fastppt-"+kind)
	}
	for _, p := range profiles {
		if p["id"] == id && p["provider"] == kind {
			return p, nil
		}
	}
	return nil, errors.New("执行环境未配置或未授权该 Harness")
}
func harnessStatus(kind string, p object, err error) object {
	ready := err == nil
	c := obj(p["capabilities"])
	status := "available"
	message := str(p["name"]) + " · " + str(p["model"])
	if err != nil {
		status = "unavailable"
		message = err.Error()
	}
	return object{"kind": kind, "status": status, "compatible": ready, "message": message, "capabilities": object{"sessionHistory": ready, "sessionFork": false, "approvals": c["approvals"] == true, "commandExecution": c["workspace"] == true, "fileEdits": c["workspace"] == true, "mcp": c["mcp"] == true, "skillDiscovery": c["skills"] == true, "perRunSkillInvocation": c["skills"] == true, "skillInvocationObservation": false, "imageInput": c["images"] == true, "structuredEvents": true}}
}
func summary(s object, kind, cwd string) object {
	return object{"id": s["id"], "harness": kind, "title": s["title"], "preview": "", "cwd": cwd, "createdAt": s["createdAt"], "updatedAt": s["updatedAt"], "status": "idle"}
}
func (a *App) control(w http.ResponseWriter, r *http.Request, u User, p Project, path string) bool {
	if path == "events" {
		a.events(w, r, p)
		return true
	}
	if strings.HasPrefix(path, "workspace") {
		a.workspace(w, r, u, p, strings.TrimPrefix(path, "workspace"))
		return true
	}
	if path == "application-state" {
		state, err := a.render.state(r.Context(), p.ID)
		if err != nil {
			problem(w, 503, "渲染状态暂不可用")
			return true
		}
		pending := []object{}
		rows, err := a.DB.QueryContext(r.Context(), "SELECT data FROM product_records WHERE project_id=$1 AND kind='approval' AND data->>'resolved' IS NULL", p.ID)
		if err != nil {
			problem(w, 503, "审批状态暂不可用")
			return true
		}
		for rows.Next() {
			var raw []byte
			var value object
			if rows.Scan(&raw) == nil && json.Unmarshal(raw, &value) == nil {
				pending = append(pending, value)
			}
		}
		rows.Close()
		state["pendingApprovals"] = pending
		respond(w, 200, state)
		return true
	}
	if strings.HasPrefix(path, "themes/") && strings.HasSuffix(path, "/skill-status") {
		a.themeStatus(w, r, strings.TrimSuffix(strings.TrimPrefix(path, "themes/"), "/skill-status"))
		return true
	}
	if path == "managed/status" {
		respond(w, 200, object{"registryVersion": "harness-v1", "skills": []any{}, "mcp": []any{}})
		return true
	}
	if path == "harnesses" || strings.HasPrefix(path, "harnesses/") {
		items := []object{}
		for _, kind := range []string{"claude", "codex"} {
			profile, err := a.configuredProfile(r, kind)
			items = append(items, harnessStatus(kind, profile, err))
			if path == "harnesses/"+kind+"/status" {
				respond(w, 200, items[len(items)-1])
				return true
			}
		}
		respond(w, 200, items)
		return true
	}
	if strings.HasPrefix(path, "approvals/") {
		parts := strings.Split(path, "/")
		if len(parts) != 3 || r.Method != "POST" {
			problem(w, 400, "审批请求无效")
			return true
		}
		ids := strings.Split(parts[1], ":")
		if len(ids) != 2 || !a.owned(r.Context(), p, "runs", ids[0]) {
			problem(w, 404, "审批不存在")
			return true
		}
		var in struct {
			Decision string `json:"decision"`
		}
		if !body(w, r, &in) {
			return true
		}
		decision := "decline"
		if in.Decision == "approve" {
			decision = "accept"
		} else if in.Decision != "reject" {
			problem(w, 400, "审批必须逐次确认")
			return true
		}
		_, err := a.callHarness(r, "POST", "runs/"+ids[0]+"/approvals/"+ids[1], object{"decision": decision})
		if err != nil {
			problem(w, 502, err.Error())
		} else {
			respond(w, 200, object{"resolved": true})
		}
		return true
	}
	if !strings.HasPrefix(path, "sessions") {
		return false
	}
	fail := func(err error) { problem(w, 502, err.Error()) }
	cwd, err := a.workspaceDir(p.ID)
	if err != nil {
		fail(err)
		return true
	}
	if path == "sessions" && r.Method == "GET" {
		kind := r.URL.Query().Get("harness")
		if kind == "" {
			kind = "codex"
		}
		value, err := a.callHarness(r, "GET", "sessions", nil)
		if err != nil {
			fail(err)
			return true
		}
		items := []object{}
		for _, v := range array(value["items"]) {
			s := obj(v)
			if s["app"] == "fastppt" && s["projectId"] == p.ID && a.owned(r.Context(), p, "sessions", str(s["id"])) {
				meta := a.record(r.Context(), p.ID, "session", str(s["id"]))
				if meta["harness"] == kind {
					item := summary(s, kind, cwd)
					if title := str(meta["alias"]); title != "" {
						item["title"] = title
					}
					items = append(items, item)
				}
			}
		}
		respond(w, 200, object{"data": items, "nextCursor": nil})
		return true
	}
	if path == "sessions" && r.Method == "POST" {
		var in struct {
			Harness string `json:"harness"`
			Title   string `json:"title"`
			Cwd     string `json:"cwd"`
			Profile object `json:"profile"`
		}
		if !body(w, r, &in) {
			return true
		}
		if in.Title == "" {
			in.Title = "新会话"
		}
		if len([]rune(in.Title)) > 160 {
			problem(w, 400, "标题过长")
			return true
		}
		if err := validateSessionProfile(in.Profile); err != nil {
			problem(w, 400, err.Error())
			return true
		}
		if in.Harness != "codex" && in.Harness != "claude" {
			problem(w, 400, "无效 Harness")
			return true
		}
		profile, err := a.configuredProfile(r, in.Harness)
		if err != nil {
			fail(err)
			return true
		}
		skills := obj(profile["skillVersions"])
		if skills["fastppt"] != "0.2.0" {
			problem(w, 409, "执行环境缺少 fastppt@0.2.0 技能")
			return true
		}
		now := time.Now().UTC().Format(time.RFC3339Nano)
		sessionInput := object{"app": "fastppt", "projectId": p.ID, "profileId": profile["id"], "title": in.Title}
		if effort := r.Header.Get(harnessEffortHeader); effort != "" && r.Header.Get(harnessProviderHeader) == in.Harness {
			sessionInput["reasoningEffort"] = effort
		}
		session, err := a.callHarness(r, "POST", "sessions", sessionInput)
		if err != nil {
			fail(err)
			return true
		}
		id := str(session["id"])
		_, err = a.DB.ExecContext(r.Context(), "INSERT INTO product_harness_resources(id,project_id,kind,source) VALUES($1,$2,'sessions',$3)", id, p.ID, a.harnessSource(r, "sessions"))
		if err != nil {
			fail(err)
			return true
		}
		raw, _ := json.Marshal(in.Profile)
		meta := object{"harness": in.Harness, "sessionId": id, "profile": in.Profile, "profileDigest": fileRevision(raw), "executionProfileId": profile["id"], "registryVersion": "harness-v1", "themeSkillId": nil, "themeSkillVersion": nil, "createdAt": now, "updatedAt": now, "alias": in.Title}
		if err = a.saveRecord(r.Context(), p.ID, "session", id, meta); err != nil {
			fail(err)
			return true
		}
		respond(w, 201, object{"harness": in.Harness, "sessionId": id})
		return true
	}
	parts := strings.Split(path, "/")
	if len(parts) < 3 || !a.owned(r.Context(), p, "sessions", parts[2]) {
		problem(w, 404, "会话不存在")
		return true
	}
	kind, id := parts[1], parts[2]
	meta := a.record(r.Context(), p.ID, "session", id)
	if meta["harness"] != kind {
		problem(w, 404, "会话不存在")
		return true
	}
	if len(parts) == 3 && r.Method == "GET" {
		value, err := a.callHarness(r, "GET", "sessions/"+id, nil)
		if err != nil {
			fail(err)
			return true
		}
		messages := []object{}
		sum := summary(obj(value["session"]), kind, cwd)
		if title := str(meta["alias"]); title != "" {
			sum["title"] = title
		}
		for _, v := range array(value["runs"]) {
			run := obj(v)
			messages = append(messages, object{"id": str(run["id"]) + "-user", "role": "user", "content": run["content"], "createdAt": run["createdAt"]}, object{"id": str(run["id"]) + "-assistant", "role": "assistant", "content": run["output"], "createdAt": run["createdAt"]})
			if run["status"] == "running" {
				sum["status"] = "running"
			}
		}
		respond(w, 200, object{"summary": sum, "messages": messages})
		return true
	}
	if len(parts) != 4 {
		problem(w, 404, "会话操作不存在")
		return true
	}
	method := map[string]string{"alias": "PUT", "resume": "POST", "fork": "POST", "cancel": "POST", "messages": "POST"}[parts[3]]
	if method != "" && r.Method != method {
		problem(w, 405, "method not allowed")
		return true
	}
	switch parts[3] {
	case "profile":
		if r.Method == "GET" {
			respond(w, 200, meta)
			return true
		}
		if r.Method == "PUT" {
			var profile object
			if !body(w, r, &profile) {
				return true
			}
			if err := validateSessionProfile(profile); err != nil {
				problem(w, 400, err.Error())
				return true
			}
			b, _ := json.Marshal(profile)
			meta["profile"] = profile
			meta["profileDigest"] = fileRevision(b)
			meta["updatedAt"] = time.Now().UTC().Format(time.RFC3339Nano)
			if err = a.saveRecord(r.Context(), p.ID, "session", id, meta); err != nil {
				fail(err)
			} else {
				respond(w, 200, meta)
			}
			return true
		}
	case "alias":
		var in struct {
			Alias string `json:"alias"`
		}
		if !body(w, r, &in) {
			return true
		}
		if len(in.Alias) > 200 || in.Alias == "" {
			problem(w, 400, "别名无效")
			return true
		}
		meta["alias"] = in.Alias
		if err = a.saveRecord(r.Context(), p.ID, "session", id, meta); err != nil {
			fail(err)
		} else {
			respond(w, 200, object{"harness": kind, "sessionId": id, "alias": in.Alias})
		}
		return true
	case "resume":
		if _, err := a.recoverTurns(r, p, id); err != nil {
			fail(err)
			return true
		}
		respond(w, 200, object{"harness": kind, "sessionId": id, "cwd": cwd})
		return true
	case "fork":
		problem(w, 409, "当前 Harness 不支持分支，请创建新会话")
		return true
	case "cancel":
		value, err := a.callHarness(r, "GET", "sessions/"+id, nil)
		if err != nil {
			fail(err)
			return true
		}
		for _, v := range array(value["runs"]) {
			run := obj(v)
			if run["status"] == "running" {
				if _, err = a.callHarness(r, "POST", "runs/"+str(run["id"])+"/cancel", object{}); err != nil {
					fail(err)
					return true
				}
			}
		}
		respond(w, 200, object{"cancelled": true})
		return true
	case "messages":
		a.startHarnessTurn(w, r, u, p, kind, id, meta)
		return true
	}
	problem(w, 405, "method not allowed")
	return true
}
func safeProjectPath(path string) bool {
	if path == "" || filepath.IsAbs(path) || len(path) > 1000 || strings.ContainsAny(path, "\\\x00") {
		return false
	}
	for _, part := range strings.Split(path, "/") {
		if part == "" || strings.HasPrefix(part, ".") || part == "node_modules" || part == "dist" || part == "private" {
			return false
		}
	}
	// Cloud files are not limited to image/text extensions (fonts, media and
	// arbitrary project assets must survive renderer eviction too).
	return !strings.HasSuffix(strings.ToLower(path), ".tmp") && !strings.HasSuffix(path, "~")

}
func (a *App) workspace(w http.ResponseWriter, r *http.Request, u User, p Project, path string) {
	unlock := a.lockFiles(p.ID)
	defer unlock()
	dir, err := a.workspaceDir(p.ID)
	if err != nil {
		problem(w, 503, "工作区不可用")
		return
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		problem(w, 503, "工作区不可用")
		return
	}
	defer root.Close()
	if path == "" {
		respond(w, 200, object{"id": p.ID, "name": p.Name, "root": dir, "readOnly": !p.CanWrite, "startedAt": time.Now().UTC().Format(time.RFC3339Nano)})
		return
	}
	if path == "/files" {
		var visit func(string) ([]object, error)
		visit = func(prefix string) ([]object, error) {
			name := prefix
			if name == "" {
				name = "."
			}
			f, err := root.Open(name)
			if err != nil {
				return nil, err
			}
			entries, err := f.ReadDir(-1)
			f.Close()
			if err != nil {
				return nil, err
			}
			result := []object{}
			for _, entry := range entries {
				rel := prefix + entry.Name()
				if strings.HasPrefix(entry.Name(), ".") || entry.Name() == "node_modules" || entry.Name() == "dist" || entry.Type()&os.ModeSymlink != 0 {
					continue
				}
				if entry.IsDir() {
					children, e := visit(rel + "/")
					if e != nil {
						return nil, e
					}
					result = append(result, object{"path": rel, "name": entry.Name(), "type": "directory", "children": children})
				} else if safeProjectPath(rel) {
					info, e := entry.Info()
					if e != nil {
						return nil, e
					}
					result = append(result, object{"path": rel, "name": entry.Name(), "type": "file", "size": info.Size(), "modifiedAt": info.ModTime().UTC().Format(time.RFC3339Nano)})
				}
			}
			return result, nil
		}
		files, err := visit("")
		if err != nil {
			problem(w, 503, "读取工作区失败")
		} else {
			respond(w, 200, files)
		}
		return
	}
	if path == "/files/content" {
		name := r.URL.Query().Get("path")
		if r.Method == "PUT" {
			var in struct {
				Path             string `json:"path"`
				Content          string `json:"content"`
				ExpectedRevision string `json:"expectedRevision"`
			}
			if !body(w, r, &in) {
				return
			}
			name = in.Path
			if !safeProjectPath(name) || len(in.Content) > 8<<20 {
				problem(w, 400, "文件路径或大小无效")
				return
			}
			old, _ := root.ReadFile(name)
			if in.ExpectedRevision != "" && fileRevision(old) != in.ExpectedRevision {
				problem(w, 409, "文件已变化，请重新载入")
				return
			}
			if err = root.MkdirAll(filepath.Dir(name), 0700); err != nil {
				problem(w, 400, "路径不可写")
				return
			}
			if err = a.persistFile(r.Context(), p.ID, u.ID, name, []byte(in.Content), in.ExpectedRevision); err != nil {
				status := 503
				if errors.Is(err, errFileConflict) {
					status = 409
				}
				problem(w, status, err.Error())
				return
			}
			if err = writeProjectFile(root, name, []byte(in.Content)); err != nil {
				problem(w, 503, "文件写入失败")
				return
			}
			a.recordActivity(u, "slides", "edits_count", 1, p.ID)
			if ext := strings.ToLower(filepath.Ext(name)); ext == ".md" || ext == ".markdown" {
				a.recordActivity(u, "slides", "slides_edited", countSlideSeparators(in.Content), p.ID)
			}
		}
		if !safeProjectPath(name) {
			problem(w, 400, "文件路径无效")
			return
		}
		bytes, err := root.ReadFile(name)
		if err != nil || len(bytes) > 8<<20 {
			problem(w, 404, "文件不存在或过大")
			return
		}
		info, _ := root.Stat(name)
		respond(w, 200, object{"path": name, "content": string(bytes), "revision": fileRevision(bytes), "size": len(bytes), "modifiedAt": info.ModTime().UTC().Format(time.RFC3339Nano)})
		return
	}
	if path == "/assets/images" && r.Method == "POST" {
		var in struct {
			Name      string `json:"name"`
			MediaType string `json:"mediaType"`
			Base64    string `json:"base64"`
		}
		if !body(w, r, &in) {
			return
		}
		ext := map[string]string{"image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp", "image/gif": ".gif"}[in.MediaType]
		bytes, err := base64.StdEncoding.DecodeString(in.Base64)
		if ext == "" || err != nil || len(bytes) > 10<<20 {
			problem(w, 400, "图片无效")
			return
		}
		name := "assets/" + digest(string(bytes)) + ext
		_ = root.MkdirAll("assets", 0700)
		if err = a.persistFile(r.Context(), p.ID, u.ID, name, bytes, ""); err != nil {
			problem(w, 503, "云端图片保存失败")
			return
		}
		if root.WriteFile(name, bytes, 0600) != nil {
			problem(w, 503, "图片写入失败")
			return
		}
		respond(w, 201, object{"path": name, "name": filepath.Base(name), "mediaType": in.MediaType, "size": len(bytes), "revision": fileRevision(bytes)})
		return
	}
	problem(w, 404, "工作区操作不存在")
}

func fileRevision(data []byte) string {
	sum := sha256.Sum256(data)
	return base64.RawURLEncoding.EncodeToString(sum[:])
}

func writeProjectFile(root *os.Root, name string, data []byte) error {
	tmp := filepath.Join(filepath.Dir(name), ".write-"+randomID())
	if err := root.WriteFile(tmp, data, 0600); err != nil {
		return err
	}
	defer root.Remove(tmp)
	return root.Rename(tmp, name)
}
