#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""监测上游 verify_and_pick.py 是否更新：
- 未变化：保留并使用仓库内的基线副本 scripts/verify_and_pick.py；
- 有变化：下载上游最新脚本，做语法与接口校验后更新到本地基线副本与 upstream-sync.json。
"""
import ast, hashlib, json, os, sys, time, urllib.request

REPO_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SCRIPTS_DIR = os.path.join(REPO_DIR, "scripts")
BASELINE_PATH = os.path.join(SCRIPTS_DIR, "verify_and_pick.py")
STATE_PATH = os.path.join(SCRIPTS_DIR, "upstream-sync.json")
UPSTREAM_REPO = "qianxuntudou-ops/MyTVB-live-sources"
UPSTREAM_FILE = "scripts/verify_and_pick.py"


def http_get(url: str, token: str = "", timeout: int = 30) -> bytes:
    headers = {"User-Agent": "onetv-source-sync/1.0"}
    if token and "api.github.com" in url:
        headers["Authorization"] = f"Bearer {token}"
        headers["Accept"] = "application/vnd.github+json"
    req = urllib.request.Request(url, headers=headers)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read()


def valid_script(text: str) -> bool:
    try:
        ast.parse(text)
    except Exception:
        return False
    return "def main(" in text and "SOURCES" in text and "def pick_lines(" in text


def main():
    token = os.environ.get("GITHUB_TOKEN", "").strip()
    api_url = f"https://api.github.com/repos/{UPSTREAM_REPO}/commits?path={UPSTREAM_FILE}&per_page=1"
    commits = json.loads(http_get(api_url, token=token).decode("utf-8"))
    latest_sha = commits[0]["sha"]
    latest_commit_date = commits[0].get("commit", {}).get("committer", {}).get("date", "")
    raw_url = f"https://raw.githubusercontent.com/{UPSTREAM_REPO}/{latest_sha}/{UPSTREAM_FILE}"
    latest_bytes = http_get(raw_url, token=token)
    latest_text = latest_bytes.decode("utf-8")
    latest_sha256 = hashlib.sha256(latest_bytes).hexdigest()

    state = {}
    if os.path.isfile(STATE_PATH):
        try:
            state = json.load(open(STATE_PATH, encoding="utf-8"))
        except Exception:
            state = {}

    state_commit = state.get("upstream_commit", "")
    state_file_sha256 = ""
    if os.path.isfile(BASELINE_PATH):
        state_file_sha256 = hashlib.sha256(open(BASELINE_PATH, "rb").read()).hexdigest()
    expected_sha256 = state.get("script_sha256", state_file_sha256)

    # 上游 commit 未变 且 本地基线文件未被改动 => 用本地基线副本（即使他仓库转私有，只要已有基线也能跑）
    if state_commit == latest_sha and state_file_sha256 == expected_sha256 and os.path.isfile(BASELINE_PATH):
        print(f"[sync] 上游脚本未变化（upstream commit={latest_sha[:10]}），使用仓库基线脚本副本运行")
        return 0

    # 若只是本地基线被误改但上游没变，也用上游刚拉取的文件校正本地基线
    if not valid_script(latest_text):
        raise RuntimeError("下载到的最新上游脚本未通过语法/接口校验，拒绝覆盖基线！继续使用旧基线")
    with open(BASELINE_PATH, "w", encoding="utf-8", newline="\n") as f:
        f.write(latest_text)
    new_state = {
        "upstream_repo": f"{UPSTREAM_REPO}/{UPSTREAM_FILE}",
        "upstream_commit": latest_sha,
        "upstream_commit_date": latest_commit_date,
        "script_sha256": latest_sha256,
        "last_sync_utc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
    }
    with open(STATE_PATH, "w", encoding="utf-8", newline="\n") as f:
        json.dump(new_state, f, ensure_ascii=False, indent=2)
    reason = "首次同步或上游有更新" if state_commit != latest_sha else "基线文件校正"
    print(f"[sync] {reason}：已同步上游最新 verify_and_pick.py（commit={latest_sha[:10]}, sha256={latest_sha256[:12]}...）到仓库基线副本")
    return 0


if __name__ == "__main__":
    sys.exit(main())
