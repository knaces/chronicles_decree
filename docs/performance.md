# Performance

Long chats use bounded **pull windows** instead of loading the chatlog or image
table wholesale. The main chat pulls one fixed newest window; older/filtered
history is a separate browser.

## Pull defaults

| Setting | Default | Range | Used by |
|---|---:|---:|---|
| `main_turns` | 200 | 50–500 | Main chat newest unfiltered turns |
| `older_turns` | 100 | 25–500 | History browser per pull |
| `main_images` | 50 | 10–200 | Main chat newest images |
| `older_images` | 50 | 10–200 | Older image pulls |

API caps are 500 turns and 200 images per request. Settings live in
`user.config.history` and are edited on Settings → History. Filters apply only to
the history browser; the live conversation is never filtered or auto-expanded.

## Window shape

```json
{ "turns": [], "has_more": true, "next_before": 123000 }
```

`next_before` is the oldest position in the returned window. Pass it back as
`before` to pull the next older window. Positions are indexed; each query is
`ORDER BY position DESC, id DESC LIMIT n+1`, then reversed for display.

## Rendering

The `virtual-scroller` component renders visible rows plus
`numToleratedItems` overscan. `itemSize` is the fallback estimate; rendered row
heights are measured with `ResizeObserver`, and the measured height map drives
prefix offsets. Prepending a window keeps the first visible row anchored.

- Main chat: fixed pull, no infinite auto-load. A new reply refreshes only the
  newest tail window.
- History browser: lazy pull on scroll-to-top; uses the same scroller with a
  loader row.
- Images are interleaved by position with turns in the main tail.

## Verification

```bash
cd server
go test ./src/storage/ -run 'TestTurnWindow|TestImageWindow'
go test ./src/httpapi/ -run TestTurnPullWindows
go test ./src/storage/ -bench BenchmarkTurnWindow10k -benchtime 5x

cd ../webui
npm test -- virtual.test.ts
```

`BenchmarkTurnWindow10k` seeds a 10k-turn chat and times repeated newest-window
queries. On the development machine it runs around 1.6 ms per 200-turn window;
CI does not run benchmarks. Use it when changing the SQL or indexes.
