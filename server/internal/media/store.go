package media

import (
	"bytes"
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/safefs"
)

// Store owns media bytes under one profile media root. Relative paths are
// always slash-separated and validated by the containment guard before any
// filesystem access; existing symlink components are rejected.
type Store struct {
	root string
}

// NewStore creates a media store rooted at root (usually <ProfileDir>/media).
func NewStore(root string) *Store {
	if root == "" {
		return &Store{}
	}
	return &Store{root: filepath.Clean(root)}
}

// Root returns the cleaned media root path.
func (s *Store) Root() string {
	if s == nil {
		return ""
	}
	return s.root
}

// resolve validates rel and maps it under the store root. It rejects every
// path escaping the root and every existing symlink component.
func (s *Store) resolve(rel string) (string, error) {
	if s == nil || s.root == "" {
		return "", apperr.Internal(errors.New("media: store root is not configured"))
	}
	if err := validateRelPath(rel); err != nil {
		return "", err
	}
	full := filepath.Join(s.root, filepath.FromSlash(rel))
	inside, err := filepath.Rel(s.root, full)
	if err != nil || inside == ".." || inside == "." || filepath.IsAbs(inside) ||
		len(inside) >= 3 && inside[:3] == ".."+string(filepath.Separator) {
		return "", apperr.Validation("invalid media path", rel)
	}
	if err := checkNoSymlinkComponents(s.root, rel); err != nil {
		return "", err
	}
	return full, nil
}

// checkNoSymlinkComponents Lstat-walks root and each existing segment of rel,
// rejecting a symlinked root or any symlinked component.
func checkNoSymlinkComponents(root, rel string) error {
	if info, err := os.Lstat(root); err == nil {
		if info.Mode()&os.ModeSymlink != 0 {
			return apperr.Validation("media root must not be a symlink", root)
		}
	} else if !os.IsNotExist(err) {
		return err
	}
	cur := root
	for _, seg := range splitRel(rel) {
		cur = filepath.Join(cur, seg)
		info, err := os.Lstat(cur)
		if err != nil {
			if os.IsNotExist(err) {
				return nil
			}
			return err
		}
		if info.Mode()&os.ModeSymlink != 0 {
			return apperr.Validation("media path crosses a symlink", rel)
		}
	}
	return nil
}

func splitRel(rel string) []string {
	out := []string{}
	start := 0
	for i := 0; i < len(rel); i++ {
		if rel[i] == '/' {
			out = append(out, rel[start:i])
			start = i + 1
		}
	}
	out = append(out, rel[start:])
	return out
}

// afterLstatHook is a test seam invoked between Lstat and Open to exercise the
// Lstat-open swap check; nil in production.
var afterLstatHook func()

// openVerifiedFile Lstat-verifies rel, opens the file through the store root
// handle, and compares the opened handle to the Lstat metadata so an
// Lstat-open swap cannot redirect reads or streaming to another file.
func openVerifiedFile(root, rel string) (*os.File, os.FileInfo, error) {
	info, err := safefs.Lstat(root, rel)
	if err != nil {
		if os.IsNotExist(err) {
			return nil, nil, apperr.NotFound("media file not found")
		}
		return nil, nil, err
	}
	if info.Mode()&os.ModeSymlink != 0 {
		return nil, nil, apperr.Validation("media path must not be a symlink", rel)
	}
	if !info.Mode().IsRegular() {
		return nil, nil, apperr.Validation("media path is not a regular file", rel)
	}
	if afterLstatHook != nil {
		afterLstatHook()
	}
	f, finfo, err := safefs.Open(root, rel)
	if err != nil {
		if os.IsNotExist(err) {
			return nil, nil, apperr.NotFound("media file not found")
		}
		return nil, nil, apperr.Validation("media file changed while opening", rel)
	}
	if !safefs.SameOpenedFile(info, finfo) {
		_ = f.Close()
		return nil, nil, apperr.Validation("media file changed while opening", rel)
	}
	return f, finfo, nil
}

// Write atomically stores data at rel via a temp file and rename; temp files
// are cleaned up on every failure path.
func (s *Store) Write(ctx context.Context, rel string, data []byte) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	return s.writeAtomic(ctx, rel, bytes.NewReader(data))
}

type ctxReader struct {
	ctx context.Context
	r   io.Reader
}

func (c ctxReader) Read(p []byte) (int, error) {
	if err := c.ctx.Err(); err != nil {
		return 0, err
	}
	return c.r.Read(p)
}

