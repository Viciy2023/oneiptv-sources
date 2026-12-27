#!/usr/bin/env python3
"""从 fanmingming/live 精选同步电视频道台标到 Cloudflare R2 `logos/` 前缀。

来源与许可说明：
- 台标来源：https://github.com/fanmingming/live （目录 `tv/`，许可证 GPL-3.0，仓库声明永久免费、完整开源）。
- 本脚本按 `scripts/logo_manifest.json` 精选镜像，仅做 PUT 覆盖/新增，绝不 DELETE 任何已有 R2 对象；
  同时在 `logos/index.json` 记录 source="fanmingming/live" 以注明出处。
- 台标图案商标权归各电视台/频道所有，镜像仅供电视频道识别与播放列表展示使用。

R2 上传方式与仓库 EPG 工作流一致：Cloudflare REST API（无需 boto3，仅用 Python 标准库），
环境变量读取 R2_ACCOUNT_ID、R2_API_TOKEN、R2_BUCKET（默认 oneiptvapk）。
"""
import argparse
import concurrent.futures
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

PNG_MAGIC = b"\x89PNG\r\n\x1a\n"
SOURCE_REPO = "fanmingming/live"
RAW_BASES = [
    "https://raw.githubusercontent.com/fanmingming/live/main/tv/",
    "https://cdn.jsdelivr.net/gh/fanmingming/live@main/tv/",
]
UA = "OneIPTV-Logo-Sync/1.0 (+https://github.com/Viciy2023/oneiptv-sources; source: fanmingming/live)"
PUBLIC_BASE = "https://oneiptvapk.alibabagroup.de5.net"


def download_png(remote_name: str, retries: int = 3) -> bytes:
    last_err = None
    quoted = urllib.parse.quote(remote_name)
    for attempt in range(retries):
        base = RAW_BASES[min(attempt, len(RAW_BASES) - 1)]
        url = base + quoted
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA})
            with urllib.request.urlopen(req, timeout=30) as resp:
                data = resp.read()
            if not data.startswith(PNG_MAGIC):
                raise ValueError(f"not a PNG (magic={data[:8]!r}, size={len(data)})")
            if len(data) <= 500:
                raise ValueError(f"PNG too small: {len(data)} bytes")
            return data
        except Exception as e:  # noqa: BLE001
            last_err = f"{url} -> {type(e).__name__}: {e}"
            time.sleep(1.5 * (attempt + 1))
    raise RuntimeError(f"download failed after {retries} attempts: {last_err}")


def upload_r2(object_key: str, data: bytes, content_type: str, cache_control: str) -> None:
    account_id = os.environ.get("R2_ACCOUNT_ID", "").strip()
    api_token = os.environ.get("R2_API_TOKEN", "").strip()
    bucket = os.environ.get("R2_BUCKET", "").strip() or "oneiptvapk"
    if not account_id or not api_token:
        raise RuntimeError("Missing R2_ACCOUNT_ID or R2_API_TOKEN env")

    endpoint = (
        f"https://api.cloudflare.com/client/v4/accounts/{urllib.parse.quote(account_id)}"
        f"/r2/buckets/{urllib.parse.quote(bucket)}/objects/"
        + urllib.parse.quote(object_key, safe="/")
    )
    last_err = None
    for attempt in range(3):
        try:
            req = urllib.request.Request(
                endpoint,
                data=data,
                method="PUT",
                headers={
                    "Authorization": f"Bearer {api_token}",
                    "Content-Type": content_type,
                    "Cache-Control": cache_control,
                    "User-Agent": UA,
                },
            )
            with urllib.request.urlopen(req, timeout=60) as resp:
                body = resp.read().decode("utf-8", "replace")
            info = json.loads(body)
            if info.get("success") is not True:
                raise RuntimeError(f"R2 API success!=True: {body[:300]}")
            return
        except urllib.error.HTTPError as e:
            detail = e.read().decode("utf-8", "replace")[:300]
            last_err = f"HTTP {e.code}: {detail}"
            # 4xx（除 429 限流外）重试无意义，直接报错
            if 400 <= e.code < 500 and e.code != 429:
                break
            time.sleep(2 * (attempt + 1))
        except Exception as e:  # noqa: BLE001
            last_err = f"{type(e).__name__}: {e}"
            time.sleep(2 * (attempt + 1))
    raise RuntimeError(f"R2 upload failed for {object_key}: {last_err}")


def process_one(item: dict) -> tuple:
    target_name = item["targetName"]
    remote_name = item["remoteName"]
    png = download_png(remote_name, retries=3)
    upload_r2(f"logos/{target_name}", png, "image/png", "public, max-age=86400")
    return item, len(png)


def main() -> int:
    ap = argparse.ArgumentParser(description="Sync curated TV logos from fanmingming/live to R2 logos/")
    ap.add_argument("--manifest", default=str(Path(__file__).resolve().parent / "logo_manifest.json"))
    ap.add_argument("--min-ratio", type=float, default=0.8, help="Minimum success ratio required (default 0.8)")
    ap.add_argument("--workers", type=int, default=8)
    args = ap.parse_args()

    manifest = json.loads(Path(args.manifest).read_text(encoding="utf-8"))
    total = len(manifest)
    if total == 0:
        print("Manifest is empty, aborting.")
        return 1

    ok, failed = [], []
    with concurrent.futures.ThreadPoolExecutor(max_workers=args.workers) as pool:
        futures = {pool.submit(process_one, item): item for item in manifest}
        for fut in concurrent.futures.as_completed(futures):
            item = futures[fut]
            try:
                _, size = fut.result()
                ok.append(item)
                print(f"[OK] {item['remoteName']} -> logos/{item['targetName']} ({size} B)")
            except Exception as e:  # noqa: BLE001
                failed.append((item, str(e)))
                print(f"[FAIL] {item['remoteName']} -> {item['targetName']}: {e}", file=sys.stderr)

    ratio = len(ok) / total
    print(f"\nSummary: total={total}, succeeded={len(ok)}, failed={len(failed)}, ratio={ratio:.2%}")

    # 成功率不足阈值时不更新 index.json、以非零码退出；已上传对象保留，绝不清空/删除。
    if ratio < args.min_ratio:
        print(f"Success ratio {ratio:.2%} < {args.min_ratio:.0%}; abort without touching logos/index.json.", file=sys.stderr)
        return 1

    logos_map = {}
    for item in sorted(ok, key=lambda x: x["key"]):
        rel = f"logos/{item['targetName']}"
        logos_map[item["key"]] = rel
        lower = item["key"].lower()
        if lower != item["key"] and lower not in logos_map:
            logos_map[lower] = rel

    index = {
        "updatedAt": datetime.now(timezone.utc).isoformat(),
        "source": SOURCE_REPO,
        "sourceUrl": "https://github.com/fanmingming/live",
        "license": "GPL-3.0 (icons trademarks belong to respective broadcasters)",
        "publicBase": PUBLIC_BASE,
        "count": len(ok),
        "manifestCount": total,
        "logos": logos_map,
    }
    index_bytes = json.dumps(index, ensure_ascii=False, indent=2).encode("utf-8")
    upload_r2("logos/index.json", index_bytes, "application/json; charset=utf-8", "public, max-age=3600")
    print(f"[OK] Uploaded logos/index.json ({len(logos_map)} lookup keys, {len(ok)} logo files)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
