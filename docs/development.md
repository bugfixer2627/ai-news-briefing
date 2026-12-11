# Local development and verification

Use **Node.js 24 LTS** and npm. The launcher serves the browser app and its existing `GET /api/news` endpoint on loopback.

```sh
npm ci
npm start
```

Open [http://127.0.0.1:3000/](http://127.0.0.1:3000/) and select **Load briefing**. The default demo uses local synthetic RSS and Atom fixtures. It needs no credentials. Stop the server with Ctrl+C. Set `PORT` before starting if 3000 is in use. Keep live source approval disabled for this release.

## Checks

```sh
npm run check
npm test
npm exec -- playwright install chromium
npm run test:browser
npm run build
npm audit
npm audit --omit=dev
```

On Linux, use `npm exec -- playwright install --with-deps chromium` when browser system libraries need installing. For an existing Edge or Chrome installation, set `BRIEFING_BROWSER_CHANNEL` to `msedge` or `chrome` before running browser tests. Playwright is pinned as a development dependency.

The browser suite starts its own loopback server. It demonstrates normal collection, one unavailable source, total failure, retry and recovery using the same handler and local fixtures. It also checks source and text filters, small screens, keyboard focus and zero page or handler requests to external services. To save private review screenshots, set `BRIEFING_SCREENSHOTS` to a directory outside the repository before running the suite. No screenshots are written by default.

`npm run build` creates the three public UI assets in `dist/`. The Vercel configuration uses that directory for static output and includes the synthetic XML fixtures in the existing `api/news.js` function. The build stops if it finds an unexpected file in `dist/`.

See the [feed release policy](release-decisions.md) for source approvals and the feed contract.
