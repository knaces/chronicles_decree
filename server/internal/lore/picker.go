package lore

// joinSlack bounds the tokens that joining an entry to its neighbours can
// save, so an entry over the limit by more than this never needs a full count.
const joinSlack = 8

// picker fills one placement in priority order. An entry that does not fit is
// skipped and the next ones are tried; checking stops when the space is used
// up. Counting the whole block for every entry is what the running total
// avoids: it is measured exactly only near the limit.
type picker struct {
	entries  []Entry
	picked   []bool
	render   func([]Entry) string
	header   string
	grouped  bool
	count    CountFunc
	costs    []int
	groups   map[string]bool
	tokens   int
	measured bool
	// ranked lets the entries found by relevance in.
	ranked bool
}

func newPicker(entries []Entry, render func([]Entry) string, header string, grouped bool, count CountFunc) *picker {
	return &picker{
		entries: entries, picked: make([]bool, len(entries)),
		render: render, header: header, grouped: grouped, count: count,
		costs: make([]int, len(entries)), groups: map[string]bool{}, measured: true,
	}
}

// selected lists the picked entries, plus the entry at extra (-1 for none).
func (p *picker) selected(extra int) []Entry {
	var list []Entry
	for i, e := range p.entries {
		if p.picked[i] || i == extra {
			list = append(list, e)
		}
	}
	return list
}

// used is the exact size of the picked entries as rendered.
func (p *picker) used() int {
	if !p.measured {
		p.tokens, p.measured = p.count(p.render(p.selected(-1))), true
	}
	return p.tokens
}

// cost is the size entry i adds, counted apart from its neighbours.
func (p *picker) cost(i int) int {
	e := p.entries[i]
	if p.costs[i] == 0 {
		p.costs[i] = p.count("\n\n" + renderAppendEntry(e, 0))
	}
	total := p.costs[i]
	if len(p.groups) == 0 {
		total += p.count(p.header)
	}
	if group := GroupID(e.Home); p.grouped && !p.groups[group] {
		total += p.count("\n\n## " + group)
	}
	return total
}

func (p *picker) pick(i, tokens int, measured bool) {
	p.picked[i] = true
	p.groups[GroupID(p.entries[i].Home)] = true
	p.tokens, p.measured = tokens, measured
}

func (p *picker) all() {
	for i := range p.entries {
		p.pick(i, 0, false)
	}
}

func (p *picker) fill(limit int) {
	for i := range p.entries {
		if p.picked[i] || p.entries[i].Rank > 0 && !p.ranked {
			continue
		}
		cost := p.cost(i)
		if p.tokens+cost > limit {
			if p.used() >= limit {
				return
			}
			if p.tokens+cost-joinSlack > limit {
				continue
			}
		}
		if p.tokens+cost <= limit {
			p.pick(i, p.tokens+cost, false)
			continue
		}
		if exact := p.count(p.render(p.selected(i))); exact <= limit {
			p.pick(i, exact, true)
		}
	}
}

// split returns the picked entries and the names of the rest.
func (p *picker) split() (picked []Entry, dropped []string) {
	for i, e := range p.entries {
		if p.picked[i] {
			picked = append(picked, e)
		} else {
			dropped = append(dropped, EntryName(e))
		}
	}
	return picked, dropped
}
