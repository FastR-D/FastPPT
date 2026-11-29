package product

import (
	"errors"
	"os"
	"os/exec"
	"path/filepath"
)

// Rendered Vue/Markdown can execute code in Vite. Give it only the immutable
// renderer release, its own project, a private home and a private network.
func renderCommand(bun, entry, themes, workspace, runtime string) (*exec.Cmd, error) {
	wrapper, err := exec.LookPath("bwrap")
	if err != nil {
		return nil, errors.New("bubblewrap is required for rendering")
	}
	binary, err := exec.LookPath(bun)
	if err != nil {
		return nil, err
	}
	binary, err = filepath.EvalSymlinks(binary)
	if err != nil {
		return nil, err
	}
	release, err := filepath.Abs(env("FASTPPT_RENDER_ROOT", filepath.Join(filepath.Dir(entry), "../../..")))
	if err != nil {
		return nil, err
	}
	args := []string{"--die-with-parent", "--unshare-all", "--new-session", "--cap-drop", "ALL", "--ro-bind", "/usr", "/usr", "--ro-bind", "/bin", "/bin", "--ro-bind", "/lib", "/lib", "--ro-bind-try", "/lib64", "/lib64", "--ro-bind-try", "/etc/fonts", "/etc/fonts", "--ro-bind-try", "/var/cache/fontconfig", "/var/cache/fontconfig", "--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp", "--dir", "/runtime", "--ro-bind", binary, "/runtime/bun"}
	// The packages tree includes resources, animations, palettes, icons and fonts,
	// plus their workspace dependencies; all library data stays read-only.
	for _, name := range []string{"apps/gateway", "apps/render-engine", "packages", "node_modules", "package.json", "pnpm-workspace.yaml", "tsconfig.base.json"} {
		path := filepath.Join(release, name)
		if _, err := os.Stat(path); err == nil {
			args = append(args, "--ro-bind", path, path)
		}
	}
	args = append(args, "--ro-bind", themes, themes, "--bind", workspace, workspace, "--bind", runtime, runtime)
	if browser := os.Getenv("FASTPPT_BROWSER_PATH"); os.Getenv("FASTPPT_HEADLESS_RENDER") == "1" && browser != "" {
		dir := filepath.Dir(browser)
		args = append(args, "--ro-bind", dir, dir)
	}
	// Playwright resolves its pinned browser below this directory. Nothing else
	// from the service account's home is mounted into the worker.
	if cache := os.Getenv("PLAYWRIGHT_BROWSERS_PATH"); os.Getenv("FASTPPT_HEADLESS_RENDER") == "1" && cache != "" {
		args = append(args, "--ro-bind", cache, cache)
	}
	if libraries := os.Getenv("FASTPPT_BROWSER_LIB_DIR"); os.Getenv("FASTPPT_HEADLESS_RENDER") == "1" && libraries != "" {
		info, err := os.Stat(libraries)
		if err != nil || !filepath.IsAbs(libraries) || !info.IsDir() {
			return nil, errors.New("FASTPPT_BROWSER_LIB_DIR must be an existing absolute directory")
		}
		args = append(args, "--ro-bind", libraries, libraries)
	}
	args = append(args, "--chdir", filepath.Dir(entry), "--", "/runtime/bun", "--no-env-file", entry)
	return exec.Command(wrapper, args...), nil
}
