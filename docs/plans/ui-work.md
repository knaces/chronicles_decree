# UI structural leads

Deferred lead R-216. Owners: `webui/app/src/state/` and `webui/app/src/components/`.

- R-216 store-backed panels: verify whether panel state should live in the store instead of component-local state.
- Inspect `store.ts` and the panel components before authorizing; keep one state authority.
