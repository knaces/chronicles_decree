package report

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/netip"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	"chronicles-decree/server/internal/api"
)

// redact.go decides what of a request, a setting or an error text may stand in
// a report. A value stays only when its field is known to be technical;
// everything else is replaced by its kind and size, so a new field is hidden
// until somebody adds it here.

const (
	removed      = "[removed]"
	localAddress = "[local address]"
	ownAddress   = "[own address]"
	hiddenPath   = "[path]"
	hiddenName   = "[name]"
	hiddenText   = "[chat text]"
	// gone stands for a removed key until the end: brackets would break the
	// address or path around it.
	gone = "\uE000"

	// technicalRunes bounds a value that stays: longer ones are text.
	technicalRunes = 120
	// echoWords is how many words in a row an error text may share with the
	// request before they count as chat text.
	echoWords = 3
	minName   = 3
)

// knownHosts are the public services whose address says nothing about the user.
var knownHosts = []string{
	"openrouter.ai", "nano-gpt.com", "openai.com", "chatgpt.com", "anthropic.com", "deepseek.com",
	"x.ai", "grok.com", "arliai.com", "chutes.ai", "cohere.ai", "cohere.com", "deepinfra.com",
	"featherless.ai", "fireworks.ai", "googleapis.com", "groq.com", "totalgpt.ai", "infermatic.ai",
	"llmgateway.io", "mancer.tech", "minimax.io", "mistral.ai", "moonshot.ai", "novita.ai",
	"opencode.ai", "together.ai", "together.xyz", "z.ai",
}

// technicalFields hold a word a program defines: a model, a mode, a format.
var technicalFields = fieldSet(`model models type role object protocol quality size format
	response_format output_format finish_reason reasoning reasoning_effort effort verbosity tokenizer ttl
	sampler sampler_name sampler_index scheduler class_type ckpt_name unet_name clip_name clip_name1
	clip_name2 clip_name3 vae_name lora_name control_net_name upscale_method model_name weight_dtype
	device mime_type media_type service_tier tool_choice resize_mode crop image_size aspect_ratio
	moderation image_config modalities allow order only ignore fallback fallbacks sort data_collection
	engine route pdf_input previous_response_id breakpoints breakpoint_ttl billing_mode keepalive
	provider voice mode preset sd_model_checkpoint sd_vae`)

// userNamed are maps whose keys the user or a card may have chosen.
var userNamed = fieldSet(`properties $defs definitions patternproperties metadata _meta values`)

// headerFields are maps of header values, none of which stay.
var headerFields = fieldSet(`headers extra_headers`)

func fieldSet(names string) map[string]bool {
	out := map[string]bool{}
	for _, name := range strings.Fields(names) {
		out[name] = true
	}
	return out
}

