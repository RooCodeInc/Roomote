---
'@roomote/web': patch
---

Fixed built-in automation destination pickers (such as Security Auditor) snapping back to Default when Slack, Discord, or Email was chosen and no default channel existed. The picker now stays on the chosen provider and shows its channel or address selector.
