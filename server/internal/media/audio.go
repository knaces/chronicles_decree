package media

import "bytes"

// DetectAudioMIME sniffs audio bytes a browser can play and returns their MIME
// type and file extension. Anything else reports false.
func DetectAudioMIME(data []byte) (mime, ext string, ok bool) {
	switch {
	case bytes.HasPrefix(data, []byte("ID3")):
		return "audio/mpeg", "mp3", true
	case bytes.HasPrefix(data, []byte("OggS")):
		return "audio/ogg", "ogg", true
	case bytes.HasPrefix(data, []byte("fLaC")):
		return "audio/flac", "flac", true
	case len(data) >= 12 && bytes.HasPrefix(data, []byte("RIFF")) && string(data[8:12]) == "WAVE":
		return "audio/wav", "wav", true
	case len(data) >= 2 && data[0] == 0xFF && data[1]&0xF6 == 0xF0: // ADTS: layer bits 00
		return "audio/aac", "aac", true
	case len(data) >= 2 && data[0] == 0xFF && data[1]&0xE0 == 0xE0 && data[1]&0x06 != 0:
		return "audio/mpeg", "mp3", true
	}
	return "", "", false
}

// AudioKind is the Owner.Kind of spoken audio; the ID is the chat.
const AudioKind = "audio"

// ChatAudioRelPath builds the store-relative path for one spoken part:
// audio/<chatID>/<audioID>.<ext>. ext comes from DetectAudioMIME.
func ChatAudioRelPath(chatID, audioID, ext string) (string, error) {
	for field, value := range map[string]string{"chat id": chatID, "audio id": audioID, "audio extension": ext} {
		if err := validateSegment(field, value); err != nil {
			return "", err
		}
	}
	return AudioKind + "/" + chatID + "/" + audioID + "." + ext, nil
}
