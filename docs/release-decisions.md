# Feed release policy

The application defaults to synthetic fixtures with fictional source names and reserved `.example` URLs. Server-side `NEWS_MODE=live` selects the fixed source registry. Every live source is currently disabled. No live fields, request rate or transformation has been approved.

| Configured source | Technical requirements before activation |
| --- | --- |
| WIRED | Confirm permitted use of the exact AI RSS feed, including field selection and presentation. Record robots rules and use publisher attribution and an original link. [RSS directory](https://www.wired.com/about/rss-feeds/) · [User agreement](https://www.condenast.com/user-agreement) · [Robots](https://www.wired.com/robots.txt) |
| TechCrunch | RSS terms require attribution and original links and restrict alterations and advertising. Confirm any selected fields and transformations, plus current robots rules. [RSS terms](https://techcrunch.com/rss-terms-of-use/) · [Site terms](https://techcrunch.com/terms-of-service/) · [Robots](https://techcrunch.com/robots.txt) |
| VentureBeat | Verify current permission for the exact category feed, permitted fields and robots rules. Historical RSS availability alone does not establish current terms. [Publisher RSS announcement](https://venturebeat.com/ai/venturebeat-rss) · [Robots](https://venturebeat.com/robots.txt) |

For each future approval, record the exact fixed URL, permitted field use, transformation rules, original-link attribution, user agent and robots check, request frequency and rate cap, cache policy and a bounded runtime check. The code requires separate title and URL permission as well as source approval. Live transport rejects redirects and makes at most one request per approved source per collection. Request parameters cannot enable live mode or supply collection targets.

## Briefing contract

| Limit | Default | Rationale |
| --- | --- | --- |
| Response size | 512 KiB per source | Bounds input for a small news feed. The reader counts bytes while streaming and cancels beyond the cap. |
| Time | 6 seconds per source, 8 seconds per briefing | Bounds concurrent retrieval. Timing includes the response body and bounded synchronous processing. |
| XML structure | 32 nested elements, 8,000 elements and 2,048 characters per tag | Covers typical RSS and Atom structure. UTF-8, one root and standard references are required. DTDs and parser entity expansion are disabled. |
| Return counts | Six per source and 18 combined | Preserves the briefing size. Deduplication and date ordering precede the per-source cap. |
| Fields | 300 for title, 700 for summary, 2,048 for URL and 512 for identifier | Lengths use UTF-16 code units. Oversized links are rejected, and oversized identifiers are ignored. |

A story needs a parsed absolute HTTP(S) URL without credentials. Canonical form removes fragments and only explicitly approved tracking keys. The demo approves removing `utm_source` and `utm_medium`. Other query tokens stay in order. The public ID is the SHA-256 of the canonical URL. Within a source, records sharing a canonical URL or a publisher identifier are deduplicated. Publisher identifiers stay source-scoped. Across sources, identity uses the canonical link.

The newest dated record wins each duplicate group. ISO date-only values map to midnight UTC. Date-time inputs require an explicit zone in the supported formats. Missing or invalid dates sort last. Ties use canonical URL, source name, title and summary in code-unit order. Cross-source duplicates can reduce the final count below 18.

Each source reports a status, attempt times and entry, valid, unique and returned counts. A valid empty feed counts as available. All failed sources return 502. Live collection with all sources disabled returns 503. Demo, partial, failed and disabled responses use `no-store`. A future fully successful live response can request a five-minute shared cache. Host caching needs separate verification.
