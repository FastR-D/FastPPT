package product

import (
	"encoding/json"
	"testing"
)

func TestSessionProfileBoundary(t *testing.T) {
	valid := `{"version":1,"artifactRoute":"generate","audience":"研究组","communicationIntent":"briefing","narrativeMode":"briefing","language":"zh-CN","theme":{"mode":"registered","themeId":"slidev-theme-academy"},"preservation":{},"reviewPolicy":"standard"}`
	for _, target := range []string{"decks/research/slides.md", "../../private/key.md", "/home/dev/secret.md", ".env", "deck/slides.js"} {
		t.Run(target, func(t *testing.T) {
			var p object
			_ = json.Unmarshal([]byte(valid), &p)
			p["target"] = map[string]any{"markdownPath": target}
			err := validateSessionProfile(p)
			if (err == nil) != (target == "decks/research/slides.md") {
				t.Fatal("unexpected path validation", err)
			}
		})
	}
	var p object
	_ = json.Unmarshal([]byte(valid), &p)
	if err := validateSessionProfile(p); err != nil {
		t.Fatal(err)
	}
	if p["conversationMode"] != "create-slide" {
		t.Fatal("missing default")
	}
	p["theme"] = map[string]any{"mode": "registered", "themeId": "../private"}
	if validateSessionProfile(p) == nil {
		t.Fatal("theme traversal accepted")
	}
}
