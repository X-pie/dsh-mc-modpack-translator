# 我的世界整合包翻译器

一个给 DeepSeek Harness 用的 Host 插件。它不是只翻译单个 `.lang` 文件，而是完整处理整合包里常见的十类玩家可见文本：

| 通道 | 内容 | 产物 |
| --- | --- | --- |
| `quests` | FTB Quests 的章节、任务标题/副标题/描述；支持明文 SNBT 与 `LGQ1:` 加密任务 | 重新加密的 `config/ftbquests/quests` |
| `lang` | overrides 里所有 `en_us.json` / `en_US.json` | 同目录 `zh_cn.json` |
| `patchouli` | `patchouli_books/**/en_us/**/*.json` | `zh_cn` 镜像目录 |
| `kubejs` | `kubejs/client_scripts` 中 `ClientEvents.lang` 的 `renameItem` / `add` | `kubejs/client_scripts/lang_zh_cn.js` |
| `fancymenu` | FancyMenu 布局的 label/description/tooltip/text 与 splashes | 改写后的布局文件 |
| `tips` | `tips_enhancement-client.toml` 的 `tipsList` | 改写后的 TOML |
| `mods` | `mods/*.jar` 里的 `assets/*/lang/en_us.json` 和 `data/*/advancements|recipes/*.json` 硬编码文本 | `kubejs/assets/**/lang/zh_cn.json`、`kubejs/data/**` |
| `configjson` | `config/class_enhancement/classes/*.json` 的职业名/简介/属性 | 改写后的配置 JSON |
| `kubejsui` | KubeJS 客户端脚本中的 tooltip、Ponder、JEI 信息等显示字符串 | 改写后的 `.js` |
| `vaultpatcher` | 已有 `vaultpatcher/modules/*.json` 的 pairs；补译并保留模块 | 改写后的 VaultPatcher 模块 |
| `vphardcoded` | 从 mod jar 的 class 常量池抽取 UI 类硬编码文本（screen/gui/tooltip/menu 等） | 自动生成的 `vaultpatcher/modules/auto-*.json` |
| `tooltips` | 从含 tooltip 的 class 抽取硬编码提示文本 | 自动生成的 KubeJS 全局 tooltip 脚本 |

翻译默认使用免密钥的 Bing 批量接口；也可以用 `provider: "mymemory"` 补译短专有名词，或传 `provider: "caiyun"` 和 `caiyunToken` 使用彩云小译。若当前 profile 装有 DSH `translator` 服务，`provider: "google"` / `deepseek-account` / `deepseek-official` 也会走该服务。所有译文进入 `cache.jsonl` 翻译记忆，重复运行只翻新增内容。

## 四个工具

1. `mc_pack_scan` —— 扫描整合包，统计每个通道的文件数、字符串数、缓存命中与缺口。
2. `mc_pack_translate` —— 翻译缺失字符串。单次有上限，返回 `remaining`；反复调用直到 0。
3. `mc_pack_build` —— 把译文写回所有通道，复制原始 overrides，可选合并 CFPA 社区汉化，并打包成 zip。
4. `mc_pack_status` —— 查看缓存、缺口和上次构建结果。

## Web UI

插件在 Web 端的 **设置 → Minecraft 翻译** 里注册了一个页面：输入实例目录，点击“扫描进度”“翻译一批”“构建完整 ZIP”。页面调用 Host 的 `/mc-modpack-translator/*` 接口，与 Agent 工具共用同一套扫描/翻译/构建逻辑。

## 典型用法

```text
mc_pack_scan   { "modpackDir": "D:\\PCL\\.minecraft\\versions\\Linggango" }
mc_pack_translate { "modpackDir": "...", "maxStrings": 300 }
mc_pack_translate { "modpackDir": "...", "maxStrings": 300 }
mc_pack_build  { "modpackDir": "...", "outDir": "D:\\out", "zip": true }
```

`modpackDir` 可以是游戏实例目录（内含 `config/`、`kubejs/`），也可以是 CurseForge 整合包解压后的根目录（内含 `overrides/`）。插件会自动定位 overrides 根。

## 占位符与格式保护

翻译前会把 `§a`/`&a` 颜色码、`%s`/`%1$s`、`{...}`、`<tag>`、`\n` 替换成不会被机器翻译破坏的标记，翻译后逐个还原并校验数量；数量不一致的译文会被拒绝，不会写进结果。

## 说明

- 插件不修改源整合包：所有产物写到 `outDir`（默认在工作目录下的 `out`）。
- `LGQ1:` 任务加密按整合包自带算法重新加密，密钥与算法只用于本地读写。
- CFPA 社区汉化是可选的；启用时会在输出目录保留 `CFPA-LICENSE.txt`，其许可为 CC BY-NC-SA 4.0。
- `mods` 通道会选择性读取 jar 中的语言/数据文件，不会把整个 jar 读入内存；`vaultpatcher`/`vphardcoded` 生成的补丁需要实例安装 VaultPatcher 模组。
- `vphardcoded` 会按 UI 相关类名（screen/gui/tooltip/menu/client/render 等）抽取 class 常量池字符串并生成 `auto-*.json` 模块；`tooltips` 会生成使用 KubeJS `event.addAdvancedToAll` 的全局 tooltip 兜底脚本。
- 参考实现采用了 BBSMC 的整套流程：VaultPatcher 处理 class 硬编码、KubeJS 处理 tooltip、`kubejs/data` 处理 advancement/recipe 硬编码。本插件对应支持了 `vaultpatcher`、`vphardcoded`、`tooltips`、`kubejsui`、`mods` 和 `configjson` 通道。
