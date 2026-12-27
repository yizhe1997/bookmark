# Bookmark Manager

A Chrome extension that files new bookmarks for you and helps you find the ones you forgot you had. Powered by Claude.

<img src="docs/images/popup.png" width="380" alt="The popup, with search results for what to cook for dinner and suggestions from a tidy waiting to be accepted">

## Features

- **Files as you save.** Bookmark a page and Claude suggests the right folder, or a new one if nothing fits.
- **Search by need.** Describe what you want, such as "make my screenshot look fancy", and press Enter or Ask. Claude picks from your own bookmarks and says why each one fits.
- **Tidy.** Claude checks the whole collection for loose and misplaced links, duplicates, dead pages and empty folders. Take suggestions one by one or all at once, and undo them if you change your mind.
- **Correct it.** If Claude gets a link wrong, click **Not right?** and say what it is. It suggests again and remembers.
- **Ask Claude.** In Claude Code, ask "do I have something for X?" or "tidy my bookmarks". Tidy-ups agreed in chat appear in the popup for you to apply.
- **You decide.** Nothing moves until you click.

## Install

You need Windows or a Mac, and Chrome, Git, [Node.js](https://nodejs.org) and [Claude Code](https://claude.com/claude-code), signed in with `claude auth login`.

1. Download this repository and open a terminal in its folder:
   ```sh
   git clone https://github.com/yizhe1997/bookmark.git; cd bookmark
   ```
2. Connect Chrome to Claude and add the `bookmarks` skill to Claude Code.

   Windows:
   ```powershell
   powershell -ExecutionPolicy Bypass -File scripts\install.ps1
   ```
   Mac:
   ```sh
   sh scripts/install.sh
   ```
3. Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and choose the `extension` folder.
4. Open Claude Code and say **"set up my bookmarks"**. Claude describes the bookmarks you already have and asks you about any it can't work out.

Click the extension's icon. A green dot means Claude is ready.

## Privacy

- To describe a page, its name, address and some of its text are sent to Claude.
- When you tidy, the names, descriptions and folders of your bookmarks are sent to Claude.
- When you search, that list and your question are sent to Claude.
- Home network, login and dashboard pages are never opened. Claude only sees their name and site address.
- Add sites that should never be opened, such as your bank, to `data/private-hosts.txt`, one per line.
- Descriptions are saved on your computer in `data/`, which git ignores. A copy goes into Chrome's sync storage, so if Chrome sync is on for extensions it is stored in your Google account and reaches your other computers. Removing the extension deletes that copy.

## Troubleshooting

| Problem | Fix |
|---|---|
| Helper not connected | Run step 2 again, then restart Chrome. Also needed if you move the folder or, on a Mac, reinstall Node.js or Claude Code. |
| Claude is signed out | Run `claude auth login`. |
| No popup after bookmarking | Turn on notifications for Chrome in your system settings. There is also no popup if the link is already in the right folder. |
| Something else | Look in `data/helper.log`. |

To uninstall, remove the extension from Chrome and run the step 2 command again with `-Uninstall` (Windows) or `--uninstall` (Mac) at the end.

## Development

After changing the extension, click its reload arrow in `chrome://extensions`. Run the checks with `node helper/test.js`; add `--live` to include real Claude requests. [docs/design.md](docs/design.md) covers how it works, the decisions behind it and the roadmap.

## License

[MIT](LICENSE)
