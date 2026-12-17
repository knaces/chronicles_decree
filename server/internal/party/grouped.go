package party

import "strings"

// MapGroupSections maps nonblank parsed grouped-output sections to selected
// members by case-insensitive trimmed display name (first match wins). Blank
// sections are silence and dropped. Duplicate sections mapping to the same
// member merge into one MemberSection in original order joined with "\n\n"
// (one section per member id max). Sections with no matching member are
// returned in unmatched in their original order.
func MapGroupSections(members []Member, sections []GroupSection) (matched []MemberSection, unmatched []GroupSection) {
	return MapGroupSectionsWithNames(members, nil, sections)
}

// MapGroupSectionsWithNames is MapGroupSections with resolved display names
// (for example roster projection / character sheet names): a non-empty
// displayNames[member.ID] takes precedence over Member.Name for matching.
func MapGroupSectionsWithNames(members []Member, displayNames map[string]string, sections []GroupSection) (matched []MemberSection, unmatched []GroupSection) {
	matched = []MemberSection{}
	unmatched = []GroupSection{}
	displayName := func(m Member) string {
		if name := strings.TrimSpace(displayNames[m.ID]); name != "" {
			return name
		}
		return strings.TrimSpace(m.Name)
	}
	indexByMember := make(map[string]int, len(members))
	for _, sec := range sections {
		if strings.TrimSpace(sec.Text) == "" {
			continue
		}
		target := strings.TrimSpace(sec.Name)
		if target != "" {
			found := -1
			for i, m := range members {
				if strings.EqualFold(displayName(m), target) {
					found = i
					break
				}
			}
			if found >= 0 {
				mid := members[found].ID
				if idx, ok := indexByMember[mid]; ok {
					matched[idx].Text = matched[idx].Text + "\n\n" + sec.Text
				} else {
					indexByMember[mid] = len(matched)
					matched = append(matched, MemberSection{
						MemberID: mid,
						Name:     members[found].Name,
						Text:     sec.Text,
					})
				}
				continue
			}
		}
		unmatched = append(unmatched, sec)
	}
	return matched, unmatched
}
