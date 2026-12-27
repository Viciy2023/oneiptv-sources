#!/usr/bin/env python3
"""合并整理公开 EPG 源并输出规范 XMLTV（kuke31 广度/7天回看 + suzukua 未来多天预告）。

- 仅使用 Python 标准库；
- 时间基准取自上游 HTTP 响应头 Date（UTC），不信任运行器之外的本地时钟；
- 质量门禁未通过时退出码非 0，不写出产物，保证线上旧节目单不被坏数据覆盖。
"""
import argparse
import email.utils
import gzip
import hashlib
import io
import json
import re
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path
from xml.etree import ElementTree as ET
from xml.sax.saxutils import escape as xml_escape

BJ = timezone(timedelta(hours=8))
UA = "OneIPTV-EPG-Sync/1.0 (+https://github.com/Viciy2023/oneiptv-sources)"

SOURCES = [
    {
        "name": "kuke31",
        "urls": [
            "https://raw.githubusercontent.com/kuke31/xmlgz/main/all.xml.gz",
            "https://cdn.jsdelivr.net/gh/kuke31/xmlgz@main/all.xml.gz",
        ],
        "required": False,
    },
    {
        "name": "suzukua",
        "urls": [
            "https://raw.githubusercontent.com/suzukua/epg/hidden/t.xml.gz",
            "https://cdn.jsdelivr.net/gh/suzukua/epg@hidden/t.xml.gz",
        ],
        "required": False,
    },
]

# 央视/卫视/常见城市台别名补充（左为源里可能出现的原始写法，统一映射到右方规范名）
EXTRA_ALIAS = {
    "中国教育1": "中国教育电视台1", "中国教育1综合": "中国教育电视台1", "CETV1": "中国教育电视台1",
    "中国教育2": "中国教育电视台2", "CETV2": "中国教育电视台2",
}


def norm_canonical(raw: str) -> str:
    s = (raw or "").strip()
    if not s:
        return ""
    clean = re.sub(r"\[[^\]]*\]", "", s).strip()
    compact = re.sub(r"\s+", "", clean).replace("＋", "+").replace("-", "").upper()
    m = re.match(r"^CCTV(4K|8K)", compact)
    if m:
        return "CCTV" + m.group(1)
    if compact.startswith("CCTV5+") or compact.startswith("CCTV5PLUS"):
        return "CCTV5+"
    m2 = re.match(r"^CCTV(\d{1,2})", compact)
    if m2 and 1 <= int(m2.group(1)) <= 17:
        return f"CCTV{int(m2.group(1))}"
    if compact.startswith("CGTN"):
        if "DOC" in compact or "纪录" in compact or "记录" in compact:
            return "CGTN纪录"
        if "FRAN" in compact or "法语" in compact:
            return "CGTN法语"
        if "RUS" in compact or "俄语" in compact:
            return "CGTN俄语"
        if "ESP" in compact or "西语" in compact or "西班牙" in compact:
            return "CGTN西语"
        if "ARA" in compact or "阿语" in compact or "阿拉伯" in compact:
            return "CGTN阿语"
        return "CGTN"
    sat = re.sub(r"(超高清|高清|超清)+$", "", re.sub(r"\s+", "", clean))
    if "卫视" in sat:
        return {
            "上海卫视": "东方卫视", "上海东方卫视": "东方卫视",
            "福建卫视": "东南卫视", "福建东南卫视": "东南卫视",
        }.get(sat, sat)
    out = re.sub(r"\s+", "", clean)
    return EXTRA_ALIAS.get(out, out)


def fetch_first_ok(urls):
    last_err = None
    for url in urls:
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA, "Cache-Control": "no-cache"})
            with urllib.request.urlopen(req, timeout=35) as resp:
                data = resp.read()
                dhdr = resp.headers.get("Date")
                if len(data) > 10000 and data[:2] == b"\x1f\x8b":
                    try:
                        dec = gzip.decompress(data)
                    except Exception as e:
                        last_err = f"{url} gzip error {e}"
                        continue
                    now_utc = email.utils.parsedate_to_datetime(dhdr).astimezone(timezone.utc) if dhdr else datetime.now(timezone.utc)
                    return dec, url, now_utc
                last_err = f"{url} unexpected size/magic {len(data)}"
        except Exception as e:
            last_err = f"{url} -> {type(e).__name__}: {e}"
    raise RuntimeError(f"All URLs failed for source: {last_err}")


