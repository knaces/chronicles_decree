// Tags connect the two halves of the system: an instruction or lore entry shows
// the AI a block like <image>...</image> to write, and a response rule, or the
// app itself, reads that block out of the reply. The tag is all that links them,
// so partners are found by comparing it. Marks without a tag are not recognized.

/** Read by the app without any rule. */
export const APP_TAGS: Readonly<Record<string, string>> = {
  choices: 'shows the lines as buttons under the reply',
  db: 'stores the values it names',
  expression: 'changes the portrait',
  turn: 'splits the reply between the characters',
};

/** The blocks a text shows the AI, opening and closing tag both; one only mentioned is not asked for. */
export function askedTags(text: string): string[] {
  const tags = [...text.matchAll(/<([a-z][\w-]*)(?:\s[^<>\n]*)?>/gi)].map((match) => match[1]!.toLowerCase());
  const lower = text.toLowerCase();
  return [...new Set(tags)].filter((tag) => lower.includes(`</${tag}>`));
}

/** The tags a response rule looks for. */
export function readTags(rule: { find?: string; boundary_begin?: string | undefined }): string[] {
  const patterns = [rule.boundary_begin ?? '', rule.find ?? ''].join('\n');
  return [...new Set([...patterns.matchAll(/<([a-z][\w-]*)/gi)].map((match) => match[1]!.toLowerCase()))];
}
