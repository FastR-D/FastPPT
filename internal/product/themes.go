package product

import (
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
)

var themeName = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}$`)

type themeSkill struct {
	ID      string `json:"id"`
	Version string `json:"version"`
}

func readThemeSkill(id string) (themeSkill, error) {
	if !themeName.MatchString(id) {
		return themeSkill{}, errors.New("主题标识无效")
	}
	root, err := os.OpenRoot(env("FASTPPT_THEMES_DIR", "themes"))
	if err != nil {
		return themeSkill{}, err
	}
	defer root.Close()
	raw, err := root.ReadFile(filepath.Join(id, "agent/theme-manifest.json"))
	if err != nil {
		return themeSkill{}, errors.New("主题未发布")
	}
	var manifest struct {
		Skill themeSkill `json:"skill"`
	}
	if json.Unmarshal(raw, &manifest) != nil || manifest.Skill.ID == "" || manifest.Skill.Version == "" {
		return themeSkill{}, errors.New("主题技能清单无效")
	}
	return manifest.Skill, nil
}
func installedSkill(kind, id, version, theme string, profile object) object {
	installed := str(obj(profile["skillVersions"])[id])
	state := "missing"
	if installed == version {
		state = "installed"
	} else if installed != "" {
		state = "update-available"
	}
	result := object{"harness": kind, "skillId": id, "kind": "base", "expectedVersion": version, "state": state, "targetPath": "harness://" + str(profile["id"]) + "/skills/" + id, "managed": true}
	if installed != "" {
		result["installedVersion"] = installed
	}
	if theme != "" {
		result["themeId"] = theme
		result["kind"] = "theme"
	}
	return result
}
func (a *App) themeStatus(w http.ResponseWriter, r *http.Request, id string) {
	skill, err := readThemeSkill(id)
	if err != nil {
		problem(w, 404, err.Error())
		return
	}
	kind := r.URL.Query().Get("harness")
	if kind == "" {
		kind = "codex"
	}
	profile, _ := a.configuredProfile(r, kind)
	base := installedSkill(kind, "fastppt", "0.2.0", "", profile)
	theme := installedSkill(kind, skill.ID, skill.Version, id, profile)
	respond(w, 200, object{"harness": kind, "themeId": id, "skillId": skill.ID, "version": skill.Version, "base": base, "theme": theme, "available": base["state"] == "installed" && theme["state"] == "installed"})
}
