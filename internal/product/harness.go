package product

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"

	"golang.org/x/oauth2"
)

const harnessSourceHeader = "X-FastRD-Harness-Source"
const harnessProviderHeader = "X-FastRD-Harness-Provider"
const harnessProfileHeader = "X-FastRD-Harness-Profile"
const harnessEffortHeader = "X-FastRD-Harness-Effort"
const cloudHarnessEndpoint = "https://agenthost.fastrd.io/api/harness/v1"
const localHarnessEndpoint = "http://127.0.0.1:4780/api/harness/v1"

var errHarnessNotPaired = errors.New("本机 FastHarness 未连接，请启动本机服务后重试")
var errLocalHarnessCredential = errors.New("本机 FastHarness 凭据不可用，请先启动桥接或检查凭据文件")

func harnessEndpoint(public *url.URL, listen string) (*url.URL, error) {
	target, err := url.Parse(env("FASTPPT_HARNESS_URL", env("FASTHARNESS_URL", localHarnessEndpoint)))
	if err != nil || target.Host == "" || target.User != nil || target.RawQuery != "" || target.Fragment != "" || !secureURL(target) {
		return nil, errors.New("invalid Harness URL")
	}
	if target.Scheme == "http" {
		listenHost, _, _ := net.SplitHostPort(listen)
		loopback := func(host string) bool {
			return host == "localhost" || net.ParseIP(host).IsLoopback()
		}
		if target.Hostname() != "127.0.0.1" || !loopback(public.Hostname()) || !loopback(listenHost) {
			return nil, errors.New("local FastHarness requires a loopback product listener and public URL, and a 127.0.0.1 Harness endpoint")
		}
	}
	return target, nil
}

func localHarnessCredential() (string, error) {
	if token := strings.TrimSpace(env("FASTPPT_HARNESS_TOKEN", os.Getenv("FASTHARNESS_TOKEN"))); token != "" {
		return token, nil
	}
	path := env("FASTPPT_HARNESS_TOKEN_FILE", os.Getenv("FASTHARNESS_TOKEN_FILE"))
	if path == "" {
		data := os.Getenv("FASTHARNESS_DATA")
		if data == "" {
			home, err := os.UserHomeDir()
			if err != nil {
				return "", errLocalHarnessCredential
			}
			data = filepath.Join(home, ".fastharness")
		}
		path = filepath.Join(data, "client-token")
	}
	data, err := os.ReadFile(path)
	token := strings.TrimSpace(string(data))
	if err != nil || token == "" {
		return "", errLocalHarnessCredential
	}
	return token, nil
}

func (a *App) harnessSource(r *http.Request, path string) string {
	parts := strings.Split(path, "/")
	if a.DB != nil && len(parts) >= 2 && (parts[0] == "sessions" || parts[0] == "runs") {
		var source string
		if a.DB.QueryRowContext(r.Context(), "SELECT source FROM product_harness_resources WHERE id=$1 AND kind=$2", parts[1], parts[0]).Scan(&source) == nil {
			return source
		}
	}
	return r.Header.Get(harnessSourceHeader)
}

func (a *App) upstream(r *http.Request, token *oauth2.Token, path string, payload []byte) (*http.Response, error) {
	source := a.harnessSource(r, path)
	if source == "local" && a.harness.Scheme != "http" {
		user, _ := r.Context().Value(bridgeUserKey{}).(string)
		if a.bridge == nil || user == "" {
			return nil, errHarnessNotPaired
		}
		if r.URL.RawQuery != "" {
			path += "?" + r.URL.RawQuery
		}
		return a.bridge.request(r.Context(), user, r.Method, path, payload)
	}
	target := *a.harness
	if source == "cloud" && target.Scheme != "https" {
		cloud, _ := url.Parse(cloudHarnessEndpoint)
		target = *cloud
	}
	target.Path = strings.TrimRight(target.Path, "/") + "/" + path
	target.RawQuery = r.URL.RawQuery
	req, err := http.NewRequestWithContext(r.Context(), r.Method, target.String(), bytes.NewReader(payload))
	if err != nil {
		return nil, err
	}
	var bearer string
	if target.Scheme == "http" {
		bearer, err = localHarnessCredential()
		if err != nil {
			return nil, err
		}
	} else if token != nil {
		bearer = token.AccessToken
	}
	if bearer == "" {
		return nil, errors.New("缺少 FastHarness 访问凭据")
	}
	req.Header.Set("Authorization", "Bearer "+bearer)
	req.Header.Set("Content-Type", "application/json")
	return a.harnessHTTP.Do(req)
}
func harnessUpstreamError(w http.ResponseWriter, err error) {
	if errors.Is(err, errLocalHarnessCredential) || errors.Is(err, errHarnessNotPaired) {
		problem(w, 503, err.Error())
		return
	}
	problem(w, 502, "FastHarness 不可用")
}

