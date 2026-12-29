---
"@strutvane/mail-templates": patch
---

Problem answers now carry `type: "https://strutvane.dev/errors/<code>"` (for example `.../mail-templates-not-found`), spelled exactly as the framework's own problems are, instead of `about:blank` (acceptance A-03). A client that branches on `type` now sees one scheme for framework and add-on errors; `code`, `title`, `hint` and `issues` are unchanged.
