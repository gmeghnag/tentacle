# The Chrome extension

tentacle can work in your own Chrome: open a page, read it, click, type, take a
screenshot. It does this through a small Chrome extension (the browser plugin)
that tentacle installs for you. This guide is for tentacle 0.16.0.

## What it is

- The extension links Chrome to the tentacle running on **your computer**. Nothing
  about it runs in a pod or on a remote host.
- tentacle acts only in **its own tabs**: the tabs the agent opens (they sit in a
  tab group of their own) and tabs you hand over yourself. It does not see or touch
  your other tabs.
- A tab you hand over: click the extension's icon, pick the session, press
  «Give this tab to tentacle».
- Pages of password managers (Bitwarden, 1Password, Proton Pass, LastPass,
  Dashlane, Keeper, Google Password Manager) are never read or captured. You can
  add your own sites with the config key `browser.neverCaptureOrigins`.

## Requirements

| System | Browsers `tentacle browser setup` supports |
| --- | --- |
| macOS | Google Chrome |
| Windows | Google Chrome, Chromium |
| Linux | Google Chrome (stable, Beta, Dev), Chromium, Brave, Microsoft Edge (stable, Beta, Dev) |

- Start the browser **at least once** before setup: setup only registers with a
  browser whose profile folder already exists. On Linux, Snap and Flatpak
  browsers are not supported.
- On macOS tentacle can start Chrome in the background when a session needs it.
  On Windows and Linux it does not: start the browser yourself.
- The browser tools exist only on a host you run yourself (your computer, or
  `tentacle daemon`), never in a pod.

## Install

1. Register the extension with Chrome:

   ```sh
   tentacle browser setup
   ```

   It asks nothing (`--yes` is accepted, but only `remove` uses it). It writes the
   files and prints what it did, ending with the folder of the extension.

2. In Chrome open `chrome://extensions`, switch **Developer mode** on, press
   **Load unpacked** and choose the folder setup printed:

   | System | Folder |
   | --- | --- |
   | macOS, Linux | `~/.config/tentacle/browser/extension` |
   | Windows | `%USERPROFILE%\.config\tentacle\browser\extension` |

   If you set `TENTACLE_CONFIG_DIR`, it is `browser/extension` under that folder.
   Use the path setup prints; it is the one that is right for you.

3. Check it (below).

Setup also prints a Chrome Web Store link for the same extension. Use **one**
copy only: if both the unpacked one and the store one are enabled, only one is
linked and the other's popup says «Not linked». I could not check from the code
that the store page is live today; the unpacked route above always works.

Running `setup` again is safe: if everything is current it says
`browser: already set up`.

## Check it

```sh
tentacle browser status
```

It prints two lines:

- `native host: installed` — what setup writes is in place.
- `chrome link: connected (extension running)` — Chrome is open and the extension
  is on.

`tentacle status` shows the same as one `browser` row. The extension's popup shows
«linked» or «not linked» in its header.

## Use it in a session

Just ask: «open example.com and tell me the price». The agent's tabs appear in
their own Chrome tab group.

In the terminal:

- `/browser` opens the panel: the link state, the **Browser tools** switch, the
  **Show secrets** switch and the list of the session's tabs. The status bar shows
  `◉ chrome` and the tab count while the browser is on.
- `/browser on` and `/browser off` turn all the browser tools on or off for the
  session.
- `/browser clear` shows secrets (the status bar warns `▲ SECRETS VISIBLE`);
  `/browser masked` hides them again (the default view masks cookies, tokens and
  auth headers).
- `/browser` needs a session that has started: send a first message first.

## Who answers the questions

Since 0.16 there is **one** switch: the session's auto-accept (`/auto-accept`).

**Auto-accept on:** the browser tools run without asking, except:

- a **password or one-time-code field**: asked once per form (a login plus its
  code is one question);
- **card fields**: asked once per form, on their own: a yes to a password does
  not cover a card;
- a **payment** (a click that pays or buys).

**Auto-accept off:** the first action on a site asks you, with three choices:

- «Allow on `<site>` for this session»: that site is not asked again in this
  session;
- «Only this time»;
- «Deny».

Password, one-time-code, card and payment still ask. Scrolling and bringing one of
the session's tabs to the front never ask. The old browser-only «act without
asking» switch and the `browser.autoApprove` key are gone.

## Stop

The extension has a **■ Stop tentacle** button in its popup and a keyboard
command (**Alt+Shift+.** by default; change it in `chrome://extensions/shortcuts`).
It stops the turn that is using Chrome, exactly as Esc does in the terminal. The
popup says «Stopped (N turns)», «Nothing was running in Chrome», or «Not delivered:
update tentacle, or press Esc in the terminal».

## Update

After you update tentacle, run `tentacle browser setup` again: it rewrites the
extension folder when the build differs. Then press **reload** on the extension in
`chrome://extensions` (or restart Chrome). tentacle 0.16.0 needs the updated
extension. If you loaded the extension from another folder earlier, it is the same
extension, but the files setup rewrites are the ones in the printed folder: load
that one.

## Remove

```sh
tentacle browser remove        # lists what it will delete, asks [y/N]
tentacle browser remove --yes  # no question
```

It removes what setup wrote (the host files, the extension folder, and on Windows
the registry keys). It cannot remove the extension from Chrome: do that by hand
in `chrome://extensions` (also a Web Store copy).

## When something is wrong

| You see | It means | Do |
| --- | --- | --- |
| `extension not installed — run tentacle browser setup` (in `/tools`), `not installed — run tentacle browser setup` (in `/browser`) | setup was never run on this host | `tentacle browser setup` |
| `extension set up by an older build — run tentacle browser setup`, or `native host: not installed (or stale)` | tentacle was updated, or a browser was added after setup | `tentacle browser setup`, then reload the extension |
| `no Google Chrome or Chromium found` / `no supported browser found (looked for …)` | no browser profile folder exists | start the browser once, then `tentacle browser setup` |
| `Chrome not found on this computer` | same, seen from a session | same |
| `not supported on this system yet` | an OS other than macOS, Windows, Linux | — |
| `○ Chrome not running` (panel), `chrome link: not running` | Chrome is closed, or the extension is not enabled | open Chrome (on Windows and Linux, by hand); check it is enabled in `chrome://extensions` |
| `✕ extension missing` (panel) | Chrome is open but the extension is not linked | load or enable it in `chrome://extensions`; or restart Chrome |
| `Chrome isn't running with the tentacle extension` (in a tool result) | the agent tried and found no extension | same as above |
| popup: «Not linked to tentacle» | the extension cannot reach tentacle | run `tentacle browser setup`, then restart Chrome |
| `browser link version mismatch — run tentacle browser setup` | extension and tentacle are different builds | `tentacle browser setup`, reload the extension |
| `Another tentacle process holds the browser · tabs not listed` | another tentacle on this computer is using Chrome | use it there, or close it |
| `managed by your organization` (macOS panel) | an administrator's policy governs Chrome | it may block developer-mode extensions or the debugger: ask your administrator |

When the files are missing or stale, `tentacle browser status` exits with 1 and
ends with a `next:` line naming the command to run. With the files in place but
Chrome closed it still exits 0: opening Chrome is all that is left.
