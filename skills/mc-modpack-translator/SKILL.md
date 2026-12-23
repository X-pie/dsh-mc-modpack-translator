---
name: mc-modpack-translator
description: "Translate a Minecraft modpack into Simplified Chinese with the mc_pack_* tools: scan all text channels, including mod jar language/data, class_enhancement configs, KubeJS hardcoded UI and VaultPatcher modules, translate missing strings in bounded batches, then rebuild and optionally zip an installable pack. Use for 我的世界整合包汉化, FTB quest translation, modpack zh_cn packaging, or fixing untranslated quest/lang/Patchouli/KubeJS/VaultPatcher text."
when_to_use: "User asks to translate, localize, or finish a Minecraft modpack, or mentions FTB Quests, Patchouli, KubeJS lang, FancyMenu, tips_enhancement, mod jar lang, VaultPatcher, tooltip translation, or a modpack zip."
---

# Minecraft modpack translation workflow

Use the plugin's four tools. Do not hand-edit quest SNBT or re-encrypt files yourself; the tools preserve the `LGQ1:` envelope and every placeholder.

1. Resolve the instance root. It is the folder containing `config/`, `kubejs/`, and `mods/`. A CurseForge pack root containing `overrides/` also works.
2. `mc_pack_scan` with `{ "modpackDir": "<absolute path>" }`. Report per-channel totals, cache hits, and missing counts. If the user only asked for one area, pass `channels`.
3. `mc_pack_translate` in bounded calls. Start with `maxStrings: 250`. Keep calling while the result has `remaining > 0`. Include `workDir` on every call when you do not want the default `<modpackDir>/.dsh-mc-translator`.
4. `mc_pack_build` with `{ "modpackDir": "...", "outDir": "<absolute output folder>", "zip": true }`. Pass `cfpaZip` only when a CFPA `zh_cn` resource zip is available. Pass `channels` to build a subset.
5. Report the output directory, zip path, per-channel applied counts, and any channel with untranslated strings left.

Rules:

- Never invent translations inside quest files; if a string must stay English (command syntax, IDs, URLs), leave it and note it.
- `maxStrings` is deliberately bounded so one tool call stays inside its timeout. A `remaining` field is normal, not an error.
- `dryRun: true` returns the exact missing list without network calls; use it for estimates.
- The cache is the source of truth. Re-running after editing `cache.jsonl` only translates new keys.
- A build copies original overrides first. Do not point `outDir` inside the source overrides tree.

Useful optional arguments:

- `channels`: `["quests","lang","patchouli","kubejs","fancymenu","tips","mods","configjson","kubejsui","vaultpatcher","vphardcoded","tooltips"]`
- `provider`: `"auto"` (default), `"google"`, `"bing"`, `"caiyun"`
- `caiyunToken`: only with `provider: "caiyun"`
- `glossary`: `{ "Mana": "魔力", "Create": "机械动力" }` or a JSON file path
- `includeOriginals`: default `true`; `false` builds only translated files
- `manifestPath` / `modlistPath`: override auto-discovery for packaging
