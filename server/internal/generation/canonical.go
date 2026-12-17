package generation

import (
	"bytes"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"math"
	"strconv"
	"strings"

	"chronicles-decree/server/internal/apperr"
)

// newID returns prefix plus 32 hex chars from crypto/rand.
func newID(prefix string) string {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		panic("generation: random id generation failed: " + err.Error())
	}
	return prefix + hex.EncodeToString(b[:])
}

func newActionID() string   { return newID("act_") }
func newJobID() string      { return newID("job_") }
func newCommandKey() string { return newID("cmd_") }

// canonicalizeJSONValue normalizes one decoded JSON value: objects/maps keep
// sorted keys when marshaled, integers become int64, other numbers use
// strconv.FormatFloat('g', -1, 64).
func canonicalizeJSONValue(v any) (any, error) {
	switch x := v.(type) {
	case nil:
		return nil, nil
	case bool:
		return x, nil
	case string:
		return x, nil
	case json.Number:
		return canonicalizeNumberString(string(x))
	case int:
		return int64(x), nil
	case int8:
		return int64(x), nil
	case int16:
		return int64(x), nil
	case int32:
		return int64(x), nil
	case int64:
		return x, nil
	case uint:
		return int64(x), nil
	case uint8:
		return int64(x), nil
	case uint16:
		return int64(x), nil
	case uint32:
		return int64(x), nil
	case uint64:
		if x > math.MaxInt64 {
			return nil, apperr.Validation("invalid number", "number is out of range")
		}
		return int64(x), nil
	case float64:
		return canonicalizeFloat(x)
	case float32:
		return canonicalizeFloat(float64(x))
	case json.RawMessage:
		raw, err := canonicalJSONBytes(x)
		if err != nil {
			return nil, err
		}
		dec := json.NewDecoder(bytes.NewReader(raw))
		dec.UseNumber()
		var out any
		if err := dec.Decode(&out); err != nil {
			return nil, apperr.Validation("invalid number", err.Error())
		}
		return out, nil
	case map[string]any:
		out := make(map[string]any, len(x))
		for k, val := range x {
			cv, err := canonicalizeJSONValue(val)
			if err != nil {
				return nil, err
			}
			out[k] = cv
		}
		return out, nil
	case []any:
		out := make([]any, len(x))
		for i, val := range x {
			cv, err := canonicalizeJSONValue(val)
			if err != nil {
				return nil, err
			}
			out[i] = cv
		}
		return out, nil
	default:
		return nil, apperr.Validation("invalid payload value", "unsupported JSON value")
	}
}

func canonicalizeNumberString(s string) (any, error) {
	if i, err := strconv.ParseInt(s, 10, 64); err == nil {
		return i, nil
	}
	f, err := strconv.ParseFloat(s, 64)
	if err != nil || math.IsNaN(f) || math.IsInf(f, 0) {
		return nil, apperr.Validation("invalid number", s)
	}
	return canonicalizeFloat(f)
}

func canonicalizeFloat(f float64) (any, error) {
	if math.IsNaN(f) || math.IsInf(f, 0) {
		return nil, apperr.Validation("invalid number", "non-finite number")
	}
	if math.Trunc(f) == f && f >= -9223372036854775808.0 && f < 9223372036854775808.0 {
		return int64(f), nil
	}
	return json.Number(strconv.FormatFloat(f, 'g', -1, 64)), nil
}

func marshalCanonicalValue(v any) ([]byte, error) {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(v); err != nil {
		return nil, apperr.Validation("invalid payload", "payload cannot be encoded")
	}
	b := buf.Bytes()
	return bytes.TrimRight(b, "\n"), nil
}

// canonicalJSONMap canonicalizes a generic map (sorted keys, normalized
// numbers) and returns its compact canonical JSON bytes.
func canonicalJSONMap(m map[string]any) ([]byte, error) {
	v, err := canonicalizeJSONValue(m)
	if err != nil {
		return nil, err
	}
	return marshalCanonicalValue(v)
}

// canonicalJSONBytes parses arbitrary JSON with UseNumber, rejects trailing
// data, canonicalizes numbers/keys, and returns compact canonical bytes.
func canonicalJSONBytes(raw json.RawMessage) ([]byte, error) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 {
		return nil, apperr.Validation("invalid action payload", "payload is required")
	}
	dec := json.NewDecoder(bytes.NewReader(trimmed))
	dec.UseNumber()
	var v any
	if err := dec.Decode(&v); err != nil {
		return nil, apperr.Validation("invalid action payload", "payload must be valid JSON")
	}
	if err := ensureJSONEOF(dec); err != nil {
		return nil, apperr.Validation("invalid action payload", "unexpected trailing data")
	}
	cv, err := canonicalizeJSONValue(v)
	if err != nil {
		return nil, err
	}
	return marshalCanonicalValue(cv)
}

func ensureJSONEOF(dec *json.Decoder) error {
	var extra any
	err := dec.Decode(&extra)
	if err == io.EOF {
		return nil
	}
	if err == nil {
		return errors.New("trailing data")
	}
	return err
}

// canonicalizePayload validates that raw is a JSON object, canonicalizes it,
// and also returns the decoded generic map (standard float64 numbers).
func canonicalizePayload(raw json.RawMessage) ([]byte, map[string]any, error) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 {
		return nil, nil, apperr.Validation("invalid action payload", "payload is required")
	}
	// First ensure it is a JSON object at the top level.
	dec := json.NewDecoder(bytes.NewReader(trimmed))
	dec.UseNumber()
	var top any
	if err := dec.Decode(&top); err != nil {
		return nil, nil, apperr.Validation("invalid action payload", "payload must be a JSON object")
	}
	if err := ensureJSONEOF(dec); err != nil {
		return nil, nil, apperr.Validation("invalid action payload", "unexpected trailing data")
	}
	obj, ok := top.(map[string]any)
	if !ok {
		return nil, nil, apperr.Validation("invalid action payload", "payload must be a JSON object")
	}
	canonical, err := canonicalJSONBytes(trimmed)
	if err != nil {
		return nil, nil, err
	}
	var decoded map[string]any
	if err := json.Unmarshal(canonical, &decoded); err != nil {
		return nil, nil, apperr.Validation("invalid action payload", "payload must be a JSON object")
	}
	if decoded == nil {
		decoded = map[string]any{}
	}
	_ = obj
	return canonical, decoded, nil
}

// bodyHash returns the sha256 hex of the canonical hash input
// {"owner_kind":...,"owner_id":...,"type":...,"payload":<canonical>}.
func bodyHash(owner Owner, typ string, canonicalPayload []byte) string {
	var b strings.Builder
	b.WriteString(`{"owner_kind":`)
	b.WriteString(jsonString(string(owner.Kind)))
	b.WriteString(`,"owner_id":`)
	b.WriteString(jsonString(owner.ID))
	b.WriteString(`,"type":`)
	b.WriteString(jsonString(typ))
	b.WriteString(`,"payload":`)
	b.Write(canonicalPayload)
	b.WriteByte('}')
	sum := sha256.Sum256([]byte(b.String()))
	return hex.EncodeToString(sum[:])
}

func jsonString(s string) string {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	_ = enc.Encode(s)
	return strings.TrimRight(buf.String(), "\n")
}

func validateIdempotencyKey(key string) error {
	if key == "" {
		return apperr.Validation("invalid idempotency key", "Idempotency-Key is required")
	}
	if len(key) > 128 {
		return apperr.Validation("invalid idempotency key", "Idempotency-Key is too long")
	}
	return nil
}
