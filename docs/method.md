# How GitGram reads a network

## What the map covers

The [collector](../lib/github.ts) reads GitHub’s public [followers and following](https://docs.github.com/en/rest/users/followers) lists over REST. One snapshot supplies all five analyses.

1. Read pages of 100 accounts from each direct list. Remove self-links and merge duplicate logins without regard to case. Include up to **500 distinct connections**. When there are more, alternate among mutuals, following and followers from the first 500 accounts on each side.
2. Look up each connection’s outgoing follows, up to 500 per account. Read everyone’s 50 most recent [public stars](https://docs.github.com/en/rest/activity/starring), including the center account’s. First pages take priority over extra follow pages.
3. Keep all follow lookups on REST. In a live comparison, GraphQL’s user list omitted organizations. For authenticated searches with up to 30 connections, batch stars in pairs via [GraphQL](https://docs.github.com/en/graphql/overview/rate-limits-and-query-limits-for-the-graphql-api) when REST quota is low or unknown. Retry missing star lists over REST. Larger searches use REST throughout.
4. Allow up to six concurrent requests per search, or eight for small authenticated searches. Count optional REST requests against the reported budget before starting them. Stop at ten remaining requests or after four minutes.

**Coverage matters.** The map counts people once, so a mutual contributes two directed follows. GitHub can hide activity or limit requests. The interface distinguishes the 500-person cap, unavailable lists and truncated following lists. A missing edge cannot prove two accounts are unconnected. On large maps, hover or focus a portrait to reveal its links. The list and analyses cover all selected accounts. Distance on the map has no statistical meaning.

## Recovery from GitHub failures

Each REST attempt has a 12-second deadline. Selected connection errors and HTTP 500, 502, 503 or 504 responses get at most one retry after a short randomized delay. The search shares four retries across all workers. A 503 with `Retry-After` pauses requests on that server instance. Twelve consecutive transport or server failures stop optional lookups for the current search.

If one direct list fails temporarily, GitGram can still show the other list as a partial map. An inaccessible or missing account invalidates the cached fallback. Each list is limited to five pages. Malformed or repeated follow entries cannot support an introduction. The [recovery tests](../tests/resilience.test.ts) exercise these cases without using GitHub quota.

## Reading a result

| View | How to interpret it |
| --- | --- |
| Top people | Number of distinct incoming follows within the sample. Sorting by count is equivalent to sorting by normalized in-degree on the same graph. The center account is excluded from the ranking. |
| Circles | Up to five largest maximal groups of at least three accounts where every pair follows each other. Groups can overlap. The pivoted Bron–Kerbosch search uses reciprocal links. A work limit flags partial results on unusually complex graphs. |
| Similar | Jaccard similarity of starred repository sets. Two shared projects among five distinct projects means 40%. Empty pairs are omitted. |
| Shared projects | Number of distinct accounts starring the same public `owner/repository`. Two repositories with the same short name remain separate. |
| Introductions | Pairs of neighbors ranked by common followers. Both outgoing lists must be available and complete within the follow limit. Any observed direct follow excludes the pair. Check the supporting names before interpreting a result. |

GitGram indexes accounts by the projects they star and by shared followers. It counts shared items in a matrix and collects supporting names for the top ten pairs. The [graph tests](../tests/graph.test.ts) compare circle results against exhaustive enumeration on 100 small graphs.

## API and privacy

`GET /api/network?user=octocat` returns profile totals, selected accounts, directed links, analysis results, capture time and coverage. A link `[a,b]` means a follows b. An unavailable optional list produces a partial report. Invalid names return 400, access restrictions 403, missing users 404, unsupported accounts 422, rate limits 429, upstream failures 502, busy or misconfigured services 503 and upstream timeouts 504.

Identical requests share work. Each function instance runs up to four searches at once. A single IP address can start four searches per rolling minute, one at a time. This uses [Vercel’s client address](https://vercel.com/docs/headers/request-headers#x-vercel-forwarded-for) or the local socket address. Cached and shared requests do not count. Limits apply per instance, so configure deployment-wide limits for public traffic.

The server caches up to 64 reports or 500,000 links. Reports last ten minutes, partial reports last 30 seconds and the CDN may serve stale data for one more minute. Dense graphs stream the same JSON in chunks to avoid the [Vercel response size limit](https://vercel.com/docs/functions/limitations).

The server uses [fastProxy’s retry timing helper](../lib/vendor/README.md) to respect GitHub’s rate limits. Authenticated and anonymous requests have separate cooldowns within each function instance. Exhausting the GraphQL budget pauses star batches. A secondary GraphQL limit also pauses authenticated REST calls. During throttling, the server can return the last complete report for the requested account for up to an hour from collection, even after a partial refresh. The response identifies stale data and includes `Retry-After`. GitGram connects directly to GitHub.

Use a dedicated public read-only token for hosting. With a token, the collector identifies its owner and requests that account's profile and lists anonymously. It ignores private and internal repositories. The browser receives only the report and retrieves profile images from GitHub’s avatar service. A public endpoint shares its server's request allowance across visitors. Configure deployment-level rate limiting before opening it to heavy traffic. Canceling a search stops the browser from waiting. Work already running on a server may finish and populate its cache.

This version replaces the old FastAPI form endpoints. The [original Python project and diagrams](https://github.com/searchformyusername/Github-Collaboration-Network/tree/438a349ab1f26fe62371fe15b26ce67d60b82b72) remain available. Older recommendations grouped repositories by bare name and could mix projects with different owners. New interest results use public stars rather than repository ownership.

## Refresh the example

The homepage and direct links to the example username load `public/example.json`. Only the username is compiled into the client. A manual search requests live data and falls back to the example for that account when GitHub throttles the request or returns a partial report.

The shipped snapshot includes a second pass beyond the usual 500-follow lookup. We checked incoming follower pages on the other side of each link, read additional outgoing pages where shorter and checked remaining public relationships individually. This added 373 follows to the first 700. One organization restricted access to its follower list, leaving 21 possible follows unresolved. All 242 direct connections are included. Accounts with unresolved follow lists are excluded from introductions. The screenshots and GIF show the earlier snapshot.

To regenerate a standard live snapshot, export a public read-only `GITHUB_TOKEN` in your shell, then run `npm run example` for `searchformyusername` or `npm run example -- USERNAME` for a different account. The standard refresh omits the supplemental checks. Review the public data and coverage before replacing the saved report. The script preserves the existing example if collection fails, returns no visible connections or produces a partial report.

Run `npm run screenshots` with Playwright Chromium installed to refresh the mobile and dark views. The automated desktop preview goes to `test-results/network.png`. The script leaves the two supplied images and the [hover recording](network-hover.gif) untouched. The GIF shows the expanded example map in Chromium. Playwright moved the pointer over four portraits, and FFmpeg and Gifsicle encoded the loop. Readers who prefer reduced motion can use the [full-size still](focus.png).

## Performance

### Graph computation

On macOS arm64 with Node 24.24.0, the earlier and updated analyzers returned identical contacts, edges, circles, matches, introductions and projects on all three fixtures. The earlier analyzer received the same large fixtures directly, bypassing its collector’s old 30-person limit.

| Connections | Directed follows | Previous median | New median | New p95 |
| ---: | ---: | ---: | ---: | ---: |
| 30 | 230 | 0.921 ms | 0.863 ms | 1.174 ms |
| 242 | 11,773 | 103.572 ms | 12.933 ms | 15.549 ms |
| 500 | 49,292 | 872.468 ms | 50.246 ms | 56.942 ms |

Each number is the median of three trials with alternating version order. Each trial at 30 connections used 20 warmups and 100 measured runs. Larger fixtures used three warmups and 20 measured runs. Each person had 50 synthetic project identifiers. The [benchmark](../scripts/bench.ts) measures the five analyses together and excludes network calls, rendering and startup.

```sh
npm run bench
npm run bench -- 242
npm run bench -- 500
```

To reproduce the baseline in a clone with the previous commit, run the same benchmark with the earlier analyzer in a temporary directory.

```sh
baseline=$(mktemp -d)
git show 4acc70e:lib/graph.ts > "$baseline/graph.ts"
sed 's#../lib/graph.ts#./graph.ts#g' scripts/bench.ts > "$baseline/bench.ts"
node "$baseline/bench.ts" 500
```

### Live lookups

The initial public example used 697 REST requests in 90.4 seconds to collect 242 connections, 700 observed follows and 243 star lists. Of the 242 neighbors, 33 followed more than 500 accounts. The additional checks described above ran offline from the visitor’s perspective.

With the production build on localhost, six fresh Chromium contexts reached 243 map nodes in a median of 62 ms from navigation. Three opened the homepage and three opened the example’s shared link. Each loaded the report once and issued zero live analysis requests. Avatar requests were blocked for this test, so the timing excludes portrait downloads.

On a separate nine-connection network, three trials per strategy produced the same 20 links and analysis results. REST alone took 2.91 seconds at the median with 21 network requests. Batching stars via GraphQL took 3.72 seconds with 17 network requests. Both runs reused two previously verified public lists for the token owner. GitGram favors REST for speed and uses GraphQL to conserve REST quota on small searches. Timings depend on GitHub and the network.
