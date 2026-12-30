# Built-in browser

Open **Browser** in the right panel or select a dev server in **Servers**. Use the toolbar to record a flow. Set viewport, recording options, default profile and link handling in **Settings → Browser**.

On web and desktop, **Annotate** starts on for pages you open, including remote pages. Click an element or mark a region to add it to your prompt. Press `Esc` or toggle **Annotate** off to interact with the page. It stays off in that tab until you turn it back on. Pop-ups and tabs opened by agents start with it off.

Web and mobile stream tabs from the [host](./remote-access.md#browser-host-setup). Streamed tabs can't use your device's passkeys. On desktop, [forward remote ports](./remote-access.md#browser-on-a-remote-environment) to use your own browser.

## Agent browser access

**Settings → Browser → Agent browser access** applies to the next agent session for the environment or project. Turning it off leaves explicit [Claude in Chrome](./providers-claude.md#claude-in-chrome) settings intact. Choose **Take control** before interacting with an agent's tab, then release it to resume.

## Import browser sessions

Close the source browser. In desktop **Settings → Browser → Browser profiles → Add profile**, choose **Import from** and approve any keyring prompt. This copies cookies once. Some sites require another sign-in. Check agent access before importing signed-in sessions.

- **macOS (Safari)**: Requires temporary **Full Disk Access** (grant in System Settings, quit/reopen T3 Code if macOS requires it, then reopen the import wizard). You can revoke Full Disk Access afterward.
- **Windows**: Supports Firefox, Zen, and Helium profiles using standard encryption. Other Chromium browsers use app-bound encryption and cannot be imported.
- Partitioned cookies are skipped on all platforms. Administrators can disable cookie import via [managed policy](./managed-policy.md#other-capabilities).

## Default browser on macOS and Windows

On macOS choose T3 Code in **System Settings → Desktop & Dock → Default web browser**. On Windows choose **Settings → Apps → Default apps → T3 Code → Set default**. Switch back in the same place. Links open in the active browser panel or a new no-project thread.

To open only pull requests in T3 Code, enable **Open pull requests in T3 Code** and choose your usual browser under **Settings → Browser → Open links from other apps in**. Windows omits browsers installed from the Microsoft Store.

- Pull requests for connected projects open in the PR view. This skips the Microsoft safety check on links wrapped by Teams or Outlook.
- [Prompt links](./prompt-links.md) open as drafts. Local HTML files also stay in T3 Code.
- Other web links, including external sign-in pages, open in your chosen browser and keep any safety check.

If a link launches T3 Code just to open your other browser, T3 Code stays in the background on macOS and closes again on Windows. Click the Dock icon to show it on macOS. Keep it open on Windows to avoid the delay.
