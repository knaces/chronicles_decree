package webfetch

import (
	"context"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"golang.org/x/net/html/charset"

	"chronicles-decree/server/internal/apperr"
)

const (
	pageTimeout  = 20 * time.Second
	maxPageBytes = 4 << 20
	// MaxPageRunes bounds the text kept from one page.
	MaxPageRunes = 40_000
	maxTitle     = 200
	fileTimeout  = 60 * time.Second
	userAgent    = "Mozilla/5.0 (compatible; PageReader/1.0)"
)

// Page is the readable text of one web page. It is untrusted.
type Page struct {
	URL       string // after redirects
	Title     string
	Text      string
	Truncated bool
}

// Fetcher reads web pages.
type Fetcher struct {
	client *http.Client
}

// NewFetcher returns a page reader limited to public addresses.
func NewFetcher() *Fetcher { return &Fetcher{client: NewClient(false)} }

// Page downloads one HTML or plain-text page and returns its text.
func (f *Fetcher) Page(ctx context.Context, rawURL string) (Page, error) {
	u, err := ParseURL(rawURL)
	if err != nil {
		return Page{}, unreadableAddress(err.Error())
	}
	ctx, cancel := context.WithTimeout(ctx, pageTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return Page{}, unreadableAddress("not a valid address")
	}
	req.Header.Set("Accept", "text/html,application/xhtml+xml,text/plain;q=0.9,text/markdown;q=0.9")
	req.Header.Set("User-Agent", userAgent)
	res, err := f.client.Do(req)
	if err != nil {
		return Page{}, fetchError(ctx, err)
	}
	defer func() { _ = res.Body.Close() }()
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return Page{}, unreadable(fmt.Sprintf("the site answered with status %d", res.StatusCode))
	}
	contentType := res.Header.Get("Content-Type")
	kind, _, _ := mime.ParseMediaType(contentType)
	isHTML := kind == "text/html" || kind == "application/xhtml+xml"
	if !isHTML && kind != "text/plain" && kind != "text/markdown" {
		return Page{}, unreadable("it is not a web page or plain text")
	}
	limited := &io.LimitedReader{R: res.Body, N: maxPageBytes + 1}
	decoded, err := charset.NewReader(limited, contentType)
	if err != nil {
		if errors.Is(err, io.EOF) {
			return Page{}, unreadable("the page has no text")
		}
		return Page{}, fetchError(ctx, err)
	}
	body, err := io.ReadAll(decoded)
	if err != nil {
		return Page{}, fetchError(ctx, err)
	}
	if limited.N <= 0 {
		return Page{}, unreadable("the page is too large")
	}
	page := Page{URL: res.Request.URL.String()}
	if isHTML {
		page.Title, page.Text = htmlText(body)
	} else {
		page.Text = strings.TrimSpace(strings.ToValidUTF8(string(body), ""))
	}
	if page.Text == "" {
		return Page{}, unreadable("the page has no text")
	}
	page.Title, _ = clip(page.Title, maxTitle)
	page.Text, page.Truncated = clip(page.Text, MaxPageRunes)
	return page, nil
}

// File downloads one file of any type, up to maxBytes. It is untrusted.
func (f *Fetcher) File(ctx context.Context, rawURL string, maxBytes int64) ([]byte, error) {
	u, err := ParseURL(rawURL)
	if err != nil {
		return nil, unreadableAddress(err.Error())
	}
	ctx, cancel := context.WithTimeout(ctx, fileTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return nil, unreadableAddress("not a valid address")
	}
	req.Header.Set("Accept", "*/*")
	req.Header.Set("User-Agent", userAgent)
	res, err := f.client.Do(req)
	if err != nil {
		return nil, fetchError(ctx, err)
	}
	defer func() { _ = res.Body.Close() }()
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return nil, unreadable(fmt.Sprintf("the site answered with status %d", res.StatusCode))
	}
	if res.ContentLength > maxBytes {
		return nil, unreadable("the file is too large")
	}
	data, err := io.ReadAll(io.LimitReader(res.Body, maxBytes+1))
	switch {
	case err != nil:
		return nil, fetchError(ctx, err)
	case int64(len(data)) > maxBytes:
		return nil, unreadable("the file is too large")
	case len(data) == 0:
		return nil, unreadable("the file is empty")
	}
	return data, nil
}

func clip(text string, limit int) (string, bool) {
	if utf8.RuneCountInString(text) <= limit {
		return text, false
	}
	return string([]rune(text)[:limit]), true
}

func fetchError(ctx context.Context, err error) error {
	switch {
	case errors.Is(err, ErrNotPublic):
		return unreadableAddress("only public web addresses are allowed")
	case errors.Is(ctx.Err(), context.DeadlineExceeded):
		return unreadable("the site took too long to answer")
	}
	return unreadable("the site could not be reached")
}

// unreadable never carries text from the page or the network layer.
func unreadable(reason string) error {
	return apperr.New(apperr.CodeUpstream, "The address could not be read: "+reason, nil)
}

func unreadableAddress(reason string) error {
	return apperr.Validation("This address cannot be read: "+reason, "url")
}
