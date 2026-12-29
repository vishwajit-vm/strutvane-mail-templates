---
"@strutvane/mail-templates": patch
---

Export `PREVIEW_SANDBOX` from the package entry, as RFC-0036 §8 says (#9). It is the frozen contract for showing a rendered preview: an `<iframe sandbox="" srcdoc="…">` with its CSP (no scripts, no forms, no loads except https and `cid:` images, inline styles only). In 0.1.0 it was defined but only reachable from inside the package, so `import { PREVIEW_SANDBOX } from '@strutvane/mail-templates'` failed; a UI that previews can now import it instead of copying the values.
