package product

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"
)

type renderProcess struct {
	command *exec.Cmd
	socket  string
	done    chan struct{}
	used    time.Time
}
type renderPool struct {
	mu      sync.Mutex
	workers map[string]*renderProcess
	root    string
	hydrate func(context.Context, string, string) error
}

func (p *renderPool) state(ctx context.Context, id string) (object, error) {
	worker, err := p.worker(ctx, id)
	if err != nil {
		return nil, err
	}
	transport := &http.Transport{DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
		return (&net.Dialer{Timeout: 5 * time.Second}).DialContext(ctx, "unix", worker.socket)
	}}
	defer transport.CloseIdleConnections()
	client := &http.Client{Transport: transport, Timeout: 10 * time.Second}
	req, _ := http.NewRequestWithContext(ctx, "GET", "http://127.0.0.1/api/v1/application-state", nil)
	response, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer response.Body.Close()
	if response.StatusCode != 200 {
		return nil, errors.New("render state unavailable")
	}
	var state object
	err = json.NewDecoder(io.LimitReader(response.Body, 4<<20)).Decode(&state)
	return state, err
}

func newRenderPool() *renderPool {
	return &renderPool{workers: map[string]*renderProcess{}, root: env("FASTPPT_DATA_DIR", ".fastppt-data")}
}
func (p *renderPool) close() {
	p.mu.Lock()
	defer p.mu.Unlock()
	for _, worker := range p.workers {
		_ = syscall.Kill(-worker.command.Process.Pid, syscall.SIGTERM)
		select {
		case <-worker.done:
		case <-time.After(5 * time.Second):
			_ = syscall.Kill(-worker.command.Process.Pid, syscall.SIGKILL)
			<-worker.done
		}
	}
	p.workers = map[string]*renderProcess{}
}
func (p *renderPool) worker(ctx context.Context, id string) (*renderProcess, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if old := p.workers[id]; old != nil {
		select {
		case <-old.done:
			delete(p.workers, id)
		default:
			old.used = time.Now()
			return old, nil
		}
	}
	for key, old := range p.workers {
		select {
		case <-old.done:
			delete(p.workers, key)
		default:
			if time.Since(old.used) > 20*time.Minute {
				_ = syscall.Kill(-old.command.Process.Pid, syscall.SIGKILL)
				delete(p.workers, key)
			}
		}
	}
	if len(p.workers) >= 4 {
		return nil, errors.New("render capacity reached")
	}
	root, err := filepath.Abs(p.root)
	if err != nil {
		return nil, err
	}
	workspace := filepath.Join(root, "projects", id)
	if err = os.MkdirAll(workspace, 0700); err != nil {
		return nil, err
	}
	if p.hydrate != nil {
		if err = p.hydrate(ctx, id, workspace); err != nil {
			return nil, err
		}
	}
	runtime := filepath.Join(root, "render", digest(id)[:16])
	if err = os.MkdirAll(runtime, 0700); err != nil {
		return nil, err
	}
	socket := filepath.Join(runtime, "engine.sock")
	_ = os.Remove(socket)
	entry, err := filepath.Abs(env("FASTPPT_RENDER_ENTRY", "apps/render-engine/src/main.ts"))
	if err != nil {
		return nil, err
	}
	themes, err := filepath.Abs(env("FASTPPT_THEMES_DIR", "themes"))
	if err != nil {
		return nil, err
	}
	bun := env("FASTPPT_BUN", "bun")
	command, err := renderCommand(bun, entry, themes, workspace, runtime)
	if err != nil {
		return nil, err
	}
	command.Dir = filepath.Dir(entry)
	command.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	home := filepath.Join(runtime, "home")
	_ = os.MkdirAll(home, 0700)
	command.Env = []string{"PATH=/runtime:/usr/bin:/bin", "HOME=" + home, "LANG=C.UTF-8", "NODE_ENV=production", "FASTPPT_RENDER_SOCKET=" + socket, "FASTPPT_RENDER_WORKSPACE=" + workspace, "FASTPPT_THEMES_DIR=" + themes, "FASTPPT_PREVIEW_PREFIX=/api/projects/" + id + "/gateway"}
	if libraries := os.Getenv("FASTPPT_BROWSER_LIB_DIR"); os.Getenv("FASTPPT_HEADLESS_RENDER") == "1" && libraries != "" {
		command.Env = append(command.Env, "LD_LIBRARY_PATH="+libraries)
	}
	for _, key := range []string{"FASTPPT_BROWSER_PATH", "PLAYWRIGHT_BROWSERS_PATH", "FASTPPT_HEADLESS_RENDER"} {
		if value := os.Getenv(key); value != "" {
			command.Env = append(command.Env, key+"="+value)
		}
	}
	command.Stdout = os.Stderr
	command.Stderr = os.Stderr
	if err = command.Start(); err != nil {
		return nil, err
	}
	worker := &renderProcess{command: command, socket: socket, done: make(chan struct{}), used: time.Now()}
	go func() { _ = command.Wait(); close(worker.done) }()
	timer := time.NewTimer(45 * time.Second)
	defer timer.Stop()
	ticker := time.NewTicker(100 * time.Millisecond)
	defer ticker.Stop()
	for {
		select {
		case <-worker.done:
			return nil, errors.New("render engine exited before startup")
		case <-ctx.Done():
			_ = syscall.Kill(-command.Process.Pid, syscall.SIGKILL)
			return nil, ctx.Err()
		case <-timer.C:
			_ = syscall.Kill(-command.Process.Pid, syscall.SIGKILL)
			return nil, errors.New("render engine startup timed out")
		case <-ticker.C:
			if _, err = os.Stat(socket); err == nil {
				p.workers[id] = worker
				return worker, nil
			}
		}
	}
}
func (a *App) workspaceDir(id string) (string, error) {
	root, err := filepath.Abs(env("FASTPPT_DATA_DIR", ".fastppt-data"))
	if err != nil {
		return "", err
	}
	path := filepath.Join(root, "projects", id)
	err = os.MkdirAll(path, 0700)
	return path, err
}
func (a *App) gateway(w http.ResponseWriter, r *http.Request, u User, p Project, path string) {
	if p.Archived {
		problem(w, 409, "项目已归档")
		return
	}
	if !strings.HasPrefix(path, "api/v1/") || strings.Contains(path, "..") || strings.ContainsAny(path, "%\\") {
		problem(w, 400, "无效工作区路径")
		return
	}
	dir, err := a.workspaceDir(p.ID)
	if err == nil {
		unlock := a.lockFiles(p.ID)
		err = a.hydrateProjectDir(r.Context(), p.ID, dir)
		unlock()
	}
	if err != nil {
		problem(w, 503, "云端文件同步失败")
		return
	}
	if a.control(w, r, u, p, strings.TrimPrefix(path, "api/v1/")) {
		return
	}
	// Registry mutations run through a release. Imported documents are project data,
	// but the packaged shared theme registry is immutable for ordinary accounts.
	if r.Method != "GET" && (strings.HasPrefix(path, "api/v1/themes/") || strings.Contains(path, "imports/pptx-theme") || strings.HasPrefix(path, "api/v1/pptx-import")) {
		problem(w, 403, "主题发布由管理员统一管理")
		return
	}
	worker, err := a.render.worker(r.Context(), p.ID)
	if err != nil {
		problem(w, 503, "渲染工作进程暂不可用")
		return
	}
	// Renderer mutations (notes, diagrams, animations, identities, formatting)
	// are merged against a baseline and durably committed before acknowledging.
	var baseline []syncFile
	persist := r.Method != "GET" && r.Method != "HEAD" && !readOnlyRenderAction(r.Method, path)
	if persist {
		unlock := a.lockFiles(p.ID)
		defer unlock()
		if err = a.hydrateProjectDir(r.Context(), p.ID, dir); err == nil {
			baseline, err = snapshotCloudDir(dir)
		}
		if err != nil {
			problem(w, 503, "云端同步失败")
			return
		}
	}
	proxy := newRenderProxy(worker.socket, path, w)
	defer proxy.Transport.(*http.Transport).CloseIdleConnections()
	proxy.ErrorHandler = func(w http.ResponseWriter, _ *http.Request, _ error) {
		problem(w, 502, "渲染工作进程调用失败")
	}
	modifyResponse := proxy.ModifyResponse
	proxy.ModifyResponse = func(resp *http.Response) error {
		if persist && resp.StatusCode >= 200 && resp.StatusCode < 300 {
			files, e := snapshotCloudDir(dir)
			if e != nil {
				return e
			}
			if e = a.persistAppliedFiles(r.Context(), p.ID, dir, baseline, object{"files": files}); e != nil {
				return e
			}
			a.publish(r.Context(), p.ID, "workspace", "file.changed", object{"path": "", "isDirectory": true, "type": "changed"})
		}
		if r.Method == http.MethodPost && resp.StatusCode >= 200 && resp.StatusCode < 300 && (strings.HasSuffix(path, "/preview/start") || strings.HasSuffix(path, "/preview/restart")) {
			a.recordActivity(u, "preview", "preview_starts", 1, p.ID)
		}
		return modifyResponse(resp)
	}
	proxy.ServeHTTP(w, r)
}

