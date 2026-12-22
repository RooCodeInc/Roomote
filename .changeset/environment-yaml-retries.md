---
'@roomote/web': patch
---

Editing an environment definition as YAML no longer removes a command's `retries` setting. Environment version history now records the definition that was saved, and whether the change came from the API or from a task.
