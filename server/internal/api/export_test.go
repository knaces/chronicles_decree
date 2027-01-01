package api

import (
	"context"
	"errors"
	"io"
)

// Chat reads one whole answer for the tests, over the path the program uses.
func (c *Client) Chat(ctx context.Context, protocol Protocol, ep Endpoint, auth Auth, headers map[string]string, req *Request, emit func(StreamEvent) error) (string, error) {
	stream, err := c.OpenChat(ctx, protocol, ep, auth, headers, req)
	if err != nil {
		return "", err
	}
	defer func() { _ = stream.Close() }()
	for {
		ev, err := stream.Next(ctx)
		if errors.Is(err, io.EOF) {
			return stream.FinalText, nil
		}
		if err != nil {
			return stream.FinalText, err
		}
		if emit != nil {
			if err := emit(ev); err != nil {
				return stream.FinalText, err
			}
		}
	}
}
