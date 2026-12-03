package compressor

import "time"

// testConfig is the built-in server compression baseline used by tests (the
// shipped app block is the production seed source).
func testConfig() Config {
	return Config{
		Enabled: true, Profile: ProfileBalanced,
		Provider: "auto", Model: DefaultModel, Quantize: "auto",
		Rate: 0.65, KeepTurns: 8, MinChars: 80,
		Endpoint:        defaultEndpoint(),
		Timeout:         60 * time.Second,
		MaxPerScan:      4,
		ForceTokens:     []string{"\n", "\"", "*", "!", "?", "I", "you", "he", "she", "they"},
		DropConsecutive: true,
	}
}
