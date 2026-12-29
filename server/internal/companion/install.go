package companion

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

// The packages and models are large and change far less often than the app, so
// they are installed once per user, outside the app folder, and every copy of
// the app finds them there:
//
//	<user folder>/chronicles-decree/companion/
//	  packages-<lockfile hash>/  node_modules, and in dist the script of each app build
//	  models/
//
// Packages belong to one lockfile: app builds that need other versions install
// beside each other, and a build with the same lockfile needs no setup. An
// install inside the app folder (a checkout, a service, a container, a portable
// copy) goes first and keeps its models in the data folder.

// packagesUnused is how long packages of another version stay without a start.
const packagesUnused = 30 * 24 * time.Hour

// usedMarker is rewritten at every start from shared packages.
const usedMarker = "used"

// place is where the sidecar runs from.
type place struct {
	Script string // what node runs; its packages are found from there
	Models string
	Shared bool
}

func (p place) dir() string { return companionDir(p.Script) }

// sharedRoot is the user's companion folder, "" when there is no user folder.
func sharedRoot(probe NodeProbe) string {
	var base string
	home := strings.TrimSpace(probe.Getenv("HOME"))
	switch {
	case probe.GOOS == "windows":
		base = strings.TrimSpace(probe.Getenv("LOCALAPPDATA"))
	case probe.GOOS == "darwin" && home != "":
		base = filepath.Join(home, "Library", "Application Support")
	default:
		if base = strings.TrimSpace(probe.Getenv("XDG_DATA_HOME")); base == "" && home != "" {
			base = filepath.Join(home, ".local", "share")
		}
	}
	if !filepath.IsAbs(base) {
		return ""
	}
	return filepath.Join(base, "chronicles-decree", "companion")
}

// sharedPackages is the shared folder of the packages this app build needs.
func sharedPackages(script string, probe NodeProbe) string {
	root := sharedRoot(probe)
	if root == "" {
		return ""
	}
	lock, err := os.ReadFile(filepath.Join(companionDir(script), "package-lock.json"))
	if err != nil {
		return ""
	}
	return filepath.Join(root, "packages-"+shortHash(bytes.ReplaceAll(lock, []byte("\r"), nil)))
}

func shortHash(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:6])
}

// isCheckout tells a source checkout, which builds the script itself.
func isCheckout(script string, probe NodeProbe) bool {
	_, err := probe.Stat(filepath.Join(companionDir(script), "build.mjs"))
	return err == nil
}

// packagesNote says what is missing from the packages in dir, "" when nothing.
func packagesNote(dir string, probe NodeProbe) string {
	modules := filepath.Join(dir, "node_modules")
	// onnxruntime-node arrives with transformers; both must be installed.
	for _, name := range []string{filepath.Join("@huggingface", "transformers"), "onnxruntime-node", "js-tiktoken"} {
		if _, err := probe.Stat(filepath.Join(modules, name, "package.json")); err != nil {
			return "its packages are not installed"
		}
	}
	// npm writes this file last, so a stopped or running install lacks it.
	if _, err := probe.Stat(filepath.Join(modules, ".package-lock.json")); err != nil {
		return "its packages are not completely installed"
	}
	return ""
}

// locate finds the installed sidecar for the app's script: in the app folder,
// else in the user's folder. Without any install it is the app folder, where
// ResolveNode then says what is missing.
func locate(script, dataDir string, probe NodeProbe) (place, error) {
	probe = probe.withDefaults()
	inApp := place{Script: script, Models: cacheDir(dataDir)}
	if script == "" || isCheckout(script, probe) || packagesNote(companionDir(script), probe) == "" {
		return inApp, nil
	}
	dir := sharedPackages(script, probe)
	if dir == "" || packagesNote(dir, probe) != "" {
		return inApp, nil
	}
	return shareScript(script, dir)
}

// shareScript puts the app's script beside the shared packages, because node
// looks for packages from the script's own folder. Its name carries its
// content, so app builds with different scripts do not disturb each other.
func shareScript(script, dir string) (place, error) {
	code, err := os.ReadFile(script)
	if err != nil {
		return place{}, fmt.Errorf("read the companion script: %w", err)
	}
	shared := place{
		Script: filepath.Join(dir, "dist", "compressor_server-"+shortHash(code)+".mjs"),
		Models: filepath.Join(filepath.Dir(dir), "models"),
		Shared: true,
	}
	if have, err := os.ReadFile(shared.Script); err != nil || !bytes.Equal(have, code) {
		if err := os.MkdirAll(filepath.Dir(shared.Script), 0o755); err != nil {
			return place{}, err
		}
		part := shared.Script + "." + strconv.Itoa(os.Getpid())
		if err := os.WriteFile(part, code, 0o644); err != nil {
			return place{}, err
		}
		if err := os.Rename(part, shared.Script); err != nil {
			_ = os.Remove(part)
			return place{}, err
		}
	}
	_ = os.WriteFile(filepath.Join(dir, usedMarker), nil, 0o644)
	return shared, nil
}

