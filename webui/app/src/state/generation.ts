// Hooks for the single live generation path.
//
// The reply runtime, the regeneration path, and the compressor live in
// different modules; this keeps the "new turns are ready" poke in one place
// instead of threading a callback through every caller.
let compressorPoke: () => void = () => {};

/** Registers the compressor's poke hook (the master window wires it once). */
export function setCompressorPoke(fn: () => void): void {
  compressorPoke = fn;
}

/** Asks the compressor to scan for newly finished turns. */
export function pokeCompressor(): void {
  compressorPoke();
}
