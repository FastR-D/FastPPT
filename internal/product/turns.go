package product

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"
)

type syncFile struct {
	Path   string `json:"path"`
	Base64 string `json:"base64"`
	SHA256 string `json:"sha256"`
}

func snapshotFiles(dir string) ([]syncFile, error) {
	return snapshotProjectFiles(dir, 16_000_000, 1000)
}
func snapshotCloudDir(dir string) ([]syncFile, error) {
	return snapshotProjectFiles(dir, 512<<20, 20000)
}
func snapshotProjectFiles(dir string, maxBytes, maxFiles int) ([]syncFile, error) {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	files := []syncFile{}
	total := 0
	err = fs.WalkDir(root.FS(), ".", func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if path == "." {
			return nil
		}
		if strings.HasPrefix(d.Name(), ".") || d.Name() == "node_modules" || d.Name() == "dist" || d.Name() == "private" {
			if d.IsDir() {
				return fs.SkipDir
			}
			return nil
		}
		if d.Type()&os.ModeSymlink != 0 {
			return errors.New("workspace symlinks cannot be synchronized")
		}
		if d.IsDir() || !safeProjectPath(path) {
			return nil
		}
		data, err := root.ReadFile(path)
		if err != nil {
			return err
		}
		total += len(data)
		if total > maxBytes || len(files) >= maxFiles {
			return errors.New("workspace exceeds synchronization limit")
		}
		files = append(files, syncFile{path, base64.StdEncoding.EncodeToString(data), digest(string(data))})
		return nil
	})
	return files, err
}
func applyFiles(dir string, baseline []syncFile, remote object) error {
	return applyProjectFiles(dir, baseline, remote, 16_000_000, 1000)
}
func applyProjectFiles(dir string, baseline []syncFile, remote object, maxBytes, maxFiles int) error {
	files := []syncFile{}
	raw, _ := json.Marshal(remote["files"])
	if json.Unmarshal(raw, &files) != nil {
		return errors.New("invalid workspace snapshot")
	}
	base := map[string]string{}
	for _, file := range baseline {
		base[file.Path] = file.SHA256
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		return err
	}
	defer root.Close()
	writes := map[string][]byte{}
	seen := map[string]bool{}
	total := 0
	for _, file := range files {
		if !safeProjectPath(file.Path) || seen[file.Path] {
			return errors.New("unsafe or duplicate result path")
		}
		seen[file.Path] = true
		data, err := base64.StdEncoding.DecodeString(file.Base64)
		if err != nil || digest(string(data)) != file.SHA256 {
			return errors.New("result fingerprint mismatch")
		}
		total += len(data)
		if total > maxBytes || len(files) > maxFiles {
			return errors.New("result exceeds synchronization limit")
		}
		if base[file.Path] == file.SHA256 {
			continue
		}
		current, err := root.ReadFile(file.Path)
		currentHash := ""
		if err == nil {
			currentHash = digest(string(current))
		} else if !os.IsNotExist(err) {
			return err
		}
		if currentHash != base[file.Path] && currentHash != file.SHA256 {
			return fmt.Errorf("file conflict: %s; remote result retained", file.Path)
		}
		writes[file.Path] = data
	}
	for path := range base {
		if !seen[path] {
			return fmt.Errorf("remote deletion requires explicit review: %s", path)
		}
	}
	for path, data := range writes {
		if err = root.MkdirAll(filepath.Dir(path), 0700); err != nil {
			return err
		}
		temp := path + "." + randomID() + ".tmp"
		if err = root.WriteFile(temp, data, 0600); err != nil {
			return err
		}
		if err = root.Rename(temp, path); err != nil {
			return err
		}
	}
	return nil
}
func (a *App) startHarnessTurn(w http.ResponseWriter, r *http.Request, u User, p Project, kind, id string, meta object) {
	if pending, err := a.recoverTurns(r, p, id); err != nil {
		problem(w, 503, "无法读取未同步任务")
		return
	} else if pending {
		problem(w, 409, "上一任务仍在执行或等待文件同步，请稍后重试")
		return
	}
	unlock := a.lockFiles(p.ID)
	defer unlock()
	var in struct {
		Content     string `json:"content"`
		ThemeID     string `json:"themeId"`
		Model       string `json:"model"`
		RequestID   string `json:"requestId"`
		Attachments []struct {
			Type string `json:"type"`
			Path string `json:"path"`
		} `json:"attachments"`
	}
	if !body(w, r, &in) {
		return
	}
	if strings.TrimSpace(in.Content) == "" || len(in.Content) > 240000 || len(in.Attachments) > 8 {
		problem(w, 400, "消息内容无效")
		return
	}
	profileRequest := r.Clone(r.Context())
	profileRequest.Header.Set(harnessSourceHeader, a.harnessSource(r, "sessions/"+id))
	profileRequest.Header.Set(harnessProfileHeader, str(meta["executionProfileId"]))
	profileRequest.Header.Set(harnessProviderHeader, kind)
	profile, err := a.configuredProfile(profileRequest, kind)
	if err != nil {
		problem(w, 503, err.Error())
		return
	}
	if in.Model != "" && in.Model != profile["model"] {
		problem(w, 409, "模型由 Harness 统一管理，请清空应用内覆盖")
		return
	}
	dir, err := a.workspaceDir(p.ID)
	if err != nil {
		problem(w, 503, "工作区不可用")
		return
	}
	if err = a.hydrateProjectDir(r.Context(), p.ID, dir); err != nil {
		problem(w, 503, "云端文件同步失败")
		return
	}
	baseline, err := snapshotFiles(dir)
	if err != nil {
		problem(w, 409, err.Error())
		return
	}
	remote, err := a.callHarness(r, "GET", "sessions/"+id+"/files", nil)
	if err != nil {
		problem(w, 502, err.Error())
		return
	}
	if _, err = a.callHarness(r, "PUT", "sessions/"+id+"/files", object{"revision": remote["revision"], "files": baseline}); err != nil {
		problem(w, 502, err.Error())
		return
	}
	images := []object{}
	root, err := os.OpenRoot(dir)
	if err != nil {
		problem(w, 503, "工作区不可用")
		return
	}
	defer root.Close()
	for _, image := range in.Attachments {
		if !safeProjectPath(image.Path) {
			problem(w, 400, "附件路径无效")
			return
		}
		bytes, err := root.ReadFile(image.Path)
		mime := http.DetectContentType(bytes)
		if err != nil || len(bytes) > 10_000_000 || !strings.HasPrefix(mime, "image/") {
			problem(w, 400, "图片附件无效")
			return
		}
		images = append(images, object{"mediaType": mime, "base64": base64.StdEncoding.EncodeToString(bytes)})
	}
	skills := []string{"fastppt"}
	theme := obj(obj(meta["profile"])["theme"])
	themeID := str(theme["themeId"])
	if in.ThemeID != "" && themeID != "" && in.ThemeID != themeID {
		problem(w, 409, "消息主题与会话主题不一致")
		return
	}
	if themeID != "" {
		skill, err := readThemeSkill(themeID)
		if err != nil || obj(profile["skillVersions"])[skill.ID] != skill.Version {
			problem(w, 409, "执行环境缺少当前主题所需的技能版本")
			return
		}
		skills = append(skills, skill.ID)
	}
	spec, _ := json.Marshal(meta["profile"])
	content := "<fastppt-session-profile>\n" + string(spec) + "\n</fastppt-session-profile>\n" + in.Content
	requestID := in.RequestID
	if requestID == "" {
		requestID = randomID()
	}
	run, err := a.callHarness(r, "POST", "sessions/"+id+"/runs", object{"requestId": requestID, "content": content, "images": images, "skills": skills})
	if err != nil {
		problem(w, 502, err.Error())
		return
	}
	runID := str(run["id"])
	registered, err := a.DB.ExecContext(r.Context(), "INSERT INTO product_harness_resources(id,project_id,kind,source) VALUES($1,$2,'runs',$3) ON CONFLICT DO NOTHING", runID, p.ID, a.harnessSource(r, "sessions/"+id))
	if err != nil {
		problem(w, 503, "运行登记失败")
		return
	}
	if n, _ := registered.RowsAffected(); n > 0 {
		a.recordActivity(u, "ai_assistant", "ai_runs", 1, p.ID)
	}
	if err = a.saveRecord(r.Context(), p.ID, "sync", runID, object{"baseline": baseline, "sessionId": id, "harness": kind, "state": "pending"}); err != nil {
		problem(w, 503, "同步基线保存失败")
		return
	}
	background := r.Clone(context.Background())
	go a.followTurn(background, p, kind, id, runID, dir, baseline)
	respond(w, 202, object{"runId": runID})
}
func (a *App) publish(ctx context.Context, project, topic, typeName string, data any) {
	event := object{"id": randomID(), "timestamp": time.Now().UTC().Format(time.RFC3339Nano), "type": typeName, "data": data}
	b, _ := json.Marshal(event)
	_, _ = a.DB.ExecContext(ctx, "INSERT INTO product_events(project_id,topic,event) VALUES($1,$2,$3)", project, topic, b)
}
func (a *App) followTurn(r *http.Request, p Project, kind, session, runID, dir string, baseline []syncFile) {
	if _, loaded := a.following.LoadOrStore(runID, true); loaded {
		return
	}
	defer a.following.Delete(runID)

	ctx, cancel := context.WithTimeout(r.Context(), 35*time.Minute)
	defer cancel()
	r = r.WithContext(ctx)
	after := 0
	fail := func(message string) {
		a.publish(ctx, p.ID, "sessions", "run.failed", object{"eventId": runID + ":sync", "sequence": after + 1, "harness": kind, "sessionId": session, "runId": runID, "timestamp": time.Now().UTC().Format(time.RFC3339Nano), "type": "run.failed", "data": object{"error": message}})
	}
	for {
		page, err := a.callHarness(r, "GET", fmt.Sprintf("runs/%s/events?after=%d&wait=1000", runID, after), nil)
		if err != nil {
			fail(err.Error())
			return
		}
		for _, raw := range array(page["events"]) {
			event := obj(raw)
			seq := int(event["sequence"].(float64))
			if seq <= after {
				continue
			}
			after = seq
			name := str(event["type"])
			data := obj(event["data"])
			if name == "artifact.created" {
				continue
			}
			if name == "activity" {
				name = "tool.updated"
			}
			if name == "run.interrupted" {
				name = "run.failed"
			}
			if name == "assistant.delta" {
				data = object{"delta": data["text"]}
			}
			if name == "approval.requested" {
				data = object{"id": runID + ":" + str(data["approvalId"]), "harness": kind, "sessionId": session, "runId": runID, "kind": "command", "title": "Harness 请求审批", "reason": data["reason"], "command": nil, "cwd": nil, "affectedFiles": []any{}, "providerPayload": nil}
			}
			if name == "approval.requested" {
				if err := a.saveRecord(ctx, p.ID, "approval", str(data["id"]), data); err != nil {
					fail("审批状态保存失败")
					return
				}
			}
			if name == "approval.resolved" {
				data["approvalId"] = runID + ":" + str(data["approvalId"])
				_, err := a.DB.ExecContext(ctx, "UPDATE product_records SET data=data||'{\"resolved\":true}'::jsonb WHERE project_id=$1 AND kind='approval' AND id=$2", p.ID, data["approvalId"])
				if err != nil {
					fail("审批状态保存失败")
					return
				}
			}
			if name == "run.completed" || name == "run.failed" || name == "run.cancelled" {
				_, _ = a.DB.ExecContext(ctx, "UPDATE product_records SET data=data||'{\"resolved\":true}'::jsonb WHERE project_id=$1 AND kind='approval' AND data->>'runId'=$2", p.ID, runID)
			}
			if name == "run.completed" {
				remote, err := a.callHarness(r, "GET", "sessions/"+session+"/files", nil)
				if err == nil {
					unlock := a.lockFiles(p.ID)
					err = a.persistAppliedFiles(ctx, p.ID, dir, baseline, remote)
					unlock()
				}
				if err != nil {
					name = "run.failed"
					data = object{"error": err.Error(), "remoteRunId": runID}
				} else {
					_ = a.saveRecord(ctx, p.ID, "sync", runID, object{"sessionId": session, "harness": kind, "state": "complete"})
					a.publish(ctx, p.ID, "workspace", "file.changed", object{"type": "changed", "path": "", "isDirectory": true})
				}
			}
			if name == "run.failed" || name == "run.cancelled" {
				if str(event["type"]) != "run.completed" {
					_ = a.saveRecord(ctx, p.ID, "sync", runID, object{"sessionId": session, "harness": kind, "state": "complete"})
				}
			}
			unified := object{"eventId": fmt.Sprintf("%s:%d", runID, seq), "sequence": seq, "harness": kind, "sessionId": session, "runId": runID, "timestamp": event["timestamp"], "type": name, "data": data}
			a.publish(ctx, p.ID, "sessions", name, unified)
			a.publish(ctx, p.ID, "run:"+runID, name, unified)
		}
		if page["terminal"] == true {
			return
		}
		select {
		case <-ctx.Done():
			fail("运行监听超时；服务端结果保留，请重新打开会话")
			return
		case <-time.After(100 * time.Millisecond):
		}
	}
}