func (s *Store) writeAtomic(ctx context.Context, rel string, src io.Reader) error {
	full, err := s.resolve(rel)
	if err != nil {
		return err
	}
	if info, err := os.Lstat(full); err == nil {
		if info.Mode()&os.ModeSymlink != 0 {
			return apperr.Validation("media path must not be a symlink", rel)
		}
		if !info.Mode().IsRegular() {
			return apperr.Validation("media path is not a regular file", rel)
		}
	} else if !os.IsNotExist(err) {
		return err
	}
	dir := filepath.Dir(full)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(dir, ".media-*")
	if err != nil {
		return err
	}
	tmpName := tmp.Name()
	committed := false
	defer func() {
		if !committed {
			_ = tmp.Close()
			_ = os.Remove(tmpName)
		}
	}()
	if _, err := io.Copy(tmp, ctxReader{ctx: ctx, r: src}); err != nil {
		return err
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	if err := tmp.Chmod(0o644); err != nil {
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	if err := os.Rename(tmpName, full); err != nil {
		return err
	}
	committed = true
	return nil
}

// Read returns the bytes stored at rel using an Lstat-verified open handle.
func (s *Store) Read(ctx context.Context, rel string) ([]byte, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if _, err := s.resolve(rel); err != nil {
		return nil, err
	}
	f, _, err := openVerifiedFile(s.root, rel)
	if err != nil {
		return nil, err
	}
	defer func() { _ = f.Close() }()
	data, err := io.ReadAll(ctxReader{ctx: ctx, r: f})
	if err != nil {
		return nil, err
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	return data, nil
}

// Open opens the file stored at rel via an Lstat-verified handle and returns
// it with its size for delivery streaming. The caller closes the returned file.
func (s *Store) Open(ctx context.Context, rel string) (*os.File, int64, error) {
	if err := ctx.Err(); err != nil {
		return nil, 0, err
	}
	if _, err := s.resolve(rel); err != nil {
		return nil, 0, err
	}
	f, info, err := openVerifiedFile(s.root, rel)
	if err != nil {
		return nil, 0, err
	}
	if err := ctx.Err(); err != nil {
		_ = f.Close()
		return nil, 0, err
	}
	return f, info.Size(), nil
}

// Copy atomically copies srcRel to dstRel. Copying a path onto itself is a
// validated no-op.
func (s *Store) Copy(ctx context.Context, srcRel, dstRel string) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	src, _, err := s.Open(ctx, srcRel)
	if err != nil {
		return err
	}
	defer src.Close()
	srcFull, err := s.resolve(srcRel)
	if err != nil {
		return err
	}
	dstFull, err := s.resolve(dstRel)
	if err != nil {
		return err
	}
	if srcFull == dstFull {
		return nil
	}
	return s.writeAtomic(ctx, dstRel, src)
}

// Delete removes rel. Missing files are a successful no-op (idempotent).
func (s *Store) Delete(ctx context.Context, rel string) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	full, err := s.resolve(rel)
	if err != nil {
		return err
	}
	info, err := os.Lstat(full)
	if err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		return err
	}
	if info.Mode()&os.ModeSymlink != 0 {
		return apperr.Validation("media path must not be a symlink", rel)
	}
	if info.IsDir() {
		return apperr.Validation("media path is a directory", rel)
	}
	if err := os.Remove(full); err != nil && !os.IsNotExist(err) {
		return err
	}
	return nil
}

// DeleteChatOwner removes the chat's image and audio directories (idempotent).
func (s *Store) DeleteChatOwner(ctx context.Context, chatID string) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if err := validateSegment("chat id", chatID); err != nil {
		return err
	}
	return errors.Join(s.deleteOwnerDir(ctx, "images/"+chatID), s.deleteOwnerDir(ctx, "audio/"+chatID))
}

// DeleteGalleryOwner removes the whole gallery/<kind>/<entityID> directory
// (idempotent).
func (s *Store) DeleteGalleryOwner(ctx context.Context, kind, entityID string) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if err := validateSegment("entity kind", kind); err != nil {
		return err
	}
	if err := validateSegment("entity id", entityID); err != nil {
		return err
	}
	return s.deleteOwnerDir(ctx, "gallery/"+kind+"/"+entityID)
}

func (s *Store) deleteOwnerDir(ctx context.Context, relDir string) error {
	full, err := s.resolve(relDir)
	if err != nil {
		return err
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	info, err := os.Lstat(full)
	if err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		return err
	}
	if info.Mode()&os.ModeSymlink != 0 {
		return apperr.Validation("media owner path must not be a symlink", relDir)
	}
	if !info.IsDir() {
		return apperr.Validation("media owner path is not a directory", relDir)
	}
	if err := os.RemoveAll(full); err != nil {
		return err
	}
	return nil
}