var (
	urlPattern    = regexp.MustCompile(`(?i)\b[a-z][a-z0-9+.\-]*://[^\s"'<>` + "`" + `]+`)
	emailPattern  = regexp.MustCompile(`[A-Za-z0-9._%+\-\x{E000}]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}`)
	ipv4Pattern   = regexp.MustCompile(`\b\d{1,3}(?:\.\d{1,3}){3}\b`)
	ipv6Pattern   = regexp.MustCompile(`(?i)\[?(?:[0-9a-f]{0,4}:){2,7}[0-9a-f]{0,4}(?:%[a-z0-9]+)?\]?`)
	hostPattern   = regexp.MustCompile(`(?i)\b(?:[a-z0-9](?:[a-z0-9\-]*[a-z0-9])?\.)+(?:com|net|org|io|ai|dev|app|me|co|uk|de|fr|nl|eu|us|ca|au|xyz|cloud|online|site|info|tech|tv|gg|local|lan|home|internal|localhost|localdomain|arpa)\b`)
	localhostWord = regexp.MustCompile(`(?i)\blocalhost\b`)
	windowsPath   = regexp.MustCompile(`(?:\b[A-Za-z]:[\\/]+|\\\\+[^\\/\s"'<>|]+[\\/]+)[^:*?"'<>|\r\n` + "`" + `]*`)
	unixPath      = regexp.MustCompile(`(^|[\s"'=(:,\[{` + "`" + `])((?:~|/(?:home|Users|root|mnt|media|var|opt|tmp|srv|data|etc|usr|private|Volumes|app|workspace|run)\b)/[^:*?"'<>|\r\n,;)` + "`" + `]*)`)
	pathSplit     = regexp.MustCompile(`[\\/]+`)
	fileName      = regexp.MustCompile(`^([^\s]*[^\s.]\.[A-Za-z0-9]{1,12})(.*)$`)
	dataURL       = regexp.MustCompile(`data:([A-Za-z0-9.+\-]+/[A-Za-z0-9.+\-]+)[^,\s]*;base64,([A-Za-z0-9+/=_\-]*)(?:\.\.\.)?`)
	base64Run     = regexp.MustCompile(`[A-Za-z0-9+/_\-]{200,}={0,2}`)
	plainKey      = regexp.MustCompile(`^[A-Za-z0-9_.$\-]{1,40}$`)
	quoted        = regexp.MustCompile(`"([^"\n]*)"|“([^”\n]*)”|` + "`([^`\n]*)`")
	wordPattern   = regexp.MustCompile(`[\p{L}\p{N}]+`)
	genericNames  = fieldSet(`user admin administrator assistant system root default model api local home owner guest test`)
	publicLabels  = fieldSet(`openrouter nanogpt openai chatgpt anthropic claude deepseek xai grok gemini google groq
		mistral cohere novita together chutes deepinfra featherless fireworks minimax moonshot kimi zai glm opencode
		comfyui swarmui koboldcpp kobold automatic1111 a1111 forge sdnext ollama lmstudio llamacpp tabbyapi oobabooga`)
	usersDirectory = fieldSet(`users home`)
)

// redactor removes what identifies the user from everything, and chat text and
// story names too unless texts is set.
type redactor struct {
	texts    bool
	secrets  []string
	hosts    []string // addresses of the user's own APIs
	names    *regexp.Regexp
	story    *regexp.Regexp
	echoes   map[string]bool // runs of words the request said
	saidOnce []string        // whole texts too short for a run
}

func newRedactor(in Input) *redactor {
	r := &redactor{texts: in.Texts, echoes: map[string]bool{}}
	names := slices.Clone(in.Names)
	for _, secret := range in.Secrets {
		if secret = strings.TrimSpace(secret); len(secret) >= 4 {
			r.secrets = append(r.secrets, secret, url.QueryEscape(secret))
			// A login is kept as "name:password".
			if login, password, ok := strings.Cut(secret, ":"); ok {
				names = append(names, login)
				if len(password) >= 4 {
					r.secrets = append(r.secrets, password)
				}
			}
		}
	}
	// The longest first, so that a part of one never leaves the rest behind.
	slices.SortFunc(r.secrets, func(a, b string) int { return len(b) - len(a) })
	for _, host := range in.Hosts {
		if host = strings.TrimSpace(host); host != "" && !isKnownHost(host) {
			r.hosts = append(r.hosts, host)
		}
	}
	r.names = namePattern(names, true)
	if !in.Texts {
		r.story = namePattern(in.StoryNames, false)
	}
	return r
}

// IsPublicLabel reports whether a label the user gave a connection or key only
// names a public service, a program, or the model itself. Hiding those would
// take the most useful words out of a report.
func IsPublicLabel(label, models string) bool {
	plain := strings.Join(lowerWords(label), "")
	return publicLabels[plain] || (len(plain) >= minName && strings.Contains(strings.Join(lowerWords(models), ""), plain))
}

func namePattern(names []string, anyCase bool) *regexp.Regexp {
	var parts []string
	for _, name := range names {
		name = strings.TrimSpace(name)
		if utf8.RuneCountInString(name) >= minName && !genericNames[strings.ToLower(name)] {
			parts = append(parts, regexp.QuoteMeta(name))
		}
	}
	if len(parts) == 0 {
		return nil
	}
	slices.SortFunc(parts, func(a, b string) int { return len(b) - len(a) })
	flags := ""
	if anyCase {
		flags = "(?i)"
	}
	// Go's \b knows ASCII only, so the edges are looked at by hand.
	return regexp.MustCompile(flags + `(?:` + strings.Join(parts, "|") + `)`)
}

