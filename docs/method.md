# How GitGram reads a network

## What is sampled

One search produces one snapshot for all five analyses. The [collector](../lib/github.ts) uses GitHub’s REST API for [followers and following](https://docs.github.com/en/rest/users/followers) and [starred projects](https://docs.github.com/en/rest/activity/starring). It makes no HTML requests.

1. Read the public account and the first 100 entries on each follow list. Full profile counts and sample counts can differ.
2. Deduplicate logins without regard to case, remove self-links and cycle through mutual, following and follower groups. Each group contributes one account per round while it has candidates.
3. For each selected account, read up to 100 outgoing follows and up to 50 recent public stars. Also collect the center account's stars. Only links within the sample count. An outgoing list can reveal a reciprocal follow missed on the first page.
4. Fetch at most six neighbor lists at once. Share a 20-second request deadline. Identical searches share work, and each function instance runs at most four distinct searches at once. It holds up to 64 recent reports. Normal cache lifetime is 10 minutes, partial lifetime is 30 seconds and a CDN may serve stale data for one additional minute.

The result is a bounded, nonrandom sample. GitHub can hide activity, return truncated lists or change order. A missing edge does not establish that a relationship is absent. An empty account can also mean no public connections were visible. The map uses a stable radial layout. Distance between portraits has no statistical meaning.

## Reading a result

| View | How to interpret it |
| --- | --- |
| Top people | Number of distinct incoming follows within the sample. Sorting by count is equivalent to sorting by normalized in-degree on the same graph. The center account is excluded from the ranking. |
| Circles | Up to five largest maximal groups of at least three accounts where every pair follows each other. Groups can overlap. The pivoted Bron–Kerbosch search runs only on the sampled reciprocal graph. |
| Similar | Jaccard similarity of starred repository sets. Two shared projects among five distinct projects means 40%. Empty pairs are omitted. |
| Shared projects | Number of distinct accounts starring the same public `owner/repository`. Two repositories with the same short name remain separate. |
| Introductions | Pairs of neighbors ranked by common followers. Both outgoing lists must be available. Any observed direct follow excludes the pair. Check the supporting names before interpreting a result. |

GitGram indexes accounts by the projects they star and by shared followers. It generates candidate pairs only where a shared item exists. The [graph tests](../tests/graph.test.ts) compare circle results against exhaustive enumeration on 100 small graphs.

## API and privacy

`GET /api/network?user=octocat` returns profile totals, sampled accounts, directed links, analysis results, capture time and coverage. A link `[a,b]` means a follows b. An unavailable optional list produces a partial report. Invalid names return 400, missing users 404, unsupported accounts 422, rate limits 429, upstream failures 502, busy or misconfigured services 503 and upstream timeouts 504.

Use a dedicated public read-only token for hosting. With a token, the collector identifies its owner and requests that account's profile and lists anonymously. It ignores private and internal repositories. The browser receives only the report and retrieves profile images from GitHub’s avatar service. A public endpoint shares its server's request allowance across visitors. Configure deployment-level rate limiting before opening it to heavy traffic. Canceling a search stops the browser from waiting. Work already running on a server may finish and populate its cache.

This version replaces the old FastAPI form endpoints. The [original Python project and diagrams](https://github.com/searchformyusername/Github-Collaboration-Network/tree/438a349ab1f26fe62371fe15b26ce67d60b82b72) remain available. Older recommendations grouped repositories by bare name and could mix projects with different owners. New interest results use public stars rather than repository ownership.

## Performance

On macOS arm64, Node 24.24.0 and Python 3.14.11 with NetworkX 3.7, five alternating trials gave these medians of per-trial medians and 95th percentiles.

| Five analyses on one fixture | Median | p95 |
| --- | ---: | ---: |
| Python at `438a349` | 2.946 ms | 3.656 ms |
| GitGram | 0.716 ms | 1.020 ms |

Each trial warms up 20 times, then times 100 runs using the same 30 neighbors, 230 directed edges and 50 project identifiers per neighbor. The original code performs 250 list lookups across five calls. Its network functions are replaced with in-memory lookups and debug prints go to a memory buffer. The new implementation reads one in-memory sample. No network time, HTML parsing, process startup or browser rendering is included. Some metric definitions changed to correct errors, so this is a workflow comparison, not an identical-output microbenchmark.

Run from a clone that contains the original commit. The Python environment is required only for the historical benchmark.

```sh
python3 -m venv .venv
.venv/bin/python -m pip install networkx==3.7 beautifulsoup4 requests
PYTHONHASHSEED=0 .venv/bin/python scripts/legacy_bench.py
npm run bench
```

In a separate live local test, an anonymous `octocat` request returned 10 neighbors in 4.51 seconds. Its cached repeat took 0.90 ms. A separate authenticated export of the public example for `searchformyusername` returned 30 follow lists and 31 star lists in 12.6 seconds. These single observations depend on GitHub availability and cache state.
