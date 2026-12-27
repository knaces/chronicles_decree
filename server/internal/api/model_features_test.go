package api

import (
	"encoding/json"
	"fmt"
	"slices"
	"strconv"
	"testing"
)

func TestModelListStatesPDFVisionAndRetirement(t *testing.T) {
	var rows []providerModel
	if err := json.Unmarshal([]byte(`[
		{"id":"nano/pdf","capabilities":{"pdf_upload":true}},
		{"id":"nano/none","capabilities":{"pdf_upload":false},"retirement_date":null},
		{"id":"router/file","architecture":{"input_modalities":["text","image","file"]},"supported_parameters":["reasoning"],"expiration_date":"2027-01-31"},
		{"id":"router/text","architecture":{"input_modalities":["text"]},"expiration_date":12},
		{"id":"plain"}
	]`), &rows); err != nil {
		t.Fatal(err)
	}
	got := []string{}
	for _, m := range modelsFromProvider(rows) {
		takes := "unsaid"
		if m.TakesPDF != nil {
			takes = strconv.FormatBool(*m.TakesPDF)
		}
		got = append(got, fmt.Sprint(m.ID, " ", takes, " ", m.SupportsVision, " ", m.SupportsReasoning, " ", m.RetiresOn))
	}
	want := []string{
		"nano/pdf true false false ", "nano/none false false false ", "router/file true true true 2027-01-31",
		"router/text false false false ", "plain unsaid false false ",
	}
	if !slices.Equal(got, want) {
		t.Errorf("models = %q", got)
	}
}
