<script setup lang="ts">
import EmbeddedLoreList from '../EmbeddedLoreList.vue';

// Universe Lorebook section: card-owned embedded lore entries (`data.lorebook`,
// G2 home) using the real `{key, position, spec}` shape. Profile user books
// live in the Lorebook workspace; character/chat lore lives with its owner.
</script>

<template>
  <div class="u-col u-gap-3">
    <EmbeddedLoreList
      kind="universes"
      path-prefix="data.lorebook"
      legend="Embedded lorebook (G2)"
      add-label="Add lore entry"
      empty-text="No embedded lore entries yet."
      description="Card-owned lore entries travel with the universe bundle and resolve as G2 lore alongside user (G4) and character (G5) books."
    />
    <p class="u-muted" style="margin: 0; font-size: 0.82rem">
      Each entry carries a key plus a lore spec (description, triggers, surfaces, scope, budget
      flags). Edit the full entry shape in the card's JSON mode.
    </p>
  </div>
</template>
