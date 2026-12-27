package api

import (
	"encoding/json"
	"fmt"
	"slices"
	"strconv"
	"testing"
)

func TestModelListStatesEffortsAndCacheWritePrices(t *testing.T) {
	var rows []providerModel
	if err := json.Unmarshal([]byte(`[
		{"id":"free","reasoning":{"mandatory":false,"supported_efforts":["high","low"]},
		 "pricing":{"prompt":"0.000001","completion":"0.000002","input_cache_write":"0.00000125"}},
		{"id":"must","reasoning":{"mandatory":true,"supported_efforts":null}},
		{"id":"nano","reasoning_efforts":["none","medium","other"],
		 "pricing":{"unit":"per_million_tokens","prompt":1,"completion":2,"cacheWriteInputPer1kTokens":0.00125,"cacheWriteInputPer1kTokens1h":0.002}},
		{"id":"flag","reasoning":true}
	]`), &rows); err != nil {
		t.Fatal(err)
	}
	got := []string{}
	for _, m := range modelsFromProvider(rows) {
		got = append(got, fmt.Sprintf("%s %v %.2f %.2f", m.ID, m.ReasoningEfforts, m.CacheWriteCostPerMillion, m.CacheWrite1hCostPerMillion))
	}
	want := []string{
		"free [none low high] 1.25 0.00", "must [minimal low medium high xhigh max] 0.00 0.00",
		"nano [none medium] 1.25 2.00", "flag [] 0.00 0.00",
	}
	if !slices.Equal(got, want) {
		t.Errorf("models = %q", got)
	}
}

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
