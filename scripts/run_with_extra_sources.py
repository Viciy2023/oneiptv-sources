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




# ---------- 输出后处理（只合并别名标签与修复 UA 格式，不删除任何线路条目） ----------
ALIAS_NAME_MAP = {
    "CGTN Documentary": "CGTN纪录",
    "CGTN记录": "CGTN纪录",
    "福建海峡卫视": "海峡卫视",
    "旅游卫视": "海南卫视",
    "上海卫视": "东方卫视",
    "CGTN英语": "CGTN",
    "凤凰中文台": "凤凰中文",
    "澳亚卫视台": "澳亚卫视",
}


def postprocess_m3u_file(m3u_path: str) -> dict:
    """对最终 M3U 做两步无损后处理：
    1) 将确定的同义词/别名标签统一为标准名（同名多条线路在客户端自动合并为多线路，不删任何条目）；
    2) 将 #EXTINF 里的 http-user-agent / http-referrer 属性补写为标准 #EXTVLCOPT: 指令行（供 App 解析器读取）。
    """
    with open(m3u_path, "r", encoding="utf-8") as f:
        lines = f.read().splitlines()

    out_lines = []
    renamed = 0
    ua_fixed = 0
    i = 0
    n = len(lines)
    while i < n:
        l = lines[i]
        if l.startswith("#EXTINF"):
            # 查找下一个非注释行（URL 行），其间的行原样保留
            head_block = [l]
            j = i + 1
            extra_opts = []
            while j < n and (not lines[j].strip() or lines[j].startswith("#")):
                if lines[j].startswith("#EXTVLCOPT:"):
                    extra_opts.append(lines[j])
                j += 1
            url_line = lines[j] if j < n else ""

            # 提取 #EXTINF 行内属性中的 http-user-agent / http-referrer
            line0 = head_block[0]
            has_opt_ua = any("http-user-agent=" in x for x in extra_opts)
            for m in re.finditer(r'(http-user-agent|http-referrer)="([^"]+)"', line0):
                k, v = m.group(1), m.group(2)
                if k == "http-user-agent" and has_opt_ua:
                    continue
                opt_line = f"#EXTVLCOPT:{k}={v}"
                if opt_line not in extra_opts:
                    extra_opts.append(opt_line)
                    ua_fixed += 1

            # 别名替换：只替换逗号后的显示名
            def _alias_tvg(mo):
                v = mo.group(1)
                bm = re.match(r"^([^\[]+)(\[.*\])?$", v)
                b = bm.group(1).strip()
                b_new = ALIAS_NAME_MAP.get(b, b)
                return 'tvg-name="' + b_new + (bm.group(2) or "") + '"'
            line0 = re.sub(r'tvg-name="([^"]+)"', _alias_tvg, line0)
            comma_new = line0.rfind(",")
            if comma_new >= 0:
                title_new = line0[comma_new + 1:].strip()
                target_title = ALIAS_NAME_MAP.get(title_new, title_new)
                if target_title != title_new:
                    line0 = line0[:comma_new + 1] + target_title
                    head_block[0] = line0
                    renamed += 1
            else:
                head_block[0] = line0

            out_lines.extend(head_block)
            out_lines.extend(extra_opts)
            if url_line:
                out_lines.append(url_line)
            i = j + 1
        else:
            out_lines.append(l)
            i += 1

    with open(m3u_path, "w", encoding="utf-8", newline="\n") as f:
        f.write("\n".join(out_lines) + "\n")
    return {"renamed_tags": renamed, "ua_opts_added": ua_fixed}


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
    rc_int = rc if isinstance(rc, int) else 0
    m3u_fp = os.path.join(BASE_DIR, "output", "channels.m3u8")
    if rc_int == 0 and os.path.isfile(m3u_fp):
        stats = postprocess_m3u_file(m3u_fp)
        print(f"[postprocess] 后处理完成（仅合并别名标签与补全 UA 指令，不删减条目）: {stats}", flush=True)
    return rc_int


if __name__ == "__main__":
    sys.exit(main())