// installShared installs the packages beside their final folder and moves them
// there when complete, so a stopped setup or two at once leave nothing broken.
func installShared(ctx context.Context, script, dir string, env SetupEnv, npm func(dir string) error) error {
	if err := os.MkdirAll(filepath.Dir(dir), 0o755); err != nil {
		return err
	}
	fresh, err := os.MkdirTemp(filepath.Dir(dir), filepath.Base(dir)+".new-")
	if err != nil {
		return err
	}
	defer func() { _ = os.RemoveAll(fresh) }()
	for _, name := range []string{"package.json", "package-lock.json"} {
		data, err := os.ReadFile(filepath.Join(companionDir(script), name))
		if err != nil {
			return err
		}
		if err := os.WriteFile(filepath.Join(fresh, name), data, 0o644); err != nil {
			return err
		}
	}
	if err := npm(fresh); err != nil {
		return err
	}
	if note := packagesNote(fresh, env.Probe); note != "" {
		return errors.New(note)
	}
	// A virus scanner may hold a new file for a moment.
	for try := 0; ; try++ {
		if packagesNote(dir, env.Probe) == "" {
			return nil // another setup was first
		}
		_ = os.RemoveAll(dir) // what is there is not a complete install
		if err = os.Rename(fresh, dir); err == nil || try == 20 {
			return err
		}
		if werr := env.Wait(ctx, 500*time.Millisecond); werr != nil {
			return werr
		}
	}
}

// takeAway removes a folder unless something in it is in use: Windows refuses
// the rename then, and nothing is half removed.
func takeAway(dir string) error {
	if _, err := os.Lstat(dir); errors.Is(err, os.ErrNotExist) {
		return nil
	}
	gone := dir + ".old-" + strconv.FormatInt(time.Now().UnixNano(), 36)
	if err := os.Rename(dir, gone); err != nil {
		return fmt.Errorf("%s is in use: stop the companion in Server > Companion, or close every copy of the app, and try again (%w)", dir, err)
	}
	return os.RemoveAll(gone)
}

// sweepShared removes what stopped setups left and packages of other versions
// that no copy of the app has started for a while.
func sweepShared(root, keep string, now time.Time) {
	entries, _ := os.ReadDir(root)
	for _, entry := range entries {
		dir := filepath.Join(root, entry.Name())
		if !strings.HasPrefix(entry.Name(), "packages-") || dir == keep {
			continue
		}
		limit, at := packagesUnused, filepath.Join(dir, usedMarker)
		if strings.Contains(entry.Name(), ".") {
			limit, at = 24*time.Hour, dir
		}
		info, err := os.Stat(at)
		if err != nil {
			info, err = os.Stat(dir)
		}
		if err == nil && now.Sub(info.ModTime()) > limit {
			_ = takeAway(dir)
		}
	}
}

// RunRemove removes the packages and models: the user's shared ones, and those
// in this app folder and data folder. A checkout keeps its packages.
func RunRemove(script, dataDir string, out io.Writer) error {
	return runRemove(script, dataDir, out, NodeProbe{}.withDefaults())
}

func runRemove(script, dataDir string, out io.Writer, probe NodeProbe) error {
	var dirs []string
	if root := sharedRoot(probe); root != "" {
		dirs = append(dirs, root)
	}
	if script != "" && !isCheckout(script, probe) {
		dirs = append(dirs, filepath.Join(companionDir(script), "node_modules"))
	}
	if models := cacheDir(dataDir); models != "" {
		dirs = append(dirs, models)
	}
	removed := false
	for _, dir := range dirs {
		if _, err := os.Stat(dir); err != nil {
			continue
		}
		if err := takeAway(dir); err != nil {
			return err
		}
		removed = true
		_, _ = fmt.Fprintf(out, "removed %s\n", dir)
	}
	if !removed {
		_, _ = fmt.Fprintln(out, "The companion is not installed; nothing to remove.")
	}
	return nil
}
