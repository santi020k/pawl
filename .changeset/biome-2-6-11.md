---
'@santi020k/pawl': minor
---

Pawl now works with Biome 2.6.11, exactly. Run `pawl upgrade` to install it and sync the generated config. Biome 2.6.11 writes a type alias on one line when it fits the line width, so `pawl check` can report formatting in code that Biome 2.6.10 had formatted until `pawl fix` runs. The standard does not change: the nursery rules Biome added are not part of the catalog.
