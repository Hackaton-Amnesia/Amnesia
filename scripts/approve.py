"""Human-in-the-loop approval queue (rule 5). Run: make approve"""

import json

from hack import actions

for a in actions.pending():
    print(f"\n[{a['kind']}] {a['action_id']}  ({a['created_at']})")
    print("  why :", a["rationale"])
    print("  what:", json.dumps(json.loads(a["payload"]), indent=2, ensure_ascii=False))
    ans = input("  approve? [y/n/s=skip] ").strip().lower()
    if ans in {"y", "n"}:
        actions.decide(str(a["action_id"]), approve=ans == "y", by="human-cli")
print("queue empty" if not actions.pending() else "done")
