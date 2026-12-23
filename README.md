# Minecraft Modpack Translator for DeepSeek Harness

A Host-only DSH plugin that localizes a Minecraft modpack end to end. It scans FTB Quests (plain or `LGQ1:` encrypted SNBT), every `en_us.json`, Patchouli guidebooks, KubeJS `ClientEvents.lang` calls and hardcoded UI scripts, FancyMenu layouts/splashes, Tips Enhancement entries, mod jar language/data files, `class_enhancement` config JSON, and existing VaultPatcher modules. It translates the missing strings through Bing/MyMemory/Caiyun or DSH's `translator` service, then rebuilds an installable `zh_cn` pack.

Tools: `mc_pack_scan`, `mc_pack_translate`, `mc_pack_build`, `mc_pack_status`.

See `README.zh.md` for the detailed workflow and channel table.
