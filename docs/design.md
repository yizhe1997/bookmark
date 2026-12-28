# Design

## Problem

Bookmark names rarely say what a site does, so it is hard to know whether a suitable one is already saved. New links also pile up outside folders.

## How it works

```
Chrome bookmark event -> extension -> helper (Node) -> page fetch + Claude CLI -> popup -> move on click
```

- **Chrome** is the source of truth for which links exist and where they live.
- **The index** (`data/index.jsonl`, one link per line) holds what each link is for, keyed by Chrome's bookmark ID: `purpose`, `useWhen`, `type`, `cost`, `clear`, `page` (what happened when it was fetched), `basis` (what the description rests on: page, browser, search or name) and `checked`.
- **The extension** is the only thing that changes bookmarks, and only after a click. Editing Chrome's bookmarks file directly is unsafe because Chrome can overwrite it.
- **The helper** starts for one request and exits, so nothing runs in the background.

## Popup

- **Status:** starts the helper and runs `claude auth status`. There is no agent running between requests, so "ready" means the next request should work.
- **Search:** Enter or Ask sends the list and the question to Claude (Haiku), which can only answer with numbers from that list and a short reason for each. Anything that is not a search is treated as a topic, so the box cannot be used as an open prompt. Chrome closes the popup when a link is opened, so the last question and its results are kept until you change the question or quit Chrome.
- **Tidy:** checks two things at once. Each loose link (on the bookmarks bar, in Other bookmarks or in `Not sure`) gets a folder suggestion. `helper/review.js` looks over everything else: code finds exact duplicates, dead pages and empty folders, and one Claude request (Sonnet) finds misplaced links and sets that deserve a subfolder. Every suggestion is checked against Chrome before it is shown. Suggestions stay available if the popup closes, and anything you keep is not asked again.
- **Accept all:** takes the main choice on every card, except where Claude was only guessing. One Undo covers everything accepted in the same tidy.
- **Not right?:** saves what you say as a note in the index, then suggests again and rewrites the description. Notes go into every later request about that link and outrank the page itself.
- **Describe new:** runs onboarding for links that are not in the index yet.

## Skill

`skills/bookmarks` is for work that needs a conversation: setup, first descriptions, vague searches and bulk tidy-ups. The installer links it into `~/.claude/skills`, so it works from any project and follows changes in this repo.

- **Vague searches:** `find` only matches words. Claude turns the need into synonyms first, and reads the full list before saying there is nothing.
- **Bulk tidy:** the skill cannot change bookmarks. It checks an agreed plan against Chrome and saves it as `data/plan.json`. The popup shows it, and the extension applies it on a click. Links that changed since the plan was made are left alone.
- **Undo:** each step is recorded before it happens, so the last tidy can be reversed, positions included.

## Sync

`helper/share.js` packs the descriptions and the owner's notes, and the extension keeps them in `chrome.storage.sync`. This happens when Chrome starts, when the popup opens, and after a correction or new descriptions. The copy is both a backup and the way to other computers, which each still need the helper installed.

- The newer version of an entry wins. Links are matched by Chrome's bookmark ID, then by name and address.
- A copy that cannot be read is left alone while this computer has undescribed links, because it may still be arriving.
- Chrome allows 100 KB. 221 links take 47 KB, so there is room for roughly 420. The popup shows how full it is. Past that, entries for bookmarks this computer does not have are dropped first, and in the end only the owner's corrections are synced.

## Windows and Mac

Only the installers, the way Chrome starts the helper and the path to Chrome's bookmarks differ. On Windows the helper is registered in the registry and started by `host.bat`. On a Mac it is registered by a file in Chrome's folder and started by `host.sh`, which the installer writes with the locations of Node and Claude, because apps opened from the Dock do not get the terminal's `PATH`.

The Mac installer, helper and skill were tested in a simulated Mac; not yet tried with Chrome on a real one.

## Uncertain links

Claude always gives a best guess and says whether it is sure. If not, the popup offers the guess or the `Not sure` folder (when a new folder and an existing one are both on offer, those two take the buttons). Triage goes through that folder and any loose links together, and the answers become notes in the index.

## New folders

