package product

import (
	"encoding/json"
	"errors"
	"math"
	"slices"
	"strings"
	"unicode/utf8"
)

// Validate at the Go trust boundary before sending a profile to a remote agent.
func validateSessionProfile(profile object) error {
	invalid := errors.New("会话配置无效，请检查主题、输出路径与演示设置")
	if profile == nil {
		return invalid
	}
	raw, err := json.Marshal(profile)
	if err != nil || len(raw) > 65536 {
		return invalid
	}
	if profile["version"] != float64(1) {
		return invalid
	}
	choices := map[string][]string{
		"artifactRoute":       {"generate", "edit-slidev", "create-template", "fill-native-pptx", "enhance-native-pptx"},
		"communicationIntent": {"decision", "instruction", "persuasion", "showcase", "briefing"},
		"narrativeMode":       {"pyramid", "instructional", "narrative", "showcase", "briefing"},
		"language":            {"zh-CN", "en-US", "source"},
		"reviewPolicy":        {"fast", "standard", "strict"},
	}
	for key, allowed := range choices {
		if !slices.Contains(allowed, str(profile[key])) {
			return invalid
		}
	}
	audience := strings.TrimSpace(str(profile["audience"]))
	if audience == "" || utf8.RuneCountInString(audience) > 160 {
		return invalid
	}
	profile["audience"] = audience
	if _, ok := profile["conversationMode"]; !ok {
		profile["conversationMode"] = "create-slide"
	}
	if !slices.Contains([]string{"general", "create-slide", "edit-deck", "edit-page"}, str(profile["conversationMode"])) {
		return invalid
	}
	integer := func(value any, max float64) bool {
		n, ok := value.(float64)
		return ok && n >= 1 && n <= max && math.Trunc(n) == n
	}
	if value, ok := profile["durationMinutes"]; ok && !integer(value, 240) {
		return invalid
	}
	theme, ok := profile["theme"].(map[string]any)
	if !ok {
		return invalid
	}
	switch theme["mode"] {
	case "registered":
		id := str(theme["themeId"])
		if id == "" || len(id) > 128 || strings.ContainsAny(id, "/\\\x00") || strings.HasPrefix(id, ".") {
			return invalid
		}
	case "preserve-source":
		if _, exists := theme["themeId"]; exists {
			return invalid
		}
	default:
		return invalid
	}
	if value, ok := profile["target"]; ok {
		target, ok := value.(map[string]any)
		if !ok {
			return invalid
		}
		if path, ok := target["markdownPath"]; ok {
			p, ok := path.(string)
			if !ok || !safeProjectPath(p) || !strings.HasSuffix(strings.ToLower(p), ".md") {
				return invalid
			}
		}
		if slide, ok := target["slide"]; ok && !integer(slide, 10000) {
			return invalid
		}
	}
	preservation, ok := profile["preservation"].(map[string]any)
	if !ok {
		return invalid
	}
	for _, key := range []string{"wording", "pageCount", "pageOrder", "visualStructure"} {
		if _, ok := preservation[key]; !ok {
			preservation[key] = "free"
		}
		if preservation[key] != "free" && preservation[key] != "preserve" {
			return invalid
		}
	}
	if value, ok := profile["deliveryOptions"]; ok {
		options, ok := value.(map[string]any)
		if !ok {
			return invalid
		}
		for _, key := range []string{"master", "notes", "animations"} {
			if _, ok := options[key].(bool); !ok {
				return invalid
			}
		}
	}
	if value, ok := profile["creationDecisions"]; ok {
		decisions, ok := value.([]any)
		if !ok || len(decisions) > 100 {
			return invalid
		}
	}
	return nil
}
