package tokenizer

import (
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"embed"
	"encoding/base64"
	"encoding/hex"
	"fmt"
	"io"
	"path"
	"strconv"

	"github.com/pkoukk/tiktoken-go"
)

// The BPE tables ship in the binary, so counting never needs the network. They
// are OpenAI's files, compressed (MIT; server/THIRD_PARTY_NOTICES.txt).
//
//go:embed tables/*.tiktoken.gz
var tableFiles embed.FS

// tableSums are the SHA-256 sums of the uncompressed files, as pinned by
// tiktoken's own tiktoken_ext/openai_public.py.
var tableSums = map[string]string{
	"cl100k_base.tiktoken": "223921b76ee99bde995b7ff738513eef100fb51d18c93597a113bcffe865b2a7",
	"o200k_base.tiktoken":  "446a9538cb6c348e3516120d7c08b09f57c36495e2acfffe59a5bf8b0cfb1a2d",
	"p50k_base.tiktoken":   "94b5ca7dff4d00767bc256fdd1b27e5b17361d7b8a5f968547f9f23eb70d2069",
	"r50k_base.tiktoken":   "306cd27f03c1a714eca7108e03d66b7dc042abe8c258b44c199a7ed9838dd930",
}

func init() { UseShippedTables() }

// UseShippedTables makes tiktoken-go read the tables in the binary instead of
// downloading them. It holds from package init on; only a test that installed
// its own loader needs to call it again.
func UseShippedTables() { tiktoken.SetBpeLoader(shippedTables{}) }

// shippedTables is a tiktoken.BpeLoader without a network path: a table that is
// not shipped is an error.
type shippedTables struct{}

// LoadTiktokenBpe gets the download address of a table; its last part names the
// shipped file.
func (shippedTables) LoadTiktokenBpe(url string) (map[string]int, error) {
	name := path.Base(url)
	sum, ok := tableSums[name]
	if !ok {
		return nil, fmt.Errorf("tokenizer: table %q is not shipped", name)
	}
	data, err := readTable(name)
	if err != nil {
		return nil, fmt.Errorf("tokenizer: read table %q: %w", name, err)
	}
	if got := sha256.Sum256(data); hex.EncodeToString(got[:]) != sum {
		return nil, fmt.Errorf("tokenizer: table %q does not match its checksum", name)
	}
	return parseTable(data)
}

func readTable(name string) ([]byte, error) {
	f, err := tableFiles.Open("tables/" + name + ".gz")
	if err != nil {
		return nil, err
	}
	defer f.Close()
	zr, err := gzip.NewReader(f)
	if err != nil {
		return nil, err
	}
	return io.ReadAll(zr)
}

// parseTable reads lines of "<base64 token> <rank>".
func parseTable(data []byte) (map[string]int, error) {
	ranks := make(map[string]int, bytes.Count(data, []byte("\n")))
	for line := range bytes.Lines(data) {
		line = bytes.TrimSpace(line)
		if len(line) == 0 {
			continue
		}
		encoded, rankText, ok := bytes.Cut(line, []byte(" "))
		if !ok {
			return nil, fmt.Errorf("tokenizer: malformed table line %q", line)
		}
		token, err := base64.StdEncoding.DecodeString(string(encoded))
		if err != nil {
			return nil, fmt.Errorf("tokenizer: table token: %w", err)
		}
		rank, err := strconv.Atoi(string(rankText))
		if err != nil {
			return nil, fmt.Errorf("tokenizer: table rank: %w", err)
		}
		ranks[string(token)] = rank
	}
	return ranks, nil
}
