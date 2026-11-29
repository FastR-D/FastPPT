package product

import (
	"encoding/base64"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestEffectiveRole(t *testing.T) {
	p := Project{OwnerID: "creator", TeamID: "team", Visibility: "team"}
	for _, tc := range []struct{ name, user, site, explicit, team, want string }{
		{"site admin", "a", "admin", "viewer", "member", "owner"}, {"creator", "creator", "user", "viewer", "member", "owner"},
		{"explicit overrides team", "a", "user", "commenter", "owner", "commenter"}, {"team owner", "a", "user", "", "owner", "maintainer"},
		{"team admin", "a", "user", "", "admin", "maintainer"}, {"team member", "a", "user", "", "member", "viewer"},
		{"outsider", "a", "user", "", "", ""}, {"explicit owner", "a", "user", "owner", "", "owner"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := effectiveRole(User{ID: tc.user, Role: tc.site}, p, tc.explicit, tc.team); got != tc.want {
				t.Fatalf("got %q want %q", got, tc.want)
			}
		})
	}
	p.Visibility = "private"
	if effectiveRole(User{ID: "a"}, p, "", "member") != "" {
		t.Fatal("private project leaked to team member")
	}
	p.TeamID = ""
	if effectiveRole(User{ID: "a"}, p, "", "owner") != "" {
		t.Fatal("personal project inherited a team role")
	}
}
func TestPermissionMatrix(t *testing.T) {
	for _, tc := range []struct {
		role                                 string
		read, write, comment, invite, manage bool
	}{
		{"owner", true, true, true, true, true}, {"maintainer", true, true, true, true, false}, {"editor", true, true, true, false, false}, {"commenter", true, false, true, false, false}, {"viewer", true, false, false, false, false}, {"", false, false, false, false, false}, {"invalid", false, false, false, false, false},
	} {
		t.Run(tc.role, func(t *testing.T) {
			a := accessFor(Project{}, tc.role)
			if a.CanRead != tc.read || a.CanWrite != tc.write || a.CanComment != tc.comment || a.CanInvite != tc.invite || a.CanManage != tc.manage || a.CanUseHarness != tc.write {
				t.Fatalf("incorrect capabilities: %+v", a)
			}
			for _, path := range []string{"api/v1/workspace/files/content", "api/v1/sessions", "api/v1/approvals/id/resolve", "api/v1/decks/id/notes"} {
				if gatewayAllowed(a, "PUT", path) != tc.write {
					t.Fatal("mutation allowed incorrectly", path)
				}
			}
			if gatewayAllowed(a, "GET", "api/v1/workspace/files") != tc.read || gatewayAllowed(a, "POST", "api/v1/decks/id/preview/start") != tc.read {
				t.Fatal("read/preview capability mismatch")
			}
		})
	}
	if accessFor(Project{Archived: true}, "").CanRequestAccess {
		t.Fatal("archived access request allowed")
	}
}
func TestPresenceIsolationExpiryAndOwnership(t *testing.T) {
	var tracker presenceTracker
	now := time.Now()
	alice := Presence{ClientID: "tab", UserID: "alice", Name: "Alice"}
	if !tracker.touch("p", alice, now) || len(tracker.list("p", now)) != 1 {
		t.Fatal("presence not registered")
	}
	if tracker.touch("p", Presence{ClientID: "tab", UserID: "bob"}, now) {
		t.Fatal("client hijack allowed")
	}
	if len(tracker.list("other", now)) != 0 || tracker.remove("p", "tab", "bob") {
		t.Fatal("presence isolation broken")
	}
	if len(tracker.list("p", now.Add(34*time.Second))) != 1 || len(tracker.list("p", now.Add(35*time.Second))) != 0 {
		t.Fatal("35 second TTL not enforced")
	}
	tracker.touch("p", alice, now)
	tracker.touch("p", alice, now.Add(20*time.Second))
	if len(tracker.list("p", now.Add(40*time.Second))) != 1 {
		t.Fatal("heartbeat did not extend TTL")
	}
	if !tracker.remove("p", "tab", "alice") || len(tracker.list("p", now)) != 0 {
		t.Fatal("presence removal failed")
	}
}
func TestCloudMaterializationSafetyAndDeletion(t *testing.T) {
	dir := t.TempDir()
	data := []byte("# Cloud\n")
	f := syncFile{Path: "nested/slides.md", Base64: base64.StdEncoding.EncodeToString(data), SHA256: digest(string(data))}
	if err := materializeFiles(dir, []syncFile{f}, true); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "stale.md"), []byte("stale"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := materializeFiles(dir, []syncFile{f}, true); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(dir, "stale.md")); !os.IsNotExist(err) {
		t.Fatal("stale file retained")
	}
	for _, path := range []string{"../escape.md", "/absolute.md", ".fastppt/cache.md", "nested/../../escape.md"} {
		bad := f
		bad.Path = path
		if materializeFiles(dir, []syncFile{bad}, false) == nil {
			t.Fatal("unsafe path accepted", path)
		}
	}
	f.SHA256 = "invalid"
	if materializeFiles(dir, []syncFile{f}, false) == nil {
		t.Fatal("invalid checksum accepted")
	}
}
