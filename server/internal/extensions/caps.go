package extensions

// normalizeCaps fills zero/negative cap fields with DefaultCaps so callers may
// override only the fields they care about.
func normalizeCaps(caps Caps) Caps {
	def := DefaultCaps()
	if caps.RowBytes <= 0 {
		caps.RowBytes = def.RowBytes
	}
	if caps.ExtRows <= 0 {
		caps.ExtRows = def.ExtRows
	}
	if caps.ExtBytes <= 0 {
		caps.ExtBytes = def.ExtBytes
	}
	if caps.ChatRows <= 0 {
		caps.ChatRows = def.ChatRows
	}
	if caps.ChatBytes <= 0 {
		caps.ChatBytes = def.ChatBytes
	}
	return caps
}

// checkRowCap enforces the per-row canonical byte cap.
func checkRowCap(caps Caps, rowBytes int64) error {
	if rowBytes > int64(caps.RowBytes) {
		return tooLarge("row_bytes", caps.RowBytes)
	}
	return nil
}

// checkUsageCaps checks row/byte totals against the extension and chat caps in
// one fixed order. It is the shared cap-check arithmetic for definition
// validation, record writes, and init planning.
func checkUsageCaps(caps Caps, extRows, extBytes, chatRows, chatBytes int64) error {
	if extRows > int64(caps.ExtRows) {
		return tooLarge("ext_rows", caps.ExtRows)
	}
	if extBytes > int64(caps.ExtBytes) {
		return tooLarge("ext_bytes", caps.ExtBytes)
	}
	if chatRows > int64(caps.ChatRows) {
		return tooLarge("chat_rows", caps.ChatRows)
	}
	if chatBytes > int64(caps.ChatBytes) {
		return tooLarge("chat_bytes", caps.ChatBytes)
	}
	return nil
}

// checkStoreCaps validates one new or replacing row against the per-row,
// per-extension, and per-chat caps. currentBytes is the replaced row's stored
// byte size when replacing is true.
func checkStoreCaps(caps Caps, newRowBytes int64, replacing bool, currentBytes,
	extRows, extBytes, chatRows, chatBytes int64) error {
	if err := checkRowCap(caps, newRowBytes); err != nil {
		return err
	}
	if replacing {
		delta := newRowBytes - currentBytes
		extBytes += delta
		chatBytes += delta
	} else {
		extRows++
		extBytes += newRowBytes
		chatRows++
		chatBytes += newRowBytes
	}
	return checkUsageCaps(caps, extRows, extBytes, chatRows, chatBytes)
}
