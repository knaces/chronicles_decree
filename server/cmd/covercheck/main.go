// Command covercheck enforces coverage floors over a Go cover profile.
//
// The gate exists so coverage cannot silently decay: `go test` writes the
// profile once, and this tool checks the total plus a curated set of foundation
// packages. Floors sit a few points under the committed baseline; lowering one
// is a deliberate decision recorded with the code change, raising one as the
// suite improves is routine.
//
//	go test -coverprofile=coverage.out ./...
//	go run ./cmd/covercheck -profile coverage.out
package main

import (
	"bufio"
	"flag"
	"fmt"
	"io"
	"os"
	"sort"
	"strconv"
	"strings"
)

// minTotal is the whole-module statement floor (baseline ~68.5%).
const minTotal = 65.0

// floors are per-package statement floors, keyed by the package path relative
// to the module root (e.g. "chat/prompt"). Only packages the foundation relies
// on are listed; anything else is reported without a floor.
var floors = map[string]float64{
	"action":       95,
	"chat":         72,
	"chat/prompt":  90,
	"chatsettings": 60,
	"character":    75,
	"compressor":   65,
	"httpapi":      58,
	"lorebooks":    84,
	"scroll":       80,
	"storage":      45,
	"universe":     68,
	"user":         32,
}

// coverage is the parsed profile.
type coverage struct {
	// packages maps a package path (relative to the module root) to the
	// percentage of statements covered.
	packages map[string]float64
	total    float64
}

// violation is one unmet floor.
type violation struct {
	Package string
	Actual  float64
	Floor   float64
}

func main() {
	profile := flag.String("profile", "coverage.out", "cover profile written by go test -coverprofile")
	min := flag.Float64("min-total", minTotal, "minimum total statement coverage in percent")
	list := flag.Bool("list", false, "list every package, not just the ones with a floor")
	flag.Parse()

	file, err := os.Open(*profile)
	if err != nil {
		fmt.Fprintf(os.Stderr, "covercheck: %v (run go test -coverprofile first)\n", err)
		os.Exit(1)
	}
	defer func() { _ = file.Close() }()
	cov, err := parseProfile(file)
	if err != nil {
		fmt.Fprintf(os.Stderr, "covercheck: %v\n", err)
		os.Exit(1)
	}
	if len(cov.packages) == 0 {
		fmt.Fprintln(os.Stderr, "covercheck: profile has no statements")
		os.Exit(1)
	}
	failed := report(os.Stdout, cov, floors, *min, *list)
	if len(failed) > 0 {
		fmt.Fprintf(os.Stderr, "covercheck: %d coverage floor(s) missed\n", len(failed))
		os.Exit(1)
	}
}

// parseProfile reads a Go cover profile and aggregates statements per package.
func parseProfile(r io.Reader) (coverage, error) {
	type tally struct{ total, covered int }
	tallies := map[string]*tally{}
	scanner := bufio.NewScanner(r)
	scanner.Buffer(make([]byte, 0, 64*1024), 1024*1024)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" || strings.HasPrefix(line, "mode:") {
			continue
		}
		// path:startLine.startCol,endLine.endCol numStmt count
		colon := strings.LastIndex(line, ":")
		if colon <= 0 {
			return coverage{}, fmt.Errorf("malformed profile line: %q", line)
		}
		file := line[:colon]
		fields := strings.Fields(line[colon+1:])
		if len(fields) != 3 {
			return coverage{}, fmt.Errorf("malformed profile line: %q", line)
		}
		statements, err := strconv.Atoi(fields[1])
		if err != nil {
			return coverage{}, fmt.Errorf("malformed statement count in %q: %w", line, err)
		}
		count, err := strconv.Atoi(fields[2])
		if err != nil {
			return coverage{}, fmt.Errorf("malformed hit count in %q: %w", line, err)
		}
		pkg := packageOf(file)
		t, ok := tallies[pkg]
		if !ok {
			t = &tally{}
			tallies[pkg] = t
		}
		t.total += statements
		if count > 0 {
			t.covered += statements
		}
	}
	if err := scanner.Err(); err != nil {
		return coverage{}, err
	}
	cov := coverage{packages: make(map[string]float64, len(tallies))}
	var total, covered int
	for pkg, t := range tallies {
		if t.total == 0 {
			continue
		}
		cov.packages[pkg] = 100 * float64(t.covered) / float64(t.total)
		total += t.total
		covered += t.covered
	}
	if total > 0 {
		cov.total = 100 * float64(covered) / float64(total)
	}
	return cov, nil
}

// packageOf maps a profile file path to its package label relative to the
// module root: ".../src/chat/prompt/prompt.go" -> "chat/prompt".
func packageOf(file string) string {
	file = strings.ReplaceAll(file, "\\", "/")
	const marker = "/src/"
	if idx := strings.LastIndex(file, marker); idx >= 0 {
		file = file[idx+len(marker):]
	}
	slash := strings.LastIndex(file, "/")
	if slash < 0 {
		return "."
	}
	return file[:slash]
}

// report prints the result and returns every missed floor (total first).
func report(w io.Writer, cov coverage, floors map[string]float64, min float64, list bool) []violation {
	var failed []violation
	totalOK := cov.total >= min
	_, _ = fmt.Fprintf(w, "coverage: %.1f%% total (floor %.1f%%) %s\n", cov.total, min, pass(totalOK))
	if !totalOK {
		failed = append(failed, violation{Package: "total", Actual: cov.total, Floor: min})
	}

	names := make([]string, 0, len(cov.packages))
	for name := range cov.packages {
		names = append(names, name)
	}
	sort.Strings(names)
	for _, name := range names {
		floor, hasFloor := floors[name]
		if hasFloor {
			ok := cov.packages[name] >= floor
			_, _ = fmt.Fprintf(w, "  %-16s %5.1f%%  floor %5.1f%%  %s\n", name, cov.packages[name], floor, pass(ok))
			if !ok {
				failed = append(failed, violation{Package: name, Actual: cov.packages[name], Floor: floor})
			}
			continue
		}
		if list {
			_, _ = fmt.Fprintf(w, "  %-16s %5.1f%%  (no floor)\n", name, cov.packages[name])
		}
	}
	return failed
}

func pass(ok bool) string {
	if ok {
		return "ok"
	}
	return "FAIL"
}