func (p *renderPool) stop(id string) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if w := p.workers[id]; w != nil {
		_ = syscall.Kill(-w.command.Process.Pid, syscall.SIGKILL)
		<-w.done
		delete(p.workers, id)
	}
}

// Keep the public project prefix out of worker requests without changing query
// strings or response bodies (including compressed and binary assets).
func newRenderProxy(socket, path string, w http.ResponseWriter) *httputil.ReverseProxy {
	target, _ := url.Parse("http://127.0.0.1")
	proxy := httputil.NewSingleHostReverseProxy(target)
	proxy.Transport = &http.Transport{DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
		return (&net.Dialer{Timeout: 5 * time.Second}).DialContext(ctx, "unix", socket)
	}, ResponseHeaderTimeout: 130 * time.Second}
	original := proxy.Director
	proxy.Director = func(req *http.Request) {
		original(req)
		req.URL.Path = "/" + path
		req.URL.RawPath = ""
		req.Host = "127.0.0.1"
		req.Header.Del("Cookie")
		req.Header.Del("Authorization")
		req.Header.Del("Origin")
		req.Header.Del("X-Forwarded-For")
	}
	proxy.ModifyResponse = func(resp *http.Response) error {
		resp.Header.Del("Set-Cookie")
		resp.Header.Del("Access-Control-Allow-Origin")
		if embeddedRenderPath(path) {
			// ReverseProxy adds upstream headers, so remove the outer DENY first.
			w.Header().Del("X-Frame-Options")
			resp.Header.Set("X-Frame-Options", "SAMEORIGIN")
			policies := resp.Header.Values("Content-Security-Policy")
			resp.Header.Del("Content-Security-Policy")
			if len(policies) == 0 {
				policies = []string{""}
			}
			for _, policy := range policies {
				directives := []string{}
				for _, directive := range strings.Split(policy, ";") {
					fields := strings.Fields(directive)
					if len(fields) > 0 && !strings.EqualFold(fields[0], "frame-ancestors") {
						directives = append(directives, strings.TrimSpace(directive))
					}
				}
				directives = append(directives, "frame-ancestors 'self'")
				resp.Header.Add("Content-Security-Policy", strings.Join(directives, "; "))
			}
		}
		return nil
	}
	return proxy
}

func embeddedRenderPath(path string) bool {
	for _, prefix := range []string{"api/v1/preview/", "api/v1/animations/preview/", "api/v1/resources/", "api/v1/palettes/", "api/v1/icons/"} {
		if strings.HasPrefix(path, prefix) {
			return true
		}
	}
	return false
}
