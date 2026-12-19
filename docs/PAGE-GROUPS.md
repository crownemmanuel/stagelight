# Page groups — 2026-12-19

Operator request: scene groups "just like LiveStage". A LiveStage scene is a StageLight **page** (a cue list), so these are
**page groups**. "Scene" already means a base look in StageLight (the Scenes tab, `scene.*`), so the name is different.

## What a group is

A coloured, foldable run of pages in the page list, for example "Scene 10 · The Law Stands" holding the scene's pages and
its older versions. Saved in the show:

- `show.pageGroups: [{id, name, color, collapsed?, flow?}]` (absent when the show has none)
- `page.group: <group id>` on each page in a group

A group's pages always sit together in `show.pages`, at the place of its first page. `normalizePageGroups`
(`engine/model.mjs`) runs after every show edit and on load: it gathers each group's pages, drops links to missing groups
and removes groups left with no pages. `validateShow` refuses a show whose group pages are split up.

## Commands (MCP `lights_page_group`, `lights_page_group_edit`)

- `page.group {pages, group, name?, color?}`: `group` is a group ID (the pages go to the end of it), `"new"` (a new group
  starting where the first page is; name and colour default to that page's) or `null` (take them out; they sit just
  after the group). Returns `created.group` and `created.order`.
- `page.group.edit {id, name?, color?, collapsed?, flow?, by?, ungroup?}`: `by` moves the whole group that many rows (a row
  is a loose page or a whole group); `ungroup:true` removes the group and leaves its pages where they are.
- `page.save` without `group` keeps a page in the group it is in, so an edit never drops it out.
- `page.move` dropped between two pages of one group joins that group; moved away from every page of its own group it
  leaves it.
- Read back: `show.pageGroups`, `status {only:["pageGroups"]}`, `overview` / `show.summary` (`pageGroups` with page IDs,
  and `group` on each page).
- Both are in `SHOW_EDITS` (refused under the performance lock) and left out of the built-in assistant (128-tool limit).

## Flow

`flow:true` makes the group play as one cue list: a `page.go` past the last cue of one of its pages (no `entry` given)
plays the first cue of the next page of the group that has cues, and returns `created.flowed` with that page's ID.
`runtime.stack.next` then carries `page` and `pageName`. It never flows out of the group. Off by default, unlike
LiveStage: StageLight groups often hold old versions and drafts of a scene that must not run by accident. Auto-follow
cues do not flow on to the next page; only GO does.

## Desk

- The page rail shows each group as a tinted header (name, page count, "GO flows on") over its pages on a line of the
  group's colour. Click the header to fold or unfold it. Folding is per viewer (browser storage `pageGroupsFolded`),
  starting from the group's saved `collapsed`, so it works under the performance lock and never edits the show. A folded
  group shows the running dot when one of its pages runs.
- Right-click a group: fold, rename, colour, GO flows through the group, move group up / down, ungroup.
- Right-click a page: Take out of the group, Move to "…" (each other group), New group with this page.
- In Build, drag a page onto a group header to put it in that group; dropping between pages joins or leaves groups as
  `page.move` does.
- When a flowing GO moves on to the next page, the desk opens that page, and NEXT reads "Next page · <name>" beforehand.

## Tests

`tests/page-groups.test.mjs`: grouping, page.save and page.move membership, edit/move/ungroup, flow and its readback,
validation and migration, the lock, summaries, and MCP exposure.
