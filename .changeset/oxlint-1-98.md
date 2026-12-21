---
'@santi020k/pawl': patch
---

Pawl now works from Oxlint 1.98.0 and oxlint-tsgolint 7.1.2000. When it writes either tool into a project's `package.json` itself, it writes those versions in place of 1.97.0 and 7.0.2009, and `pawl upgrade` installs them when it moves a tool that is out of range. The rules Oxlint enforces for the standard do not change, and neither do the peer ranges.