Links go in ordinary folders, not in ones that only hold other folders. If the best match is only a container, or an ordinary folder is a stretch, Claude names a new folder and the popup offers to create it. A folder with the same name is reused. Nothing is created without a click.

## Privacy and safety

- Local addresses, tailnet hosts, login and dashboard pages, and hosts in `data/private-hosts.txt` are never fetched. Claude infers their purpose from the bookmark name and site address only.
- For other pages, the name, address and some page text go to Claude. Query strings and fragments are removed, except YouTube video IDs.
- Website text is untrusted. Claude runs with no tools, and its answer must be an existing folder, plus an optional short name for a new one inside or beside it.
- Websites and other extensions cannot reach the helper: it opens no network port, and Chrome only lets this extension start it.
- Text learned from pages is cut short before it is saved, because the skill reads it later in Claude Code, where Claude does have tools.
- `data/` and bookmark exports are git-ignored.
- Known limit: private pages are recognised by address, so list any private site with an ordinary address in `data/private-hosts.txt`.

## Roadmap

1. **Extension:** detect, suggest, move, park in `Not sure`.
2. **Onboarding:** inspect all Chrome links, build the index, triage unclear ones. Done. The popup and the `bookmarks` skill handle finding.
3. **Tidy-up:** loose, misplaced, duplicate and dead links in the popup; overlapping folders and bigger reshuffles through the skill. Done. Dead means repeated failures; a blocked request does not count.
4. **Adding through chat, and refresh:** re-inspect one link, a folder, old entries or everything. Your notes are never overwritten, and a failed check keeps the old description.
5. **Similar links in the popup.**
6. **Sync** of descriptions between computers. Built; not yet tried on a second computer.
7. **Edge** bookmarks.

Links added while the helper is unavailable, or synced from a phone, are picked up by the sync in step 2.

## Publishing (decided 27 December 2026: public source, no store listing)

The code is public on GitHub, and each computer is set up with the commands in the README. Notes in case a store listing is wanted later:

- An extension cannot install the helper. Chrome needs a separate installer for it, even when the extension comes from the Chrome Web Store.
- Anthropic does not let other developers offer Claude.ai sign-in or send requests through users' Pro or Max plans. A store version should use the user's own API key. Its rules say nothing specific about running a user's own Claude Code, as the helper does.
- With an API key the extension could call Claude itself, with no helper, Node or terminal. It would need permission to read pages, and the index would move into Chrome's storage, out of the skill's reach.
- The store asks for a one-time registration fee, two-step verification, a privacy policy and a review.

## Decided against

A graph, a database, a dedicated agent, a schedule, and Hindsight as the store. The list is small enough to search directly, and it must stay exact.

## Findings, 26 December 2026

- The live Chrome file matched the export: 222 links.
- Of 164 public links fetched, 140 loaded and 131 had a usable description. 22 were blocked or rate-limited, and 2 hosts no longer resolved.
- Suggestions, tested on the real 44-folder tree: 26 of 30 filed links matched their current folder, with no unneeded new folders. Typical time was about 4 seconds. A budgeting tool got a new folder in 8 of 8 repeats, though one evaluation run chose an existing one.
- A stricter "does the folder name cover this" rule was tried and dropped: it fell to 21 of 30 and proposed folders that were not needed.
- The extension, helper and Claude were run together in real Chrome with a temporary profile: new top-level folder, new nested folder and plain move all worked.
- Onboarding inspected 223 links in under two minutes. 17 came back unclear; opening them in a browser, searching and known context settled those. A read-through also corrected two confident mistakes, so entries with `basis: name` deserve less trust.
- The skill was asked 20 questions through Claude Code (Sonnet): 18 about bookmarks and 2 that should not use it. It was used in the right 18, and all 20 answers held up, but reading them exposed one invented link and one false duplicate. `list` now prints addresses and the skill explains shortened ones.
- A plan with moves, a new nested folder, a removal and an emptied folder was applied and undone in real Chrome. Undo restored the tree exactly.
- Tidying the whole collection took about 10 seconds on 223 links. Both runs found the two dead pages. The judgement calls differ between runs (7 moves, then 4), so a second check can turn up something new.
- Search by meaning took 3 to 6 seconds on 221 links and 6 to 7 seconds on 1,989 (the real list plus eight marked copies of it), with the same top results.