def parse_dt(s: str):
    try:
        s = (s or "").strip()
        if len(s) < 14:
            return None
        dt = datetime.strptime(s[:14], "%Y%m%d%H%M%S")
        tz = BJ
        m = re.search(r"([+-]\d{4})", s[14:])
        if m:
            sign = 1 if m.group(1)[0] == "+" else -1
            tz = timezone(sign * timedelta(hours=int(m.group(1)[1:3]), minutes=int(m.group(1)[3:5])))
        elif s[14:].strip() == "Z":
            tz = timezone.utc
        return dt.replace(tzinfo=tz).astimezone(timezone.utc)
    except Exception:
        return None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out-dir", default=str(Path(__file__).resolve().parent.parent / "epg"))
    args = ap.parse_args()
    here = Path(__file__).resolve().parent
    known = set(json.loads((here / "epg_known_channels.json").read_text(encoding="utf-8")))
    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    loaded = []
    now_utc = None
    for src in SOURCES:
        try:
            xml_bytes, used_url, hdr_now = fetch_first_ok(src["urls"])
            if now_utc is None:
                now_utc = hdr_now
            loaded.append((src["name"], xml_bytes, used_url))
            print(f"[OK] {src['name']} loaded from {used_url} bytes={len(xml_bytes)}")
        except Exception as e:
            print(f"[WARN] {src['name']} unavailable, continue with remaining sources: {e}")

    if not loaded:
        raise SystemExit("Both EPG sources failed to download; abort without touching existing EPG outputs.")

    now_utc = now_utc or datetime.now(timezone.utc)
    bj_now = now_utc.astimezone(BJ)
    bj_today0 = bj_now.replace(hour=0, minute=0, second=0, microsecond=0)
    bj_tmr0 = bj_today0 + timedelta(days=1)
    win_start = bj_today0.astimezone(timezone.utc)
    win_end = (bj_today0 + timedelta(days=4)).astimezone(timezone.utc)
    now_ms = int(now_utc.timestamp() * 1000)
    print(f"Time base UTC={now_utc.isoformat()} Beijing={bj_now.isoformat()}; window Beijing today 00:00 -> +4d")

    merged = {}
    source_stats = []
    for src_name, xml_bytes, used_url in loaded:
        ch_local = {}
        p_seen = 0
        p_kept = 0
        for _ev, el in ET.iterparse(io.BytesIO(xml_bytes), events=("end",)):
            if el.tag == "channel":
                cid = el.attrib.get("id", "")
                dns = [d.text or "" for d in el.findall("display-name")]
                canon = ""
                for d in dns + [cid]:
                    c = norm_canonical(d)
                    if c in known:
                        canon = c
                        break
                if not canon and dns:
                    canon = norm_canonical(dns[0])
                ch_local[cid] = canon
                el.clear()
            elif el.tag == "programme":
                p_seen += 1
                cid = el.attrib.get("channel", "")
                canon = ch_local.get(cid, "")
                t0 = parse_dt(el.attrib.get("start", ""))
                t1 = parse_dt(el.attrib.get("stop", ""))
                titles = el.findall("title")
                title = (titles[0].text or "").strip() if titles and titles[0].text else ""
                desc_el = el.find("desc")
                desc = (desc_el.text or "").strip() if desc_el is not None and desc_el.text else ""
                if canon and title and t0 and t1 and t1 > t0 and win_start <= t0 < win_end and canon in known:
                    p_kept += 1
                    key = (canon, int(t0.timestamp() * 1000))
                    # 今天及之前优先 kuke31；明天起优先 suzukua 的多天预告
                    if t0 >= bj_tmr0.astimezone(timezone.utc):
                        prio = 1 if src_name == "suzukua" else 2
                    else:
                        prio = 1 if src_name == "kuke31" else 2
                    old = merged.get(key)
                    if old is None or prio < old[2]:
                        merged[key] = (title, desc[:300], prio, int(t1.timestamp() * 1000))
                el.clear()
        source_stats.append({"name": src_name, "url": used_url, "programmesSeen": p_seen, "programmesKeptWindow": p_kept})
        print(f"source {src_name}: seen={p_seen}, keptWindow={p_kept}")

    by_ch = {}
    for (canon, st_ms), (title, desc, prio, stop_ms) in merged.items():
        by_ch.setdefault(canon, []).append((st_ms, stop_ms, title, desc))

    cban_order = [f"CCTV{i}" for i in range(1, 18)] + ["CCTV5+", "CCTV4K", "CCTV8K", "CGTN"]
    def ch_sort_key(c):
        if c in cban_order:
            return (0, cban_order.index(c), c)
        if "卫视" in c:
            return (1, 0, c)
        return (2, 0, c)

    ch_sorted = sorted(by_ch.keys(), key=ch_sort_key)
    total_p = sum(len(by_ch[c]) for c in ch_sorted)
    now_active = sum(1 for c in ch_sorted if any(st <= now_ms < stop for st, stop, _, _ in by_ch[c]))

    # 严格质量门禁（不通过绝不写产物）
    if len(ch_sorted) < 100 or total_p < 5000 or now_active < 60:
        raise SystemExit(f"Quality gate failed: channels={len(ch_sorted)} (<100) or total_p={total_p} (<5000) or now_active={now_active} (<60)")

    fmt = "%Y%m%d%H%M%S +0800"
    out = io.StringIO()
    out.write('<?xml version="1.0" encoding="UTF-8"?>\n')
    out.write('<!DOCTYPE tv SYSTEM "xmltv.dtd">\n')
    out.write('<tv generator-info-name="OneIPTV-EPG-Sync (merged from kuke31/xmlgz + suzukua/epg)">\n')
    for c in ch_sorted:
        out.write(f'  <channel id="{xml_escape(c)}"><display-name>{xml_escape(c)}</display-name></channel>\n')
    for c in ch_sorted:
        for st_ms, stop_ms, title, desc in sorted(by_ch[c], key=lambda x: x[0]):
            s0 = datetime.fromtimestamp(st_ms / 1000, tz=BJ).strftime(fmt)
            s1 = datetime.fromtimestamp(stop_ms / 1000, tz=BJ).strftime(fmt)
            out.write(f'  <programme start="{s0}" stop="{s1}" channel="{xml_escape(c)}"><title>{xml_escape(title)}</title>')
            if desc:
                out.write(f'<desc>{xml_escape(desc)}</desc>')
            out.write('</programme>\n')
    out.write('</tv>\n')

    xml_bytes_out = out.getvalue().encode("utf-8")
    # 用 XML 解析器回读校验产物完整性
    back_count = sum(1 for _e, el in ET.iterparse(io.BytesIO(xml_bytes_out), events=("end",)) if el.tag == "programme")
    if back_count != total_p:
        raise SystemExit(f"Roundtrip XML parse mismatch {back_count} != {total_p}")

    gz_bytes = gzip.compress(xml_bytes_out, compresslevel=6, mtime=0)
    (out_dir / "epg.xml").write_bytes(xml_bytes_out)
    (out_dir / "epg.xml.gz").write_bytes(gz_bytes)

    public_urls = [
        "https://oneiptvapk.alibabagroup.de5.net/epg.xml.gz",
        "https://oneiptvapk.alibabagroup.de5.net/epg.xml",
        "https://cdn.jsdelivr.net/gh/Viciy2023/oneiptv-sources@main/epg/epg.xml.gz",
        "https://github.com/Viciy2023/oneiptv-sources/releases/latest/download/epg.xml.gz",
    ]
    meta = {
        "generatedAtUtc": now_utc.isoformat(),
        "generatedAtBeijing": bj_now.isoformat(timespec="seconds"),
        "channelCount": len(ch_sorted),
        "programmeCount": total_p,
        "nowPlayingChannelCount": now_active,
        "gzBytes": len(gz_bytes),
        "xmlBytes": len(xml_bytes_out),
        "gzSha256": hashlib.sha256(gz_bytes).hexdigest(),
        "xmlSha256": hashlib.sha256(xml_bytes_out).hexdigest(),
        "windowBeijingStart": bj_today0.isoformat(),
        "windowBeijingEnd": (bj_today0 + timedelta(days=4)).isoformat(),
        "sources": source_stats,
        "urls": public_urls,
        "attribution": "合并整理自公开项目 kuke31/xmlgz 与 suzukua/epg（原始节目数据版权归各节目提供方）",
    }
    (out_dir / "epg-meta.json").write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"[DONE] channels={len(ch_sorted)} programmes={total_p} nowPlaying={now_active} gzBytes={len(gz_bytes)} sha256={meta['gzSha256'][:16]}...")


if __name__ == "__main__":
    main()
