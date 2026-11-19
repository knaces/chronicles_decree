import { describe, expect, it } from "vitest";
import {
  characterAvatarURL,
  characterImageURL,
  defaultImage,
  initials,
  universeCoverURL,
  universeImageURL,
} from "./entity-images";
import type { ImageAsset } from "../api/types";

const gallery: ImageAsset[] = [
  { file: "img-1.png", tags: ["default"] },
  { file: "img 2.webp", tags: ["expression:happy"] },
];

describe("entity images", () => {
  it("selects the first asset as default", () => {
    expect(defaultImage(gallery)?.file).toBe("img-1.png");
    expect(defaultImage([])).toBeUndefined();
    expect(defaultImage(undefined)).toBeUndefined();
  });

  it("builds encoded character and universe URLs", () => {
    expect(characterImageURL(7, "img-1.png")).toBe("/characters/7/images/img-1.png");
    expect(characterAvatarURL(7, gallery)).toBe("/characters/7/images/img-1.png");
    expect(characterAvatarURL(7, [])).toBe("");
    expect(universeImageURL("7L7_Scene", "img 2.webp")).toBe(
      "/universes/7L7_Scene/images/img%202.webp",
    );
    expect(universeCoverURL("7L7_Scene", gallery)).toBe(
      "/universes/7L7_Scene/images/img-1.png",
    );
    expect(universeCoverURL("7L7_Scene", [])).toBe("");
  });

  it("derives fallback initials", () => {
    expect(initials("Mira")).toBe("MI");
    expect(initials("Mira Voss")).toBe("MV");
    expect(initials("  ")).toBe("?");
  });
});
