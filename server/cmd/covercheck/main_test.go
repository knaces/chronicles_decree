package main

import (
	"bytes"
	"strings"
	"testing"
)

const sampleProfile = `mode: set
chronicles-decree/server/src/action/action.go:10.1,12.2 4 1
chronicles-decree/server/src/action/action.go:14.1,16.2 4 0
chronicles-decree/server/src/scroll/budget.go:20.1,22.2 2 1
chronicles-decree/server/src/chat/prompt/prompt.go:5.1,9.2 3 1
chronicles-decree/server/cmd/dbtool/main.go:1.1,2.2 0 0
`

func TestParseProfile(t *testing.T) {
	t.Parallel()
	cov, err := parseProfile(strings.NewReader(sampleProfile))
	if err != nil {
		t.Fatalf("parseProfile: %v", err)
	}
	want := map[string]float64{
		"action":      50,
		"scroll":      100,
		"chat/prompt": 100,
	}
	for pkg, value := range want {
		if got := cov.packages[pkg]; got != value {
			t.Errorf("%s coverage = %v, want %v", pkg, got, value)
		}
	}
	if _, ok := cov.packages["cmd/dbtool"]; ok {
		t.Error("zero-statement packages should be dropped")
	}
	// 9 of 13 statements covered (the zero-hit block and the empty block).
	if cov.total < 69.2 || cov.total > 69.3 {
		t.Errorf("total = %v, want ~69.2", cov.total)
	}
}

func TestParseProfileRejectsJunk(t *testing.T) {
	t.Parallel()
	for _, bad := range []string{
		"mode: set\nno-colon-here\n",
		"mode: set\na/b.go:1.1,2.2 notanumber 1\n",
		"mode: set\na/b.go:1.1,2.2 2\n",
	} {
		if _, err := parseProfile(strings.NewReader(bad)); err == nil {
			t.Errorf("expected an error for %q", bad)
		}
	}
}

func TestReportFloors(t *testing.T) {
	t.Parallel()
	cov := coverage{
		total: 70,
		packages: map[string]float64{
			"action": 90,
			"chat":   60,
			"scroll": 85,
		},
	}
	var out bytes.Buffer
	failed := report(&out, cov, map[string]float64{"action": 95, "chat": 58, "scroll": 80}, 65, true)
	if len(failed) != 1 || failed[0].Package != "action" {
		t.Fatalf("failed = %+v, want only action", failed)
	}
	text := out.String()
	if !strings.Contains(text, "ACTION") && !strings.Contains(text, " action") {
		t.Fatalf("report missing action row:\n%s", text)
	}
	if !strings.Contains(text, "FAIL") || !strings.Contains(text, "ok") {
		t.Fatalf("report should mark pass/fail:\n%s", text)
	}

	// The total floor is reported first when missed.
	out.Reset()
	failed = report(&out, coverage{total: 60, packages: map[string]float64{"chat": 70}}, nil, 65, false)
	if len(failed) != 1 || failed[0].Package != "total" {
		t.Fatalf("failed = %+v, want the total", failed)
	}
}