func replaceNames(pattern *regexp.Regexp, text string) string {
	if pattern == nil {
		return text
	}
	var out strings.Builder
	last := 0
	for _, at := range pattern.FindAllStringIndex(text, -1) {
		before, _ := utf8.DecodeLastRuneInString(text[:at[0]])
		after, _ := utf8.DecodeRuneInString(text[at[1]:])
		if isWordRune(before) || isWordRune(after) {
			continue
		}
		out.WriteString(text[last:at[0]])
		out.WriteString(hiddenName)
		last = at[1]
	}
	out.WriteString(text[last:])
	return out.String()
}

func isWordRune(r rune) bool { return unicode.IsLetter(r) || unicode.IsDigit(r) }

func isKnownHost(host string) bool {
	host = strings.ToLower(strings.TrimSuffix(host, "."))
	return slices.ContainsFunc(knownHosts, func(known string) bool {
		return host == known || strings.HasSuffix(host, "."+known)
	})
}

func hideHost(host string) string {
	switch {
	case isKnownHost(host):
		return strings.ToLower(host)
	case api.LocalEndpoint("http://" + host):
		return localAddress
	}
	return ownAddress
}

// address is a web address without what is private in it: the host of anything
// but a known service, a login, and the values of its query. The port stays.
func (r *redactor) address(raw string) string {
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" {
		return hiddenPath
	}
	out := u.Scheme + "://"
	if host := u.Hostname(); strings.Contains(host, ":") {
		out += localAddress
	} else {
		out += hideHost(host)
	}
	if port := u.Port(); port != "" {
		out += ":" + port
	}
	for _, part := range strings.Split(u.Path, "/") {
		if part != "" {
			out += "/" + api.RedactLongTokens(part)
		}
	}
	if len(u.Query()) > 0 {
		out += "?" + removed
	}
	return out
}

// identity removes keys, addresses, account names and file paths. It applies to
// everything, also when the user chose to include texts.
func (r *redactor) identity(text string) string {
	for _, secret := range r.secrets {
		text = strings.ReplaceAll(text, secret, gone)
	}
	text = dataURL.ReplaceAllStringFunc(text, func(match string) string {
		parts := dataURL.FindStringSubmatch(match)
		return binarySize(parts[1], len(parts[2]))
	})
	text = base64Run.ReplaceAllStringFunc(text, func(match string) string { return binarySize("data", len(match)) })
	// Set aside, so that the later steps do not read a kept address again.
	var kept []string
	text = urlPattern.ReplaceAllStringFunc(text, func(match string) string {
		trimmed := strings.TrimRight(match, ".,;:)]}")
		kept = append(kept, r.address(trimmed))
		return fmt.Sprintf("\x00%d\x00%s", len(kept)-1, match[len(trimmed):])
	})
	text = windowsPath.ReplaceAllStringFunc(text, hideDirectory)
	text = unixPath.ReplaceAllStringFunc(text, func(match string) string {
		parts := unixPath.FindStringSubmatch(match)
		return parts[1] + hideDirectory(parts[2])
	})
	text = emailPattern.ReplaceAllString(text, "[email]")
	for _, host := range r.hosts {
		text = replaceFold(text, host, hideHost(host))
	}
	text = hostPattern.ReplaceAllStringFunc(text, hideHost)
	text = localhostWord.ReplaceAllString(text, localAddress)
	text = ipv4Pattern.ReplaceAllString(text, "[address]")
	text = ipv6Pattern.ReplaceAllStringFunc(text, func(match string) string {
		bare, _, _ := strings.Cut(strings.Trim(match, "[]"), "%")
		if _, err := netip.ParseAddr(bare); err != nil || len(bare) < 3 {
			return match // a time such as 12:30:45
		}
		return "[address]"
	})
	text = replaceNames(r.names, text)
	text = api.RedactCredentials(text)
	for i, address := range kept {
		text = strings.ReplaceAll(text, fmt.Sprintf("\x00%d\x00", i), replaceNames(r.names, address))
	}
	return strings.ReplaceAll(text, gone, removed)
}

