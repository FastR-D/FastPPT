package product

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"sync"
	"time"
)

type bridgeUserKey struct{}

type bridgeTask struct {
	ID     string          `json:"id"`
	Method string          `json:"method"`
	Path   string          `json:"path"`
	Body   json.RawMessage `json:"body,omitempty"`
}

type bridgeResult struct {
	Status int             `json:"status"`
	Body   json.RawMessage `json:"body"`
}

type bridgeDevice struct {
	user    string
	id      string
	tasks   chan bridgeTask
	revoked chan struct{}
	results map[string]chan bridgeResult
	seen    time.Time
}

type bridgeCode struct {
	user    string
	expires time.Time
}

type harnessBridge struct {
	db      *sql.DB
	mu      sync.Mutex
	codes   map[[32]byte]bridgeCode
	devices map[[32]byte]*bridgeDevice
	users   map[string]*bridgeDevice
}

func newHarnessBridge(db *sql.DB) *harnessBridge {
	return &harnessBridge{db: db, codes: make(map[[32]byte]bridgeCode), devices: make(map[[32]byte]*bridgeDevice), users: make(map[string]*bridgeDevice)}
}

func bridgeSecret() string {
	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		panic(err)
	}
	return hex.EncodeToString(raw)
}

func (b *harnessBridge) remove(user string) {
	if device := b.users[user]; device != nil {
		close(device.revoked)
		delete(b.users, user)
		for id, item := range b.devices {
			if device == item {
				delete(b.devices, id)
			}
		}
	}
}

func (b *harnessBridge) pairing(w http.ResponseWriter, r *http.Request, user string) {
	b.mu.Lock()
	defer b.mu.Unlock()
	switch r.Method {
	case http.MethodGet:
		d := b.users[user]
		bindingID := ""
		if d != nil {
			bindingID = d.id
		} else if b.db != nil {
			_ = b.db.QueryRowContext(r.Context(), "SELECT token_hash FROM product_harness_pairings WHERE user_id=$1", user).Scan(&bindingID)
		}
		respond(w, 200, map[string]any{"paired": bindingID != "", "connected": d != nil && time.Since(d.seen) < 30*time.Second, "bindingId": bindingID})
	case http.MethodPost:
		for id, c := range b.codes {
			if c.user == user || time.Now().After(c.expires) {
				delete(b.codes, id)
			}
		}
		code := bridgeSecret()
		b.codes[sha256.Sum256([]byte(code))] = bridgeCode{user, time.Now().Add(5 * time.Minute)}
		respond(w, 201, map[string]string{"code": code})
	case http.MethodDelete:
		if b.db != nil {
			if _, err := b.db.ExecContext(r.Context(), "DELETE FROM product_harness_pairings WHERE user_id=$1", user); err != nil {
				problem(w, 503, "无法断开本机连接")
				return
			}
		}
		b.remove(user)
		for id, c := range b.codes {
			if c.user == user {
				delete(b.codes, id)
			}
		}
		respond(w, 200, map[string]bool{"paired": false, "connected": false})
	default:
		problem(w, 405, "无效连接操作")
	}
}

