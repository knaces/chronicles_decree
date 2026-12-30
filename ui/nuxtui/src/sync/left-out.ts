import { z } from 'zod';

/** The chats a profile file is without, because the server could not read them. */
const LeftOutSchema = z.object({
  count: z.number().int().positive(),
  chats: z.array(z.object({ name: z.string(), reason: z.string() })),
});
export type ProfileLeftOut = z.infer<typeof LeftOutSchema>;

/** Read the X-Left-Out header: percent-encoded JSON. The file is good without it, so nothing here throws. */
export function readLeftOut(header: string | null): ProfileLeftOut | null {
  if (!header) return null;
  try {
    return LeftOutSchema.parse(JSON.parse(decodeURIComponent(header)));
  } catch {
    return { count: 1, chats: [] };
  }
}
