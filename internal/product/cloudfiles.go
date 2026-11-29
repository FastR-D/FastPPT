package product

import (
	"context"
	"database/sql"
	"encoding/base64"
	"errors"
	"os"
	"path/filepath"
)

var errFileConflict = errors.New("文件已变化，请重新载入")

func cloudFiles(ctx context.Context, q interface {
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
}, id string) ([]syncFile, error) {
	rows, err := q.QueryContext(ctx, `SELECT path,content,sha256 FROM product_project_files WHERE project_id=$1 ORDER BY path`, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	files := []syncFile{}
	for rows.Next() {
		var f syncFile
		var b []byte
		if err = rows.Scan(&f.Path, &b, &f.SHA256); err != nil {
			return nil, err
		}
		f.Base64 = base64.StdEncoding.EncodeToString(b)
		files = append(files, f)
	}
	return files, rows.Err()
}
func lockCloud(ctx context.Context, tx *sql.Tx, id string) error {
	var revision int
	return tx.QueryRowContext(ctx, `SELECT revision FROM product_projects WHERE id=$1 FOR UPDATE`, id).Scan(&revision)
}
func storeCloudFile(ctx context.Context, tx *sql.Tx, id, actor, path string, data []byte) error {
	if !safeProjectPath(path) {
		return errors.New("unsafe cloud file path")
	}
	_, err := tx.ExecContext(ctx, `INSERT INTO product_project_files(project_id,path,content,sha256,size_bytes,updated_by) VALUES($1,$2,$3,$4,$5,NULLIF($6,'')) ON CONFLICT(project_id,path) DO UPDATE SET content=excluded.content,sha256=excluded.sha256,size_bytes=excluded.size_bytes,updated_by=excluded.updated_by,updated_at=now()`, id, path, data, digest(string(data)), len(data), actor)
	return err
}
func bumpCloud(ctx context.Context, tx *sql.Tx, id string) error {
	_, err := tx.ExecContext(ctx, `UPDATE product_projects SET revision=revision+1,updated_at=now(),cloud_initialized=true WHERE id=$1`, id)
	return err
}

// PostgreSQL is authoritative. A local renderer directory is a disposable cache.
// Callers serialize local access with lockFiles; the project row serializes DB writes across hosts.
func (a *App) hydrateProjectDir(ctx context.Context, id, dir string) error {
	tx, err := a.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err = lockCloud(ctx, tx, id); err != nil {
		return err
	}
	files, err := cloudFiles(ctx, tx, id)
	if err != nil {
		return err
	}
	var initialized bool
	if err = tx.QueryRowContext(ctx, `SELECT cloud_initialized FROM product_projects WHERE id=$1`, id).Scan(&initialized); err != nil {
		return err
	}
	if len(files) == 0 && !initialized {
		files, err = snapshotCloudDir(dir)
		if err != nil {
			return err
		}
		for _, f := range files {
			b, _ := base64.StdEncoding.DecodeString(f.Base64)
			if err = storeCloudFile(ctx, tx, id, "", f.Path, b); err != nil {
				return err
			}
		}
		if len(files) > 0 {
			if err = bumpCloud(ctx, tx, id); err != nil {
				return err
			}
		}
	}
	if _, err = tx.ExecContext(ctx, `UPDATE product_projects SET cloud_initialized=true WHERE id=$1`, id); err != nil {
		return err
	}
	if err = materializeFiles(dir, files, true); err != nil {
		return err
	}
	return tx.Commit()
}
func materializeFiles(dir string, files []syncFile, replace bool) error {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return err
	}
	defer root.Close()
	keep := map[string]bool{}
	for _, f := range files {
		if !safeProjectPath(f.Path) || keep[f.Path] {
			return errors.New("unsafe snapshot path")
		}
		keep[f.Path] = true
		data, e := base64.StdEncoding.DecodeString(f.Base64)
		if e != nil || digest(string(data)) != f.SHA256 {
			return errors.New("invalid snapshot checksum")
		}
		old, e := root.ReadFile(f.Path)
		if e == nil && digest(string(old)) == f.SHA256 {
			continue
		}
		if err = root.MkdirAll(filepath.Dir(f.Path), 0700); err != nil {
			return err
		}
		if err = writeProjectFile(root, f.Path, data); err != nil {
			return err
		}
	}
	if replace {
		old, e := snapshotCloudDir(dir)
		if e != nil {
			return e
		}
		for _, f := range old {
			if !keep[f.Path] {
				if e = root.Remove(f.Path); e != nil {
					return e
				}
			}
		}
	}
	return nil
}
func (a *App) persistFile(ctx context.Context, id, actor, path string, data []byte, expected string) error {
	tx, err := a.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err = lockCloud(ctx, tx, id); err != nil {
		return err
	}
	if expected != "" {
		var old []byte
		err = tx.QueryRowContext(ctx, `SELECT content FROM product_project_files WHERE project_id=$1 AND path=$2`, id, path).Scan(&old)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		if fileRevision(old) != expected {
			return errFileConflict
		}
	}
	if err = storeCloudFile(ctx, tx, id, actor, path, data); err != nil {
		return err
	}
	if err = bumpCloud(ctx, tx, id); err != nil {
		return err
	}
	if err = tx.Commit(); err != nil {
		return err
	}
	a.publish(ctx, id, "workspace", "file.changed", object{"path": path, "type": "changed", "isDirectory": false})
	return nil
}
func (a *App) persistAppliedFiles(ctx context.Context, id, dir string, baseline []syncFile, remote object) error {
	// Refresh before applying the Harness baseline so a remote collaborator's edits conflict safely.
	if err := a.hydrateProjectDir(ctx, id, dir); err != nil {
		return err
	}
	tx, err := a.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err = lockCloud(ctx, tx, id); err != nil {
		return err
	}
	current, err := cloudFiles(ctx, tx, id)
	if err != nil {
		return err
	}
	if err = materializeFiles(dir, current, false); err != nil {
		return err
	}
	if err = applyProjectFiles(dir, baseline, remote, 512<<20, 20000); err != nil {
		return err
	}
	files, err := snapshotCloudDir(dir)
	if err != nil {
		return err
	}
	for _, f := range files {
		b, _ := base64.StdEncoding.DecodeString(f.Base64)
		if err = storeCloudFile(ctx, tx, id, "", f.Path, b); err != nil {
			return err
		}
	}
	if err = bumpCloud(ctx, tx, id); err != nil {
		return err
	}
	return tx.Commit()
}
