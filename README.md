# Bench Press Arcade

Public retro vote game. It reads only open issues in this repository tagged with `arcade: public`; the browser never fetches from the private idea repository.

To publish an idea, first apply `arcade: public` to its source issue in the private repository. Then create a public copy here containing only approved information, apply the same label, and optionally add the public issue to the Bench Press Project. The game reads the copy's title, description, and GitHub 👍/👎 reaction counts directly from GitHub. Copying is manual for now.

Voting requires a GitHub account: choose TAK or NIE in the game to open the issue, then add a 👍 or 👎 reaction and return to continue. Votes are shared as issue reactions; the game does not impersonate a voter or store credentials.

Until a public issue is available, the game falls back to 17 fictional demo tasks with votes stored locally in the current browser.

To play locally, open `index.html` in a modern browser.

## Play

[Open the public game](https://kamilniestoj.github.io/bench-press-arcade-demo/).

GitHub Actions deploys the site to GitHub Pages when the game files change on `main`.