func replaceFold(text, old, with string) string {
	return regexp.MustCompile(`(?i)`+regexp.QuoteMeta(old)).ReplaceAllLiteralString(text, with)
}

// hideDirectory keeps the file name of a path and what follows it. Without a
// file name everything goes, because a folder can hold spaces and a name.
func hideDirectory(path string) string {
	parts := pathSplit.Split(path, -1)
	last := parts[len(parts)-1]
	parent := ""
	if len(parts) > 1 {
		parent = strings.ToLower(parts[len(parts)-2])
	}
	if m := fileName.FindStringSubmatch(last); m != nil && !usersDirectory[parent] {
		return hiddenPath + "/" + m[1] + m[2]
	}
	return hiddenPath
}

func binarySize(kind string, encoded int) string {
	what := "data"
	if strings.HasPrefix(kind, "image/") {
		what = "picture, " + kind
	} else if kind != "data" {
		what = "file, " + kind
	}
	if encoded < 200 { // the app keeps no picture data of its own
		return "[" + what + "]"
	}
	return fmt.Sprintf("[%s, %d KB]", what, max(1, encoded*3/4/1024))
}

// message is a text a program wrote: an error or a warning. It stays readable,
// without the chat text and names it repeats.
func (r *redactor) message(text string) string {
	text = r.identity(strings.TrimSpace(text))
	text = api.RedactLongTokens(text)
	if r.texts {
		return text
	}
	text = r.withoutEchoes(text)
	text = quoted.ReplaceAllStringFunc(text, func(match string) string {
		if len(strings.Fields(match)) > 5 {
			return "[quoted text]"
		}
		return match
	})
	return replaceNames(r.story, text)
}

// remember notes a text of the request, so that an error repeating it does not
// give it away.
func (r *redactor) remember(text string) {
	if r.texts {
		return
	}
	words := lowerWords(text)
	for length := 1; length <= echoWords; length++ {
		for i := 0; i+length <= len(words); i++ {
			r.echoes[strings.Join(words[i:i+length], " ")] = true
		}
	}
	if trimmed := strings.TrimSpace(text); len(words) < echoWords && utf8.RuneCountInString(trimmed) >= 4 {
		r.saidOnce = append(r.saidOnce, trimmed)
	}
}

func lowerWords(text string) []string {
	return wordPattern.FindAllString(strings.ToLower(text), -1)
}

func inQuotes(text string, at []int) bool {
	return at[0] > 0 && at[1] < len(text) &&
		strings.ContainsRune("\"'`", rune(text[at[0]-1])) && strings.ContainsRune("\"'`", rune(text[at[1]]))
}

func (r *redactor) withoutEchoes(text string) string {
	at := wordPattern.FindAllStringIndex(text, -1)
	said := make([]bool, len(at))
	for length := 1; length <= echoWords; length++ {
		for i := 0; i+length <= len(at); i++ {
			run := make([]string, length)
			name := false
			for j := range run {
				word := text[at[i+j][0]:at[i+j][1]]
				run[j] = strings.ToLower(word)
				name = name || run[j] != word
			}
			// Short runs are often plain words of an error: they count with a
			// capital letter, as names have, and one word only in quotes.
			if length < echoWords && !name || length == 1 && !inQuotes(text, at[i]) {
				continue
			}
			if r.echoes[strings.Join(run, " ")] {
				for j := range run {
					said[i+j] = true
				}
			}
		}
	}
	var out strings.Builder
	last := 0
	for i := 0; i < len(at); i++ {
		if !said[i] {
			continue
		}
		out.WriteString(text[last:at[i][0]])
		out.WriteString(hiddenText)
		for i+1 < len(at) && said[i+1] {
			i++
		}
		last = at[i][1]
	}
	out.WriteString(text[last:])
	text = out.String()
	for _, short := range r.saidOnce {
		text = strings.ReplaceAll(text, short, hiddenText)
	}
	return text
}

