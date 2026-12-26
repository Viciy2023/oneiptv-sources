#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""在不修改上游筛选脚本代码的前提下，通过模块包装方式向 SOURCES 追加候选源并支持 #genre# TXT 格式解析。"""
import os
import re
import sys

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(BASE_DIR, "scripts"))

import verify_and_pick as vp  # noqa: E402

DEFAULT_EXTRA_SOURCES = [
    "http://145.239.69.111:20240/live.txt",
    "http://45.192.97.170:6001/txt",
]


def parse_genre_txt(text: str):
    """将「分组,#genre#」TXT 格式解析成与原 parse_plain_m3u8 完全一致的 item 字典结构。"""
    items = []
    cur_group = ""
    for raw_line in text.splitlines():
        s = raw_line.strip()
        if not s or s.startswith("#"):
            continue
        if s.endswith(",#genre#"):
            cur_group = s[: -len(",#genre#")].strip()
            continue
        if "," not in s:
            continue
        name_part, url = s.split(",", 1) if s.count(",") == 1 else (s.rsplit(",", 1)[0], s.rsplit(",", 1)[1])
        name_part = name_part.strip()
        url = url.strip()
        if not url.startswith("http"):
            continue
        channel = vp.norm_channel(name_part)
        name = vp.clean_name(name_part)
        items.append({
            "raw": name_part,
            "name": name,
            "channel": channel,
            "height": 0,
            "verified": True,
            "rt_ms": 9999,
            "ua": None,
            "logo": vp.own_logo_url(name),
            "codec": None,
            "src_group": cur_group,
            "group": "auto",
            "url": url,
        })
    return items


def main():
    # 支持从命令行参数 --extra-sources 或环境变量 EXTRA_SOURCES 覆盖（逗号分隔）
    extra_urls = list(DEFAULT_EXTRA_SOURCES)
    argv = sys.argv[1:]
    if "--extra-sources" in argv:
        idx = argv.index("--extra-sources")
        if idx + 1 < len(argv) and argv[idx + 1].strip():
            extra_urls = [u.strip() for u in argv[idx + 1].split(",") if u.strip()]
    elif os.environ.get("EXTRA_SOURCES", "").strip():
        extra_urls = [u.strip() for u in os.environ["EXTRA_SOURCES"].split(",") if u.strip()]

    existing_urls = {u for u, _, _ in vp.SOURCES}
    added = []
    for u in extra_urls:
        if u not in existing_urls:
            vp.SOURCES.append((u, "auto", "plain"))
            added.append(u)
    print(f"[wrapper] 已注入额外候选源 {len(added)} 个: {added}（上游原有候选源 {len(existing_urls)} 个）", flush=True)

    orig_parse_plain = vp.parse_plain_m3u8

    def smart_parse_plain(text: str, group: str):
        if ",#genre#" in text:
            parsed = parse_genre_txt(text)
            print(f"[wrapper] 解析 TXT 源({group}): {len(parsed)} 条原始条目", flush=True)
            return parsed
        return orig_parse_plain(text, group)

    vp.parse_plain_m3u8 = smart_parse_plain

    # 让 verify_and_pick 的 main 读取到替换后的全局 SOURCES
    rc = vp.main()
    return rc if isinstance(rc, int) else 0


if __name__ == "__main__":
    sys.exit(main())
