---
'@roomote/web': patch
---

Fix Stop all tasks leaving the session's own response running or waiting for the model. Stopping now also cancels pending session messages and response retries, while preserving linked-task stopping and reporting partial cancellation failures accurately.
