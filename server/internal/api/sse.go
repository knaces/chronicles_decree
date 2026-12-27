package api

import (
	"bufio"
	"encoding/json"
	"io"
	"strings"
)

// readSSE hands each data payload of an event stream to dispatch until it
// reports the end. Comments, event names and ids are skipped; a payload split
// over several data lines is joined. A body without any data is an error.
func readSSE(r io.Reader, emit func(StreamEvent) error, dispatch func(payload string) (done bool, err error)) error {
	scanner := bufio.NewScanner(r)
	scanner.Buffer(make([]byte, 0, 64*1024), 4*1024*1024)
	var frame strings.Builder
	sawData, done := false, false

	flush := func() (err error) {
		if frame.Len() == 0 {
			return nil
		}
		payload := frame.String()
		frame.Reset()
		done, err = dispatch(payload)
		return err
	}

	for !done && scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" {
			if err := flush(); err != nil {
				return err
			}
			continue
		}
		value, ok := strings.CutPrefix(line, "data:")
		if !ok {
			// Other fields and non-SSE content; provider body text is never retained.
			continue
		}
		sawData = true
		if frame.Len() > 0 {
			frame.WriteByte('\n')
		}
		frame.WriteString(strings.TrimPrefix(value, " "))
		joined := strings.TrimSpace(frame.String())
		if joined == "[DONE]" || json.Valid([]byte(joined)) {
			if err := flush(); err != nil {
				return err
			}
		}
	}
	if err := scanner.Err(); err != nil && !done {
		return emitError(emit, readFailure(err))
	}
	if !done {
		if err := flush(); err != nil {
			return err
		}
	}
	if !sawData {
		return emitError(emit, &UpstreamError{
			Status:  200,
			Type:    "non_sse",
			Code:    "non_sse",
			Message: "api: non-SSE response",
		})
	}
	return nil
}
