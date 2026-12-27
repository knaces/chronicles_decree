package provider

import (
	"cmp"
	"context"
	"math"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"chronicles-decree/server/internal/api"
	"chronicles-decree/server/internal/modelinfo"
)

// image_size.go turns a width and height into what the model's provider takes:
// some models take only certain sizes, or a name like 1k beside a shape.

var (
	pixelSize = regexp.MustCompile(`^([1-9]\d*)[x*]([1-9]\d*)$`)
	tierSize  = regexp.MustCompile(`^([1-9]\d*(?:\.\d+)?)([kKpP]?)$`)
	ratioSize = regexp.MustCompile(`^([1-9]\d*(?:\.\d+)?):([1-9]\d*(?:\.\d+)?)$`)
)

// fitImageSize puts the nearest size the provider lists for the model in place
// of one in pixels. A model whose sizes are not listed keeps the pixels.
func (m *Manager) fitImageSize(ctx context.Context, conn Connection, protocol string, req *api.Request) {
	size, _ := req.Typed["size"].(string)
	want := pixelSize.FindStringSubmatch(size)
	if want == nil {
		return
	}
	listed := m.listedImage(ctx, conn, protocol, func(l modelinfo.Listed) bool { return l.Sizes != nil })
	if len(listed.Sizes) == 0 {
		return
	}
	width, height := number(want[1]), number(want[2])
	fitted, aspect := nearestSize(listed.Sizes, listed.Aspects, width, height)
	delete(req.Typed, "size")
	if fitted != "" {
		req.Typed["size"] = fitted
	}
	if aspect != "" {
		req.Typed["aspect_ratio"] = aspect
	}
}

// nearestSize picks the listed size nearest to width by height, by shape first
// and then by how many pixels it has, and the nearest shape when the size does
// not say one. Empty is nothing to send: the model's own default.
func nearestSize(sizes, aspects []string, width, height float64) (size, aspect string) {
	shape, edge := width/height, math.Sqrt(width*height)
	pixels := func(listed string) (offShape, offSize float64, ok bool) {
		at := pixelSize.FindStringSubmatch(listed)
		if at == nil {
			return 0, 0, false
		}
		w, h := number(at[1]), number(at[2])
		return apart(w/h, shape), apart(math.Sqrt(w*h), edge), true
	}
	ratio := func(listed string) (float64, float64, bool) {
		at := ratioSize.FindStringSubmatch(listed)
		if at == nil {
			return 0, 0, false
		}
		return apart(number(at[1])/number(at[2]), shape), 0, true
	}
	tier := func(listed string) (float64, float64, bool) {
		at := tierSize.FindStringSubmatch(listed)
		if at == nil {
			return 0, 0, false
		}
		side := number(at[1])
		switch strings.ToLower(at[2]) {
		case "k":
			side *= 1024
		case "p": // the short side of a 16:9 picture
			side *= 4.0 / 3
		}
		return apart(side, edge), 0, true
	}
	if size = nearest(sizes, pixels); size != "" {
		return size, ""
	}
	aspect = nearest(aspects, ratio)
	if aspect == "" {
		// Without a setting for the shape, a size that says one goes first.
		size = nearest(sizes, ratio)
	}
	if size == "" {
		size = nearest(sizes, tier)
	}
	if size == "" && slices.Contains(sizes, "auto") {
		size = "auto"
	}
	return size, aspect
}

// nearest is the value with the smallest distances, "" when none has any.
func nearest(values []string, distance func(string) (float64, float64, bool)) string {
	best, bestFirst, bestSecond := "", 0.0, 0.0
	for _, value := range values {
		first, second, ok := distance(value)
		if ok && (best == "" || cmp.Or(cmp.Compare(first, bestFirst), cmp.Compare(second, bestSecond)) < 0) {
			best, bestFirst, bestSecond = value, first, second
		}
	}
	return best
}

// apart is how far two proportions are from each other, the same both ways.
func apart(a, b float64) float64 { return math.Abs(math.Log(a / b)) }

func number(text string) float64 {
	value, _ := strconv.ParseFloat(text, 64)
	return value
}
