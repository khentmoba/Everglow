# Manga Celestia smart search — proof

Demo data only (`?agent=1&hud=0`), local release build, phone viewport (430px).

- `shot-typo-phone.png` — query `hoshikzo` (missing "u") finds **Fictional Starlight Manga**,
  whose alt title is *Hoshikuzu Senki*. All four sources streamed; Katana matched via the
  fuzzy fallback. Before this change the same query returned "No titles found".
- `shot-romaji-phone.png` — query `Cheolwang-ui Mun` (Korean romanization) finds
  **Iron Sovereign of the Ashen Gate**. Before: no match (Katana-only search, no alt titles).

Both shots come from the default search path (`mode=search`, no `?src=` pick), which now
fans out to every source instead of Katana alone.
