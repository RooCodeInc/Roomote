---
'@roomote/web': patch
---

Fixed Linear setup stopping after the OAuth app credentials were saved, which left Linear unconnected on the Integrations page until it was selected again. When Linear is not connected yet, the setup dialog's button now reads Save and connect and continues straight into authorizing the Linear workspace.