func (b *harnessBridge) serve(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		problem(w, 405, "无效桥接操作")
		return
	}
	action := strings.TrimPrefix(r.URL.Path, "/api/harness-bridge/")
	if action == "connect" {
		var input struct {
			Code string `json:"code"`
		}
		if json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024)).Decode(&input) != nil {
			problem(w, 400, "连接授权无效")
			return
		}
		b.mu.Lock()
		defer b.mu.Unlock()
		hash := sha256.Sum256([]byte(input.Code))
		code, ok := b.codes[hash]
		delete(b.codes, hash)
		if !ok || time.Now().After(code.expires) {
			problem(w, 403, "连接授权无效或已过期")
			return
		}
		token := bridgeSecret()
		tokenHash := sha256.Sum256([]byte(token))
		if b.db != nil {
			if _, err := b.db.ExecContext(r.Context(), "INSERT INTO product_harness_pairings(user_id,token_hash) VALUES($1,$2) ON CONFLICT(user_id) DO UPDATE SET token_hash=excluded.token_hash", code.user, hex.EncodeToString(tokenHash[:])); err != nil {
				problem(w, 503, "无法保存本机连接")
				return
			}
		}
		device := &bridgeDevice{user: code.user, id: hex.EncodeToString(tokenHash[:]), tasks: make(chan bridgeTask, 16), revoked: make(chan struct{}), results: make(map[string]chan bridgeResult)}
		b.remove(code.user)
		b.devices[tokenHash] = device
		b.users[code.user] = device
		respond(w, 200, map[string]string{"token": token, "account": code.user})
		return
	}
	token, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	b.mu.Lock()
	tokenHash := sha256.Sum256([]byte(token))
	device := b.devices[tokenHash]
	if ok && len(token) == 64 && device == nil && b.db != nil {
		var user string
		if b.db.QueryRowContext(r.Context(), "SELECT p.user_id FROM product_harness_pairings p JOIN product_users u ON u.id=p.user_id AND u.enabled WHERE p.token_hash=$1", hex.EncodeToString(tokenHash[:])).Scan(&user) == nil {
			device = &bridgeDevice{user: user, id: hex.EncodeToString(tokenHash[:]), tasks: make(chan bridgeTask, 16), revoked: make(chan struct{}), results: make(map[string]chan bridgeResult)}
			b.remove(user)
			b.devices[tokenHash] = device
			b.users[user] = device
		}
	}
	if !ok || device == nil {
		b.mu.Unlock()
		problem(w, 401, "本机连接已失效")
		return
	}
	if action == "poll" {
		device.seen = time.Now()
	}
	b.mu.Unlock()
	switch action {
	case "disconnect":
		b.mu.Lock()
		if b.users[device.user] == device {
			if b.db != nil {
				if _, err := b.db.ExecContext(r.Context(), "DELETE FROM product_harness_pairings WHERE user_id=$1 AND token_hash=$2", device.user, hex.EncodeToString(tokenHash[:])); err != nil {
					b.mu.Unlock()
					problem(w, 503, "无法断开本机连接")
					return
				}
			}
			b.remove(device.user)
		}
		b.mu.Unlock()
		w.WriteHeader(204)
	case "poll":
		timer := time.NewTimer(10 * time.Second)
		defer timer.Stop()
		for {
			select {
			case task := <-device.tasks:
				b.mu.Lock()
				_, pending := device.results[task.ID]
				b.mu.Unlock()
				if pending {
					respond(w, 200, task)
					return
				}
			case <-device.revoked:
				problem(w, 401, "本机连接已失效")
				return
			case <-r.Context().Done():
				return
			case <-timer.C:
				w.WriteHeader(204)
				return
			}
		}
	case "reply":
		var input struct {
			ID string `json:"id"`
			bridgeResult
		}
		if json.NewDecoder(http.MaxBytesReader(w, r.Body, 24<<20)).Decode(&input) != nil || input.Status < 200 || input.Status > 599 || !json.Valid(input.Body) {
			problem(w, 400, "本机响应无效")
			return
		}
		b.mu.Lock()
		result := device.results[input.ID]
		b.mu.Unlock()
		if result != nil {
			select {
			case result <- input.bridgeResult:
			default:
			}
		}
		w.WriteHeader(204)
	default:
		problem(w, 404, "桥接操作不存在")
	}
}

func (b *harnessBridge) request(ctx context.Context, user, method, path string, payload []byte) (*http.Response, error) {
	b.mu.Lock()
	device := b.users[user]
	if device == nil || time.Since(device.seen) >= 30*time.Second {
		b.mu.Unlock()
		return nil, errHarnessNotPaired
	}
	if len(device.results) >= 16 {
		b.mu.Unlock()
		return nil, errors.New("本机 FastHarness 正忙")
	}
	task := bridgeTask{ID: bridgeSecret(), Method: method, Path: path}
	if method != http.MethodGet && json.Valid(payload) {
		task.Body = payload
	}
	replies := make(chan bridgeResult, 1)
	device.results[task.ID] = replies
	b.mu.Unlock()
	defer func() { b.mu.Lock(); delete(device.results, task.ID); b.mu.Unlock() }()
	ctx, cancel := context.WithTimeout(ctx, 27*time.Second)
	defer cancel()
	select {
	case device.tasks <- task:
	case <-ctx.Done():
		return nil, ctx.Err()
	case <-device.revoked:
		return nil, errors.New("本机连接已断开")
	}
	select {
	case reply := <-replies:
		return &http.Response{StatusCode: reply.Status, Body: io.NopCloser(bytes.NewReader(reply.Body)), Header: http.Header{"Content-Type": []string{"application/json"}}}, nil
	case <-device.revoked:
		return nil, errors.New("本机连接已断开")
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}