// Reattach to durable remote events with the currently authenticated user's
// credentials. A pending baseline prevents a later upload from replacing output
// that completed while this Go process was offline.
func (a *App) recoverTurns(r *http.Request, p Project, session string) (bool, error) {
	rows, err := a.DB.QueryContext(r.Context(), "SELECT id,data FROM product_records WHERE project_id=$1 AND kind='sync' AND data->>'sessionId'=$2 AND data->>'state'='pending'", p.ID, session)
	if err != nil {
		return false, err
	}
	defer rows.Close()
	type pendingTurn struct {
		id       string
		kind     string
		baseline []syncFile
	}
	pending := []pendingTurn{}
	for rows.Next() {
		var id string
		var raw []byte
		if err = rows.Scan(&id, &raw); err != nil {
			return false, err
		}
		var state struct {
			Harness  string     `json:"harness"`
			Baseline []syncFile `json:"baseline"`
		}
		if err = json.Unmarshal(raw, &state); err != nil {
			return false, err
		}
		pending = append(pending, pendingTurn{id, state.Harness, state.Baseline})
	}
	if err = rows.Err(); err != nil {
		return false, err
	}
	if len(pending) == 0 {
		return false, nil
	}
	dir, err := a.workspaceDir(p.ID)
	if err != nil {
		return false, err
	}
	for _, run := range pending {
		go a.followTurn(r.Clone(context.Background()), p, run.kind, session, run.id, dir, run.baseline)
	}
	return true, nil
}
