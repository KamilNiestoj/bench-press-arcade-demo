# Bench Press Arcade

Public retro vote game. It reads only open issues in this repository tagged with `arcade: public`; the browser never fetches from the private idea repository.

To publish an idea, first apply `arcade: public` to its source issue in the private repository. Then create a public copy here containing only approved information, apply the same label, and optionally add the public issue to the Bench Press Project. The game reads the copy's title, description, and GitHub 👍/👎 reaction counts directly from GitHub. Copying is manual for now.

The GitHub Pages demo currently opens the issue when someone chooses TAK/NIE; they then add a 👍 or 👎 reaction on GitHub. Votes are shared as issue reactions.

Until a public issue is available, the game falls back to 17 fictional demo tasks with votes stored locally in the current browser.

To play locally, open `index.html` in a modern browser.

## Play

[Open the public game](https://kamilniestoj.github.io/bench-press-arcade-demo/).

GitHub Actions deploys the site to GitHub Pages when the game files change on `main`.

## One-click voting setup

The Cloudflare Worker backend (`worker.mjs`) supports GitHub Device Flow, so players approve sign-in using a short code. GitHub access and refresh tokens are encrypted in secure, HTTP-only cookies. The Worker only changes 👍/👎 reactions on open issues carrying `arcade: public`.

1. Enable **Device Flow** in the GitHub App settings and install the app only on `bench-press-arcade-demo`. The app needs **Issues: Read and write** permission.
2. In the Cloudflare Worker settings for `bench-press-arcade`, add `GITHUB_CLIENT_ID` as a plain-text variable and `SESSION_SECRET` as a secret. The client ID is public; do not add a client secret. Generate `SESSION_SECRET` with at least 32 random characters.
3. Run **Deploy arcade to Cloudflare Workers** from the Actions tab.
4. Open the Worker’s `workers.dev` address to use one-click voting. The separate GitHub Pages demo continues to use the issue-reaction flow.
