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

The Cloudflare Worker backend (`worker.mjs`) is prepared, but one-click voting is not live until a Cloudflare account and GitHub App are configured. The backend keeps GitHub access tokens encrypted in secure, HTTP-only cookies and only writes reactions to open issues carrying `arcade: public`.

1. Add `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` as Actions secrets in this repository. The token needs permission to deploy Workers.
2. Run **Deploy arcade to Cloudflare Workers** from the Actions tab. This first deployment serves the game at a `workers.dev` address; `/api/session` reports that sign-in still needs configuration.
3. Create a GitHub App for the arcade with repository permission **Issues: Read and write**, install it only on `bench-press-arcade-demo`, and set its user authorization callback URL to `https://<worker-address>/auth/callback`.
4. In the Cloudflare Worker settings, add secrets `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, and `SESSION_SECRET`. Generate `SESSION_SECRET` as at least 32 random bytes. The GitHub App client secret is only stored in Cloudflare, never in the game or repository.
5. Redeploy the Worker. Players then sign in with GitHub once and can vote directly in the game; choosing the opposite option replaces their prior reaction.