func (a *App) proxyHarness(w http.ResponseWriter, r *http.Request, u User, p Project, token *oauth2.Token, path string) {
	if p.Archived {
		problem(w, 409, "已归档项目不能调用 Harness")
		return
	}
	if strings.ContainsAny(path, "\\%") || strings.Contains(path, "..") || strings.HasSuffix(path, "/") {
		problem(w, 400, "无效路径")
		return
	}
	parts := strings.Split(path, "/")
	allowed := path == "info" && r.Method == "GET" || path == "profiles" && r.Method == "GET" || path == "sessions" && (r.Method == "POST" || r.Method == "GET")
	if len(parts) >= 2 && (parts[0] == "sessions" || parts[0] == "runs") {
		var exists bool
		if a.DB.QueryRowContext(r.Context(), "SELECT EXISTS(SELECT 1 FROM product_harness_resources WHERE id=$1 AND project_id=$2 AND kind=$3)", parts[1], p.ID, parts[0]).Scan(&exists) != nil || !exists {
			problem(w, 404, "会话或任务不属于当前项目")
			return
		}
		allowed = len(parts) == 2 && r.Method == "GET" || parts[0] == "sessions" && len(parts) == 3 && parts[2] == "runs" && r.Method == "POST" || parts[0] == "runs" && len(parts) == 3 && (parts[2] == "events" && r.Method == "GET" || parts[2] == "cancel" && r.Method == "POST") || parts[0] == "runs" && len(parts) == 4 && parts[2] == "artifacts" && r.Method == "GET"
	}
	if !allowed {
		problem(w, 403, "当前产品不开放该 Harness 操作")
		return
	}
	if path == "sessions" && r.Method == "GET" {
		rows, err := a.DB.QueryContext(r.Context(), "SELECT id FROM product_harness_resources WHERE project_id=$1 AND kind='sessions' AND (source=$2 OR source='' AND $3)", p.ID, a.harnessSource(r, path), a.harnessSource(r, path) == "" || a.harnessSource(r, path) == "local" && a.harness.Scheme == "http" || a.harnessSource(r, path) == "cloud" && a.harness.Scheme == "https")
		if err != nil {
			problem(w, 503, "会话读取失败")
			return
		}
		defer rows.Close()
		items := []json.RawMessage{}
		for rows.Next() {
			var id string
			if rows.Scan(&id) != nil {
				continue
			}
			resp, e := a.upstream(r, token, "sessions/"+id, nil)
			if e != nil {
				harnessUpstreamError(w, e)
				return
			}
			b, e := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
			resp.Body.Close()
			if e != nil || resp.StatusCode != 200 {
				problem(w, 502, "Harness 会话读取失败")
				return
			}
			var envelope struct {
				Session json.RawMessage `json:"session"`
			}
			if json.Unmarshal(b, &envelope) != nil || len(envelope.Session) == 0 {
				problem(w, 502, "Harness 会话格式无效")
				return
			}
			items = append(items, envelope.Session)
		}
		respond(w, 200, items)
		return
	}
	var payload []byte
	if r.Method == "POST" {
		var err error
		payload, err = io.ReadAll(http.MaxBytesReader(w, r.Body, 24<<20))
		if err != nil {
			problem(w, 413, "请求过大")
			return
		}
		if path == "sessions" {
			var in struct {
				App             string `json:"app"`
				ProjectID       string `json:"projectId"`
				ProfileID       string `json:"profileId"`
				ReasoningEffort string `json:"reasoningEffort,omitempty"`
				Title           string `json:"title"`
			}
			if json.Unmarshal(payload, &in) != nil || len(in.Title) > 200 {
				problem(w, 400, "会话参数无效")
				return
			}
			probe := r.Clone(r.Context())
			probe.Method = "GET"
			probe.URL.RawQuery = ""
			resp, err := a.upstream(probe, token, "profiles", nil)
			if err != nil {
				harnessUpstreamError(w, err)
				return
			}
			var profiles []struct {
				ID     string   `json:"id"`
				Policy string   `json:"policy"`
				Apps   []string `json:"apps"`
			}
			err = json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&profiles)
			resp.Body.Close()
			valid := false
			for _, profile := range profiles {
				if profile.ID == in.ProfileID && profile.Policy == "workspace" {
					for _, app := range profile.Apps {
						if app == "fastppt" {
							valid = true
						}
					}
				}
			}
			if err != nil || resp.StatusCode != 200 || !valid {
				problem(w, 403, "FastPPT 只允许已授权的工作区配置")
				return
			}
			in.App = "fastppt"
			in.ProjectID = p.ID
			payload, _ = json.Marshal(in)
		}
	}
	resp, err := a.upstream(r, token, path, payload)
	if err != nil {
		harnessUpstreamError(w, err)
		return
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(io.LimitReader(resp.Body, 24<<20+1))
	if err != nil || len(data) > 24<<20 {
		problem(w, 502, "Harness 响应超限")
		return
	}
	if r.Method == "POST" && resp.StatusCode >= 200 && resp.StatusCode < 300 && (path == "sessions" || parts[0] == "sessions" && len(parts) == 3) {
		var item struct {
			ID string `json:"id"`
		}
		if json.Unmarshal(data, &item) != nil || item.ID == "" {
			problem(w, 502, "Harness 回执无效")
			return
		}
		kind := "sessions"
		if path != "sessions" {
			kind = "runs"
		}
		registered, err := a.DB.ExecContext(r.Context(), "INSERT INTO product_harness_resources(id,project_id,kind,source) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING", item.ID, p.ID, kind, a.harnessSource(r, path))
		if err != nil {
			problem(w, 503, "任务登记失败，请使用相同 requestId 重试")
			return
		}
		if n, _ := registered.RowsAffected(); kind == "runs" && n > 0 {
			a.recordActivity(u, "ai_assistant", "ai_runs", 1, p.ID)
		}
	}
	if path == "profiles" && resp.StatusCode == 200 {
		var profiles []map[string]any
		if json.Unmarshal(data, &profiles) != nil {
			problem(w, 502, "配置响应无效")
			return
		}
		visible := []map[string]any{}
		for _, profile := range profiles {
			if profile["policy"] == "workspace" {
				apps, _ := profile["apps"].([]any)
				for _, app := range apps {
					if app == "fastppt" {
						visible = append(visible, profile)
					}
				}
			}
		}
		respond(w, 200, visible)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(resp.StatusCode)
	_, _ = w.Write(data)
}

func (a *App) harnessOptions(w http.ResponseWriter, r *http.Request, token *oauth2.Token) {
	source := r.URL.Query().Get("source")
	if source != "cloud" && source != "local" {
		problem(w, 400, "执行环境无效")
		return
	}
	r = r.Clone(r.Context())
	r.Header.Set(harnessSourceHeader, source)
	r.URL.RawQuery = ""
	resp, err := a.upstream(r, token, "profiles", nil)
	if err != nil {
		harnessUpstreamError(w, err)
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode == 401 || resp.StatusCode == 403 {
		problem(w, 403, "FastCAS 尚未授权此执行环境")
		return
	}
	var entries []struct {
		ID                      string   `json:"id"`
		Name                    string   `json:"name"`
		Provider                string   `json:"provider"`
		Model                   string   `json:"model"`
		Policy                  string   `json:"policy"`
		Apps                    []string `json:"apps"`
		ReasoningEffort         string   `json:"reasoningEffort,omitempty"`
		AllowedReasoningEfforts []string `json:"allowedReasoningEfforts,omitempty"`
	}
	if resp.StatusCode != 200 || json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&entries) != nil {
		problem(w, 502, "无法读取 Harness 配置")
		return
	}
	visible := entries[:0]
	for _, entry := range entries {
		if entry.Policy != "workspace" {
			continue
		}
		for _, app := range entry.Apps {
			if app == "fastppt" {
				visible = append(visible, entry)
				break
			}
		}
	}
	if visible == nil {
		respond(w, 200, []any{})
		return
	}
	respond(w, 200, visible)
}
