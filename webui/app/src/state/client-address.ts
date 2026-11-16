// Browser-side client address hint for local model connections.
// WebRTC detection is best-effort; manual entry is the reliable fallback.

const LS_KEY = "chronicles.clientIP";

export function getClientIPHint(): string {
  try {
    return localStorage.getItem(LS_KEY)?.trim() ?? "";
  } catch {
    return "";
  }
}

export function setClientIPHint(value: string): void {
  try {
    const trimmed = value.trim();
    if (trimmed) localStorage.setItem(LS_KEY, trimmed);
    else localStorage.removeItem(LS_KEY);
  } catch {
    // localStorage unavailable (private mode / tests)
  }
}

const IPV4 = /^(\d{1,3}\.){3}\d{1,3}$/;

function isLocalIPv4(value: string): boolean {
  if (!IPV4.test(value)) return false;
  const parts = value.split(".").map(Number);
  if (parts.some((n) => n < 0 || n > 255)) return false;
  return (
    parts[0] === 10 ||
    parts[0] === 127 ||
    (parts[0] === 169 && parts[1] === 254) ||
    (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
    (parts[0] === 192 && parts[1] === 168)
  );
}

/** Best-effort LAN address detection via WebRTC host candidates. */
export async function detectLocalAddresses(timeoutMs = 1800): Promise<string[]> {
  if (typeof RTCPeerConnection === "undefined") return [];
  const found = new Set<string>();
  let pc: RTCPeerConnection | null = null;
  try {
    pc = new RTCPeerConnection({ iceServers: [] });
    pc.createDataChannel("chronicles-address-probe");
    pc.onicecandidate = (event) => {
      const candidate = event.candidate?.candidate ?? "";
      for (const token of candidate.split(/\s+/)) {
        if (isLocalIPv4(token)) found.add(token);
      }
    };
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, timeoutMs);
      pc!.onicegatheringstatechange = () => {
        if (pc?.iceGatheringState === "complete") {
          clearTimeout(timer);
          resolve();
        }
      };
    });
  } catch {
    // Browsers may block or obfuscate host candidates.
  } finally {
    pc?.close();
  }
  return [...found];
}
