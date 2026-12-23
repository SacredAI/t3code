# Use T3 Code as your default browser

On macOS and Windows, you can set the T3 Code desktop app as your default web browser so links from other apps and local HTML files open directly in T3 Code. You can also have it open only pull requests and pass every other link to the browser you normally use.

## Enable

- **macOS**: Choose **T3 Code** in **System Settings → Desktop & Dock → Default web browser**.
- **Windows**: Open **Settings → Apps → Default apps**, select **T3 Code**, then choose **Set default**.

Switch back in the same place anytime.

## How links open

- If the active thread has its browser panel open, the link opens as a new tab there; otherwise T3 Code opens a new no-project thread with the browser panel maximized so you can ask an agent about the page right away.
- Pull request links for connected projects open in the PR view (when **Open pull requests in T3 Code** is enabled).
- [Prompt links](./prompt-links.md) to `app.t3.codes` open as a draft.

## Keep your normal browser for other links

In **Settings → Browser**, set **Open links from other apps in** to the browser you normally use.

- Pull request links for connected projects still open in the PR view, including links that Teams or Outlook wrap in a Microsoft safety check. That skips the check for those pull requests.
- Every other web link opens in the browser you chose. Wrapped links keep their safety check.
- Links that T3 Code opens outside the app, such as sign-in pages, use that browser too.
- Prompt links and local HTML files still open in T3 Code.

If a link starts T3 Code and belongs in your other browser, T3 Code stays in the background on macOS (click its Dock icon to show the window) and closes again on Windows. Keep T3 Code open on Windows to avoid that short delay.

On Windows, the list leaves out browsers installed from the Microsoft Store.
