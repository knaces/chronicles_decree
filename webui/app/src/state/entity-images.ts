// Shared entity-gallery helpers (characters and universes).
import type { ImageAsset } from "../api/types";

/** The default avatar/cover is the first gallery asset. */
export function defaultImage(images?: ImageAsset[]): ImageAsset | undefined {
  return images?.find((asset) => asset.file) ?? undefined;
}

/** URL for one character gallery asset. */
export function characterImageURL(id: number, file: string): string {
  return `/characters/${id}/images/${encodeURIComponent(file)}`;
}

/** URL for one universe gallery asset. */
export function universeImageURL(name: string, file: string): string {
  return `/universes/${encodeURIComponent(name)}/images/${encodeURIComponent(file)}`;
}

/** Default character avatar URL, or "" when the sheet has no images. */
export function characterAvatarURL(id: number, images?: ImageAsset[]): string {
  const asset = defaultImage(images);
  return asset ? characterImageURL(id, asset.file) : "";
}

/** Default universe cover URL, or "" when the card has no images. */
export function universeCoverURL(name: string, images?: ImageAsset[]): string {
  const asset = defaultImage(images);
  return asset ? universeImageURL(name, asset.file) : "";
}

/** Fallback initials for an entity without an image. */
export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "?";
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[1][0]).toUpperCase();
}