// value redacts one JSON value under its field name.
func (r *redactor) value(field string, v any) any {
	name := strings.ToLower(field)
	if field != "" && api.LooksSecret(field, "") {
		return removed
	}
	switch v := v.(type) {
	case map[string]any:
		out := make(map[string]any, len(v))
		keys := make([]string, 0, len(v))
		for key := range v {
			keys = append(keys, key)
		}
		slices.Sort(keys)
		for i, key := range keys {
			shown := r.key(name, key, i)
			if headerFields[name] {
				out[shown] = removed
				continue
			}
			if userNamed[name] {
				// The name is hidden, so it says nothing about the value either.
				out[shown] = r.value("", v[key])
				continue
			}
			out[shown] = r.value(key, v[key])
		}
		return out
	case []any:
		if len(v) > 8 && !slices.ContainsFunc(v, isContainer) {
			for _, item := range v {
				r.value(field, item) // still remembered as said
			}
			return fmt.Sprintf("[list of %d]", len(v))
		}
		out := make([]any, len(v))
		for i, item := range v {
			out[i] = r.value(field, item)
		}
		return out
	case string:
		return r.text(name, v)
	}
	return v
}

func isContainer(v any) bool {
	switch v.(type) {
	case map[string]any, []any:
		return true
	}
	return false
}

// key is the name of a field as it may be shown.
func (r *redactor) key(parent, key string, index int) string {
	safe := r.identity(key)
	if r.texts {
		return safe
	}
	if userNamed[parent] || !plainKey.MatchString(key) || safe != key || replaceNames(r.story, key) != key {
		return fmt.Sprintf("[field %d]", index+1)
	}
	return key
}

func (r *redactor) text(field, text string) string {
	if text == "" {
		return ""
	}
	safe := r.identity(text)
	if r.texts {
		return api.RedactLongTokens(safe)
	}
	if technicalFields[field] && utf8.RuneCountInString(text) <= technicalRunes && !strings.ContainsAny(text, "\r\n") {
		return safe
	}
	if pictures := dataURL.FindString(text); pictures == text || base64Run.FindString(text) == text {
		return safe
	}
	r.remember(text)
	return "[text, " + strconv.Itoa(utf8.RuneCountInString(text)) + " characters]"
}

// document redacts one JSON document and lays it out. Data that is not JSON is
// replaced by its size.
func (r *redactor) document(data []byte) string {
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.UseNumber()
	var v any
	if err := decoder.Decode(&v); err != nil {
		return fmt.Sprintf("[not readable, %d bytes]", len(data))
	}
	var out strings.Builder
	layOut(&out, r.value("", v), "")
	return out.String()
}

// layOut writes JSON with small objects on one line, so that a chat of many
// messages stays readable.
func layOut(out *strings.Builder, v any, indent string) {
	line := compact(v)
	if len(line) <= 120 || !isContainer(v) {
		out.WriteString(line)
		return
	}
	deeper := indent + "  "
	switch v := v.(type) {
	case map[string]any:
		keys := make([]string, 0, len(v))
		for key := range v {
			keys = append(keys, key)
		}
		slices.Sort(keys)
		out.WriteString("{\n")
		for i, key := range keys {
			out.WriteString(deeper + compact(key) + ": ")
			layOut(out, v[key], deeper)
			endItem(out, i, len(keys))
		}
		out.WriteString(indent + "}")
	case []any:
		out.WriteString("[\n")
		for i, item := range v {
			out.WriteString(deeper)
			layOut(out, item, deeper)
			endItem(out, i, len(v))
		}
		out.WriteString(indent + "]")
	}
}

func endItem(out *strings.Builder, i, n int) {
	if i < n-1 {
		out.WriteString(",")
	}
	out.WriteString("\n")
}

func compact(v any) string {
	var out bytes.Buffer
	encoder := json.NewEncoder(&out)
	encoder.SetEscapeHTML(false)
	if err := encoder.Encode(v); err != nil {
		return `"[not readable]"`
	}
	return strings.TrimSpace(out.String())
}
