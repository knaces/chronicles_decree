package api

import (
	"encoding/json"
	"testing"
)

func TestUsageWireRouterAndDeepSeekShapes(t *testing.T) {
	parse := func(raw string) Usage {
		var wire usageWire
		if err := json.Unmarshal([]byte(raw), &wire); err != nil {
			t.Fatal(err)
		}
		return *wire.usage()
	}

	router := parse(`{"prompt_tokens":100,"completion_tokens":20,"cost":0.0012,
		"prompt_tokens_details":{"cached_tokens":80,"cache_write_tokens":10},
		"completion_tokens_details":{"reasoning_tokens":5}}`)
	if router.PromptTokens != 100 || router.CacheReadTokens != 80 || router.CacheCreationTokens != 10 ||
		router.ReasoningTokens != 5 || router.CostUSD == nil || *router.CostUSD != 0.0012 || len(router.Raw) == 0 {
		t.Fatalf("router usage = %+v", router)
	}

	openCode := parse(`{"prompt_tokens":1200,"completion_tokens":300,"cost":0,
		"opencode":{"billing_source":"go","list_cost":0.004,
		"tokens":{"input":1200,"output":300,"reasoning":120,"cache_read":8000,"cache_write_5m":0}}}`)
	if openCode.PromptTokens != 9200 || openCode.CacheReadTokens != 8000 || openCode.ReasoningTokens != 120 ||
		openCode.TotalTokens != 9500 || openCode.CostUSD == nil || *openCode.CostUSD != 0.004 {
		t.Fatalf("opencode usage = %+v", openCode)
	}

	// A cache miss count is uncached input, not a billed cache write.
	deepseek := parse(`{"prompt_tokens":100,"completion_tokens":20,
		"prompt_cache_hit_tokens":60,"prompt_cache_miss_tokens":40}`)
	if deepseek.CacheReadTokens != 60 || deepseek.CacheCreationTokens != 0 || !deepseek.HasCacheReadSignal() {
		t.Fatalf("deepseek usage = %+v", deepseek)
	}
}
