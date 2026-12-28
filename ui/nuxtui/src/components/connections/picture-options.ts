/** The stored options PictureFields has a field for; a hosted service gets none. */
export function pictureFieldKeys(program: string | null): string[] {
  if (!program) return [];
  const keys = ['width', 'height', 'steps', 'cfg', 'sampler', 'scheduler', 'seed', 'negative_prompt'];
  return program === 'comfyui' ? [...keys, 'workflow'] : keys;
}
