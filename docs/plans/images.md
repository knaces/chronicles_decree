# Entity images, image delivery, and the image stage

Open work for D-088 and D-153; deferred leads D-113 and D-134. Owners: `server/src/image/`, `server/src/imageasset/`, `server/src/entitymedia/`, `server/src/chat/image_job.go`, and `webui/app/src/components/chat/`.

## D-088 - universe Images tab UX

- Add bulk import (multi-select, folder/zip), in-place editing (crop/rotate/resize), bulk tag editing and tag presets, drag reorder, and a generated-image history with regenerate.
- The gallery API and folder storage already carry tags/notes; the remaining work is UX on top.
- Trigger: a universe needs many covers/scene/expression assets, or entity images become a real workflow.

## D-153 - R-211 image stage

- Add one `Native`/two-step image stage with explicit hooks.
- This is the remaining server seam from `server-seams.md` (archive); the last slice touches prompt/negative rendering order.
- Wait for an image behavior change before picking it up.

## D-113 - image delivery/hosting (deferred lead)

- Images are separate `image` rows interleaved by `position`, not `chatlog` rows.
- Consider acting as a static image host and exposing links instead of pushing bytes, simplifying image storage/push; the client post-processes display.
- Separate storage/delivery project; the current `image` table and `media` store work, and D-110 image placement is independent.
- Trigger: image storage/push becomes a bottleneck, or external/static image URLs are wanted.

## D-134 - image textgen piggybacking (deferred lead)

- The prompt-writing call builds a standalone short prompt (image pre/style/focus/post plus entity metadata) and calls the transport directly, so it never shares the chat's provider cache.
- Investigate deriving its prompt from the chat payload prefix (like party piggybacking) so the cache can be reused.
- It must never write a provider response id unless it truly shares that payload; today it correctly touches no ids.
- Needs a prompt-shape change and a surface decision (chat scene vs entity Imagine).
