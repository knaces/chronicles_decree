// For a menu item that puts the cursor somewhere. A closing menu gives the focus
// back to its button, so such an item runs once the menu is gone.

export function useAfterMenu() {
  let next: (() => void) | undefined;
  return {
    /** The item runs this when the menu has closed. */
    afterMenu: (run: () => void) => (): void => {
      next = run;
    },
    /** For the `content` of the menu. */
    onCloseAutoFocus: (event: Event): void => {
      if (!next) return;
      event.preventDefault();
      const run = next;
      next = undefined;
      run();
    },
  };
}
