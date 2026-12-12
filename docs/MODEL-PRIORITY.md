
# Automatic model priority

The Models screen starts with Automatic priority on. FreeFlow still filters
for freeOnly, configured/eligible providers, tool support, learned context
limits and cooldowns before selecting an upstream. An explicit model pin or
Claude family mapping keeps its existing behavior. Fallback still reserves
an opportunity for local Ollama when it is configured.

The displayed Quality score is a FreeFlow routing estimate, not a benchmark
percentage. Declared coding and tool capabilities dominate. Known context and
output limits add a smaller contribution; recent first-response time for streams
(or total response time for non-streamed completions) is a small tie-breaker.
Successful completion and tool-call observations, transient failures, and repeated
long prose adjust the estimate using recent local data. Repetition is a narrow
proxy, not proof of instruction-following quality. It is measured in memory and
only aggregate numeric results are stored, not content or credentials.

The initial benchmark seed uses the two exact gpt-oss model names in the
[OpenAI model card](https://deploymentsafety.openai.com/gpt-oss/full-evaluations),
SWE-bench Verified at high reasoning effort. These results belong to the
published harness, not a FreeFlow provider measurement. Other models are marked
unknown until an exact, sourced result is available. Remaining request/token
figures appear only if recently reported by the provider, expire at the
earlier reset or a short freshness bound, and are not an account-balance claim.

A provider pause can lower ranking independently of model quality. Once the
pause expires or is explicitly cleared, models are eligible for ranking again.
Turn Automatic priority off to keep the saved manual order, including across
catalog refreshes and restarts. Clicking Auto-sort while manual mode is selected
saves the ranked order as the new manual order. Clicking it in automatic mode
only recalculates the display.

Request History uses stable column widths with horizontal scrolling on narrow
screens. Long errors can be expanded without squeezing other columns.
