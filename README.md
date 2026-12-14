# AI News Briefing

[![Briefing checks](https://github.com/bugfixer2627/ai-news-briefing/actions/workflows/checks.yml/badge.svg?branch=main)](https://github.com/bugfixer2627/ai-news-briefing/actions/workflows/checks.yml)

AI News Briefing is a small RSS and Atom aggregator for AI-related reporting. It collects feeds concurrently, turns their entries into consistent article records and gives readers a single briefing with source status. Headlines and summaries come from feed data.

[**Open the Live Demo**](https://ai-news-briefing-eight.vercel.app/) and select **Load briefing**.

## Visual Showcase

The demo uses synthetic RSS and Atom fixtures. Its stories, sources and dates are fictional, and `.example` references appear as text. Live publisher collection is disabled. The application uses no generative AI.

![Full desktop briefing with six fictional stories, three available sources, the UTC retrieval time and search controls](docs/screenshots/briefing-desktop.png)

*Desktop briefing with the complete set of sample stories and source status.*

<table width="100%">
  <tr>
    <td width="50%" valign="top">
      <a href="docs/screenshots/briefing-source-filter.png"><img src="docs/screenshots/briefing-source-filter.png" width="100%" alt="Aurora Research Desk selected in the source filter, showing two stories out of six"></a>
      <br><strong>Source filtering</strong><br>Select Aurora Research Desk to see its two stories.
    </td>
    <td width="50%" valign="top">
      <a href="docs/screenshots/briefing-search.png"><img src="docs/screenshots/briefing-search.png" width="100%" alt="Search for calibration showing one matching story with the term in its summary"></a>
      <br><strong>Search</strong><br>Search for <code>calibration</code> to find the story whose summary mentions it.
    </td>
  </tr>
</table>

<p align="center">
  <a href="docs/screenshots/briefing-source-diagnostics.png"><img src="docs/screenshots/briefing-source-diagnostics.png" width="620" alt="Controlled local failure with Tideline AI Journal unavailable, two sources available and four stories returned"></a>
  <br><strong>Source diagnostics</strong><br>A controlled local test makes one fictional feed unavailable. The other two still return four stories.
</p>

<p align="center">
  <img src="docs/screenshots/briefing-mobile.png" width="300" alt="Mobile briefing with source status, a labelled search field, a source selector and a reset button">
  <br><strong>Mobile briefing</strong><br>Source status and labelled filters stack in a single column.
</p>

## What it does

- Collects RSS and Atom concurrently with per-source timeouts and a collection deadline.
- Validates and normalises links, dates, titles and summaries into a common article format.
- Deduplicates articles deterministically and returns the newest usable stories first.
- Bounds response size, XML structure and field lengths.
- Reports source availability and preserves results from working feeds when another fails.
- Supports local search and source filtering and retains prior results if a refresh fails.
- Runs locally with synthetic fixtures and no credentials.

## Architecture

```mermaid
flowchart LR
    UI["Browser briefing"] --> API["GET /api/news"]
    API --> Mode{"Source transport"}
    Mode -->|Default demo| Demo["Local RSS and Atom fixtures"]
    Mode -->|Future mode · disabled| Live["Approved publisher feeds"]
    Demo --> XML["Bounded response and XML processing"]
    Live -.-> XML
    XML --> Normalize["Validate and normalise articles"]
    Normalize --> Select["Deduplicate, sort and cap"]
    Select --> Result["Articles and source diagnostics"]
    Result --> UI
```

The local launcher and Vercel configuration use the same [news handler](api/news.js). The two transports feed the same processing pipeline. All live publisher records are currently disabled.

## Engineering decisions

- **Sort before taking six per source.** Feeds can arrive out of order. The handler normalises and deduplicates entries, sorts them by timestamp and applies the per-source cap. It then merges and sorts the candidates, removes repeated IDs and returns at most 18 stories. Unknown dates sort last.
- **Use feed identifiers and canonical links for identity.** Within a source, entries sharing a feed ID or canonical URL are grouped. The newest dated candidate wins, with deterministic tie-breaks. Across sources, the canonical URL determines identity. The public ID is its SHA-256 hash. URL normalisation removes fragments and only explicitly allowed tracking keys.
- **Bound work at the source.** Each feed is limited to 512 KiB while streaming. Each source has a six-second deadline within an eight-second collection budget. XML structure and article fields have separate limits. DTDs and parser entity expansion are disabled.
- **Report failures by source.** Independent collection lets healthy sources return stories when a peer fails. Valid empty feeds stay visible as available. If all sources fail, the API reports the failure and the browser keeps previously retrieved stories available when it has them.
- **Keep the briefing stateless.** Each request returns a bounded result and diagnostic counts. Filters run over the returned cards in the browser. The keyless demo reads local fixtures, so it needs neither persistent storage nor a paid API.

## Run locally

Use **Node.js 24 LTS** and npm. Verified with Node **24.14.1** and npm **11.11.0**.

```sh
npm ci
npm start
```

Open [http://127.0.0.1:3000/](http://127.0.0.1:3000/) and choose **Load briefing**. The demo starts in fixture mode by default. Stop it with Ctrl+C. See [local development](docs/development.md) for port, browser and build options.

## Test and build

```sh
npm run check
npm test
npm exec -- playwright install chromium
npm run test:browser
npm run build
```

- **26 Node tests passed.** The suite covers the API and shared feed logic, source failures, input limits and the local HTTP boundaries.
- **Four Playwright workflows passed** in Chromium-based Microsoft Edge. They cover the keyless briefing, filtering and reset, one failed source, total failure and retry, mobile layout and keyboard navigation. Controlled failures use an injected transport and the actual news handler. The browser and handler tests detected zero external collection requests.
- The full and production npm audits returned zero vulnerabilities at verification. The repository includes a CI workflow for these checks and secret scanning.

The static build places only the UI assets in `dist/`. The Vercel configuration bundles synthetic XML with the news function.

## Project origin

The project started as a news-collection exercise and grew into the current feed briefing. Earlier experiments included broad web exploration and job discovery, which are outside the briefing's current scope.

## Limitations

The demo is fictional. Live collection remains disabled pending source-specific approval under the [feed release policy](docs/release-decisions.md). The briefing provides a bounded sample of recent entries, with no full-text article scraping, active Firecrawl integration or AI-generated summaries.

## Licence

This project is licensed under the [MIT License](LICENSE).
