# Scribe maintenance rules

- `flags` is a stable key-to-string map. Reuse the existing key when updating a fact instead of creating another key for the same fact. Values may contain arbitrary free text. Set a value to `null` to remove its key. Write boolean facts as the strings `"true"` or `"false"`, without a leading colon.
- `plot_threads` is the complete list of currently unfinished threads. Send the complete array when adding or changing threads, and remove completed, cancelled, or expired items. Active threads are automatically retained as history through the ledger's existing roster `events` table. Do not invent another roster field.
- Keep `time` concise. Use only the place name for `location`, and put directions, weather, and scene details in the relevant character's `status`.
- An empty `at` means the character is at the current location. Update `at` only when this turn's prose provides physical-presence evidence, following the main prompt's presence rules.
