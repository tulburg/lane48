# Browser use (S-34)

Lane48 works in your own Chrome through a small extension, in tabs of its own.

## Connect it once

1. In the session menu, choose Connect Chrome, then Show the folder.
2. In Chrome, open `chrome://extensions` and turn on Developer mode.
3. Drag the Lane48 folder onto that page.

The folder is written again on every start, so updates reach the extension without loading it again.

## How it works

- `extension/` is Chrome's half. It only passes on requests for tabs on its own list: tabs Lane48 opened, tabs those opened, and a tab you hand over with the toolbar button. Anything else is refused there.
- `ui/engines/local/browser/link.js` is the connection, on 127.0.0.1 only. Both sides prove they hold a key kept in the extension's folder, so a website or another program is turned away. Sandboxed commands cannot read that folder.
- `page.js` reads a page as text, in a world the page's scripts cannot see. Everything usable gets a number. Frames and web components are read in place.
- `browser.js` has the tools. Clicks and keys are real input, sent only when the element is in view, still and not covered. After each step the page is read again and the model is told what changed, or that nothing did.
- `risk.js` decides what needs you.

Three checks are there because the model sometimes pressed the right button on the wrong page:

- `browser_compare` compares figures from the pages in code, so the model does not do it in its head.
- Before a step with consequences, the model is first told that nothing was done yet and has to repeat the step. Only then are you asked. The question names the heading the button is under, and any figure that was not in your message.
- An answer with figures that no page showed is sent back to the model once.

## What asks, and what never happens

- A site asks once, for the session or always in that folder (Settings, Auto mode lists those, with Remove).
- Steps with consequences ask every time, with the button, the site and what is sent. A button Lane48 cannot judge asks too. Auto mode does not skip this.
- Typing an address, phone number, code or amount that you did not write and no page showed asks first.
- Passwords, card numbers, one time codes and captchas are left to you. Uploads and downloads are not possible.

## Checks

`bun test ./test/browser.test.js` uses the real extension in a throwaway Chrome. `bun bench/browser.js 3` runs the 20 practice tasks three times on the model in use.
