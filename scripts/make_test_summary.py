#!/usr/bin/env python3
# -*- coding: utf-8 -*-
import json, os

r = json.load(open('output/report.json', encoding='utf-8'))
summary = (
    "# ONETV GitHub Actions 试跑结果汇总\n\n"
    f"- 生成时间：{r.get('generated_at')}\n"
    f"- 入选频道数：**{r.get('channels_kept')}** 个台，线路总数 **{r.get('entries_total')}** 条\n"
    f"- 双线路统计：`{r.get('line_stats')}`\n"
    f"- 分辨率分布：`{r.get('res_distribution')}`\n"
    f"- 探测统计：总探测 {r.get('probe_total')} 次，失败 {r.get('probe_failed')}，带宽慢 {r.get('probe_slow_bandwidth')}，低清 {r.get('probe_lowres_real')}\n\n"
    "## 文件\n- `channels.m3u8`：试跑生成的 M3U 清单\n- `report.json`：完整探测报告\n"
)
open('test-output/SUMMARY.md', 'w', encoding='utf-8', newline='\n').write(summary)
print(summary)
