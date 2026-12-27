# 精选台标 R2 镜像（`logos/`）

- **来源**：[`fanmingming/live`](https://github.com/fanmingming/live) `tv/` 目录（仓库许可证 GPL-3.0，作者声明“永久免费、完整开源”；台标商标权归各电视台/频道所有，本镜像仅用于频道识别展示，再分发时请保留来源注明 `fanmingming/live`）。
- **运行方式**：`scripts/sync_logos.py`（仅 Python 标准库，上传方式与 EPG 工作流一致走 Cloudflare R2 REST API，Secrets 使用 `R2_ACCOUNT_ID` / `R2_API_TOKEN` / `R2_BUCKET`）。
- **安全边界**：只 PUT `logos/<targetName>` 与 `logos/index.json`，从不 DELETE 任何对象；清单成功率低于 80% 时非零退出且不更新 `index.json`。
- **Workflow**：`.github/workflows/logo-sync.yml`（每周 UTC 周六 20:30 / 北京时间周日 04:30 + 手动触发，`permissions: contents: read`）。

## URL 与文件名规则

R2 公网前缀：`https://oneiptvapk.alibabagroup.de5.net/`

- 对象 URL：`https://oneiptvapk.alibabagroup.de5.net/logos/<URL编码后的 targetName>`（如 `CCTV4K.png` → `.../logos/CCTV4K.png`，`湖南卫视.png` → `.../logos/%E6%B9%96%E5%8D%97%E5%8D%AB%E8%A7%86.png`）。
- `CCTV5+` 同时上传两个目标名：`CCTV5plus.png`（App 推荐，URL 安全无需转义）与 `CCTV5+.png`（兼容直链）。`CCTV4` 与 `CCTV4K` 严格各自独立，绝不互相回退顶替。
- `CGTN纪录` 额外提供兼容别名 `CGTNDoc.png`；`CETV1`..`CETV4` 额外提供 `中国教育1台.png`..`中国教育4台.png` 别名。
- `logos/index.json` 中 `logos` 字段给出 `频道键 → "logos/<targetName>"` 的完整映射（含小写别名），App 端可优先用精确文件名规则、或直接查该索引。

## 清单格式（`scripts/logo_manifest.json`）

JSON 对象数组，每项字段：
- `key`：`index.json` 中的规范查找键（如 `CCTV4K`、`CCTV5plus`、`湖南卫视`）；
- `remoteName`：源仓库 `tv/` 下的原始文件名（如 `CCTV5+.png`）；
- `targetName`：上传到 R2 `logos/` 下的目标文件名（如 `CCTV5plus.png`）。
