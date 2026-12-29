# Turnstile token checks

What does a server learn from [Cloudflare Turnstile](https://developers.cloudflare.com/turnstile/)'s Siteverify API, and how many times does one real token pass when it is sent again?

The documentation says that reuse detection is [eventually consistent](https://developers.cloudflare.com/turnstile/get-started/server-side-validation/#token-reuse-and-network-convergence): the objective is to reject at least 99% of repeats received five seconds or more after the first success, and repeats sent close together may pass.

## Setup

One Worker serves a page with a real Turnstile widget (managed mode) and one form backend. A person opens the page in an everyday browser and presses Start. Every token comes from a widget that the person's own browser passed. No automated browser is used, and no challenge is solved by a program.

The Worker calls Siteverify. Tokens are not stored or published.

## Questions and criteria (written before the run)

| Part | What is sent | Tokens | What is counted |
| --- | --- | --- | --- |
| A. Same moment | 20 Siteverify calls with one token, started together | 10 | Calls that return `success: true` |
| B. Later | One token, first call, then repeats 0.5, 1, 2, 5, 10 and 20 seconds after the first success | 10 | Repeats that pass, per delay |
| C. Retry | First call with an `idempotency_key`, then the same key, then a new key, each 6 seconds apart | 5 | Which of the three pass |
| D. Form | 20 identical form posts with one token, started together: once against a backend that trusts Siteverify only, once against a backend that also stores a hash of the token under a primary key in the same D1 batch as the application | 5 each | Rows in the applications table |
| E. Wrong token | No token, a made-up token, and a real token from a widget with a different `action` | 1 each | Response of Siteverify |

1. A number is used only with its range over all tokens. No average is quoted alone.
2. "Can pass more than once" is claimed only if it happens for at least two tokens. If it never happens, that is reported, together with the documented behavior.
3. The guarded backend in D is called correct only if every token leaves exactly one row.
4. No speed is measured or claimed.
5. If the run stops partway, it is discarded and repeated from an empty database.

## Results of run 1 (2026-12-30, Japan time)

All 36 tokens were issued and the run finished. Raw output: [`results/run-1/raw.json`](results/run-1/raw.json).

| Part | Result |
| --- | --- |
| A. Same moment | For all 10 tokens, 1 of 20 calls passed and 19 returned `timeout-or-duplicate` |
| B. Later | For all 10 tokens, no repeat passed, from 0.5 to 20 seconds after the first success |
| C. Retry | For all 5 tokens, the same `idempotency_key` passed again after 6 seconds, and a new key was rejected |
| D. Form, Siteverify only | 1, 1, 1, 1 and 0 rows |
| D. Form, with the token hash | 1, 1, 1, 0 and 1 rows |
| E. Wrong token | No token: `missing-input-response`. Made-up token: `invalid-input-response`. Token from the `contact` widget: `success: true` with `action: "contact"` |

- By criterion 2, "a token can pass more than once" is **not** supported by this run. No token passed twice.
- By criterion 3, the guarded backend is **not** shown to be correct: one token left no row. For two of the ten tokens in D, all 20 posts were refused with 403. The reason was not recorded, so the cause is unknown. This is a gap in the experiment.
- Every Siteverify call with a recorded location left from one Cloudflare location (NRT).

## Run 2: questions and criteria (added after run 1, before run 2)

Run 1 left two gaps: every call came from one location, and the reason for a refusal in part D was not recorded. Run 2 uses the same widget and the same Worker. Durable Objects with [location hints](https://developers.cloudflare.com/durable-objects/reference/data-location/#provide-a-location-hint) call Siteverify from four other regions. Each object reports the location its calls really leave from.

| Part | What is sent | Tokens | What is counted |
| --- | --- | --- | --- |
| F. Form, with reasons | Same as D, and the reason for every refusal | 10 each | Rows, and refusals by reason |
| G. Same moment, four regions | One token, 3 calls from each of four regions, started at the same clock time | 10 | Calls that return `success: true` |
| H. Later, four regions | First success from the Worker, then one call from each region about 0.2, 0.7, 1.2, 2.2, 5.2 and 10.2 seconds after it (the real delay is recorded) | 10 | Repeats that pass, per region and delay |

1. Criteria 1, 2, 4 and 5 stay. Runs 1 and 2 are reported separately and both stay in this repository.
2. G and H count only if the reported locations are at least three different ones outside Japan.
3. If F leaves a token with no row again, the recorded reason is reported. If it does not happen again, the cause of the two cases in run 1 stays unknown.

## Results of run 2 (2026-12-30, Japan time)

All 40 tokens were issued and the run finished. Raw output: [`results/run-2/raw.json`](results/run-2/raw.json). The four objects ran in DEN, ORD, MAD and BNE, so criterion 2 of run 2 is met.

| Part | Result |
| --- | --- |
| F. Form, Siteverify only | 1 row for 6 tokens, 0 rows for 4 tokens |
| F. Form, with the token hash | 1 row for 9 tokens, 0 rows for 1 token |
| G. Same moment, four regions | 9 tokens passed once out of 12 calls. 1 token passed 9 times out of 12 (3 each from ORD, MAD and BNE) |
| H. Later, four regions | For all 10 tokens, none of the 24 repeats passed (240 repeats in total) |

- Multiple passes happened for one token, not two. By the criterion set before the run, this experiment alone does **not** support the general claim "a token can pass more than once". The [documentation](https://developers.cloudflare.com/turnstile/get-started/server-side-validation/) does say that concurrent validations may all succeed.
- The token that passed 9 times was the first one of part G. Whether that matters was not tested.
- Every refusal in F was `timeout-or-duplicate` from Siteverify. For the 5 tokens with no row, all 20 calls got that answer and none got a success. Why no call got the success is unknown. The two cases in run 1 look the same, but their reason was not recorded.
- No token left more than one row in either backend, in either run. The runs therefore do not show the token hash preventing a duplicate; Siteverify had already refused the other posts.
- 20 simultaneous posts are not a double click. These runs say nothing about how often a real visitor would be refused.

The Worker, the database and the widget were deleted after run 2.

## Limits

- One browser, one location, one day, one account. The Worker makes the calls from one Cloudflare location. Calls spread over several locations may differ.
- This is not a measurement of how well Turnstile tells people from bots.

## Run

```bash
npx wrangler d1 create turnstile-token-checks-lab          # put the id in wrangler.jsonc
npx wrangler d1 execute turnstile-token-checks-lab --remote --file schema.sql
npx wrangler deploy --var SITEKEY:<sitekey> --var LAB_KEY:<random>
npx wrangler secret put TURNSTILE_SECRET
```

Create the widget in managed mode for the Worker's hostname only. Open `https://<worker>/<LAB_KEY>/` in your own browser and press Start. Delete the widget, the Worker and the database afterwards.

For a dry run without real tokens, use the [public testing keys](https://developers.cloudflare.com/turnstile/troubleshooting/testing/) with `npx wrangler dev`. They always pass, so they say nothing about reuse.
