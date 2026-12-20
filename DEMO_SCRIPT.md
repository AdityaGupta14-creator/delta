# 3-Minute Demo Script — Bot Pre-Flight Test

1. **1 Bot (`http://localhost:5174` or `http://127.0.0.1:8000`):** Paste or upload a Python trading bot (for example one missing `gw.sleep` on HTTP 429 or blindly retrying on `TimeoutError`), inspect the highlighted risky lines and code-scan findings, and click **Choose what to test**.
2. **2 Scenario:** Pick **Blind-retry bot** (or your uploaded bot), select **Reply gets lost** (or **Let AI choose**), verify the pre-order checks, and click **Run test**.
3. **3 Test run:** Scrub or play the timeline to see the exact moment Delta accepted the first order, the reply was dropped, and the bot placed a duplicate order. Click **See result**.
4. **4 Result and fix:** Show the `FAIL` verdict (`Expected 1, found 2`), expand **Raw exchange ledger evidence**, inspect **Why Delta cares** exposure math, review the validated **Suggested fix** diff, and click **Approve fix and retest** to prove **Before and after** drops duplicates from `2` to `1` (`PASS`).
