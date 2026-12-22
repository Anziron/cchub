"""cchub-usage 的单元测试：python3 -m unittest 即可运行。"""
import importlib.util
import json
import os
import shutil
import tempfile
import unittest

_spec = importlib.util.spec_from_file_location(
    "cchub_usage", os.path.join(os.path.dirname(os.path.abspath(__file__)), "cchub-usage.py"))
cu = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(cu)


# 官方价目页（https://platform.claude.com/docs/en/about-claude/pricing.md）的原文节选，2026-12-22。
PRICE_PAGE = """\
## Model pricing

| Model | Base input tokens | 5m cache writes | 1h cache writes | Cache hits and refreshes | Output tokens |
| :---- | :---- | :---- | :---- | :---- | :---- |
| Claude Fable 5.2 | $8 / MTok | $10 / MTok | $16 / MTok | $0.20 / MTok<sup>1</sup> | $40 / MTok |
| Claude Mythos 5.2 ([limited availability](https://support.claude.com/articles/14604842)) | $8 / MTok | $10 / MTok | $16 / MTok | $0.20 / MTok<sup>1</sup> | $40 / MTok |
| Claude Opus 5.6 | $4 / MTok | $5 / MTok | $8 / MTok | $0.20 / MTok<sup>2</sup> | $20 / MTok |
| Claude Opus 5.5 | $4 / MTok | $5 / MTok | $8 / MTok | $0.20 / MTok<sup>2</sup> | $20 / MTok |
| Claude Opus 4.1 ([retired, except on Claude Models on Google Cloud (Google managed) and Bedrock](https://platform.claude.com/docs/en/about-claude/model-deprecations)) | $15 / MTok | $18.75 / MTok | $30 / MTok | $1.50 / MTok | $75 / MTok |
| Claude Sonnet 5 | $2 / MTok<sup>3</sup> | $2.50 / MTok | $4 / MTok | $0.20 / MTok | $10 / MTok<sup>3</sup> |
| Claude Haiku 5.5 (for prompts up to 100,000 tokens) | $0.10 / MTok | $0.125 / MTok | $0.20 / MTok | $0.01 / MTok | $0.50 / MTok |
| Claude Haiku 5.5 (for prompts over 100,000 tokens) | $0.50 / MTok | $0.625 / MTok | $1 / MTok | $0.05 / MTok | $2.50 / MTok |

### Batch processing

| Model | Batch input | Batch output |
| :---- | :---- | :---- |
| Claude Opus 5.6 | $2 / MTok | $10 / MTok |
"""


def line(mid, ts="2026-11-10T08:00:00.000Z", model="claude-opus-5-5", cwd="/p", usage=None, **extra):
    if usage is None:
        usage = {"input_tokens": 1, "output_tokens": 10,
                 "cache_creation_input_tokens": 100, "cache_read_input_tokens": 1000}
    obj = {"type": "assistant", "timestamp": ts, "cwd": cwd, "sessionId": "s",
           "message": {"id": mid, "model": model, "usage": usage}}
    obj.update(extra)
    return json.dumps(obj) + "\n"


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.root = os.path.join(self.tmp, "projects")
        os.makedirs(os.path.join(self.root, "proj"))
        self.cache = os.path.join(self.tmp, "cache", "c.json")
        self.price_url = ""  # 默认不取价格；测试不联网

    def tearDown(self):
        shutil.rmtree(self.tmp)

    def path(self, *parts):
        p = os.path.join(self.root, "proj", *parts)
        os.makedirs(os.path.dirname(p), exist_ok=True)
        return p

    def write(self, p, text, mode="w"):
        with open(p, mode) as f:
            f.write(text)

    def run_tool(self, tz=0):
        import contextlib
        import io
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            cu.main(["--root", self.root, "--cache", self.cache, "--tz", str(tz), "--price-url", self.price_url])
        out = buf.getvalue()
        self.assertEqual(out.count("\n"), 1)
        return json.loads(out)


class PriceTest(Base):
    def setUp(self):
        super().setUp()
        self.page = os.path.join(self.tmp, "pricing.md")
        self.price_url = "file://" + self.page
        self.write(self.page, PRICE_PAGE)
        self.write(self.path("a.jsonl"), line("m1", model="claude-opus-5-6"))
        self.now = 1_800_000_000
        self.addCleanup(setattr, cu.time, "time", cu.time.time)
        cu.time.time = lambda: self.now

    def opus(self, hours=0):
        """过 `hours` 小时再打开一次，返回 Opus 5.6 的输入价。"""
        import contextlib
        import io
        self.now += hours * 3600
        with contextlib.redirect_stderr(io.StringIO()):
            return self.run_tool().get("prices", {}).get("claude-opus-5-6", [None])[0]

    def test_prices_from_the_official_page(self):
        # 每百万 token 的美元价：[输入, 输出, 1 小时缓存写入, 缓存读取]，顺序和用量的四项一致。
        r = self.run_tool()
        self.assertEqual(r["prices"], {
            "claude-fable-5-2": [8, 40, 16, 0.2],
            "claude-mythos-5-2": [8, 40, 16, 0.2],
            "claude-opus-5-6": [4, 20, 8, 0.2],
            "claude-opus-5-5": [4, 20, 8, 0.2],
            "claude-opus-4-1": [15, 75, 30, 1.5],
            "claude-sonnet-5": [2, 10, 4, 0.2],
            "claude-haiku-5-5": [0.1, 0.5, 0.2, 0.01],  # 分档的取第一档（10 万 token 以内）
        })
        self.assertEqual(r["pricesAt"], self.now)

    def test_page_is_read_once_a_day(self):
        self.assertEqual(self.opus(), 4)
        self.write(self.page, PRICE_PAGE.replace("| Claude Opus 5.6 | $4 ", "| Claude Opus 5.6 | $3 "))
        self.assertEqual(self.opus(hours=23), 4)
        self.assertEqual(self.opus(hours=2), 3)

    def test_failure_keeps_last_prices(self):
        self.assertEqual(self.opus(), 4)
        at = self.now
        self.write(self.page, "<html>改版了，没有价目表</html>")
        self.assertEqual(self.opus(hours=25), 4)
        os.unlink(self.page)
        self.assertEqual(self.opus(hours=25), 4)
        self.assertEqual(self.run_tool()["pricesAt"], at)

    def test_failure_does_not_break_stats_and_retries_after_an_hour(self):
        os.unlink(self.page)
        self.assertIsNone(self.opus())
        self.assertEqual(self.run_tool()["days"][0]["messages"], 1)
        self.write(self.page, PRICE_PAGE)
        self.assertIsNone(self.opus(hours=0.5))
        self.assertEqual(self.opus(hours=1), 4)

    def test_new_model_without_price_is_looked_up_within_an_hour(self):
        # 新模型上线那天，价目页可能比模型晚更新：用到了没价格的模型就不等满一天。
        self.write(self.page, "\n".join(x for x in PRICE_PAGE.splitlines() if "Opus 5.6" not in x))
        self.assertIsNone(self.opus())
        self.write(self.page, PRICE_PAGE)
        self.assertIsNone(self.opus(hours=0.5))
        self.assertEqual(self.opus(hours=1), 4)

    def test_dated_model_id_counts_as_priced(self):
        self.write(self.path("a.jsonl"), line("m1", model="claude-haiku-5-5-20261001"))
        self.assertEqual(self.opus(), 4)
        self.write(self.page, PRICE_PAGE.replace("| Claude Opus 5.6 | $4 ", "| Claude Opus 5.6 | $3 "))
        self.assertEqual(self.opus(hours=2), 4)

    def test_model_dropped_from_the_page_keeps_its_price(self):
        self.assertEqual(self.opus(), 4)
        self.write(self.page, "\n".join(x for x in PRICE_PAGE.splitlines() if "Opus 5.6" not in x))
        self.assertEqual(self.opus(hours=25), 4)


class UsageTest(Base):
    def test_dedup_same_id(self):
        self.write(self.path("a.jsonl"), line("m1") * 3 + line("m2"))
        d = self.run_tool()["days"][0]
        self.assertEqual(d["messages"], 2)
        self.assertEqual(d["input"], 2)
        self.assertEqual(d["cacheRead"], 2000)
        self.assertEqual(d["models"], {"claude-opus-5-5": [2, 20, 200, 2000]})
        self.assertEqual(d["projects"], {"/p": 2})

    def test_project_tokens_by_model(self):
        # 每个项目各模型的四项。桶按文件分，一个会话文件通常只有一个目录，这时是精确的。
        self.write(self.path("a.jsonl"), line("m1", cwd="/a") + line("m2", cwd="/a"))
        self.write(self.path("b.jsonl"), line("m3", cwd="/b", model="claude-sonnet-5-5"))
        d = self.run_tool()["days"][0]
        self.assertEqual(d["projectTokens"], {
            "/a": {"claude-opus-5-5": [2, 20, 200, 2000]},
            "/b": {"claude-sonnet-5-5": [1, 10, 100, 1000]},
        })

    def test_project_tokens_split_when_bucket_has_two_dirs(self):
        # 同一个文件同一小时出现两个目录：按回复数把桶里各模型的 token 分给它们（近似）。
        self.write(self.path("a.jsonl"), line("m1", cwd="/a") + line("m2", cwd="/b") + line("m3", cwd="/b"))
        d = self.run_tool()["days"][0]
        self.assertEqual(d["projectTokens"], {
            "/a": {"claude-opus-5-5": [1, 10, 100, 1000]},
            "/b": {"claude-opus-5-5": [2, 20, 200, 2000]},
        })

    def session(self, folder, *parts):
        """CLI 按会话打开时的目录存记录：目录名是路径里字母数字以外的字符都换成 `-`。"""
        p = os.path.join(self.root, folder, *parts)
        os.makedirs(os.path.dirname(p), exist_ok=True)
        return p

    def test_subfolders_belong_to_the_project_the_session_was_opened_in(self):
        # 会话中途 cd 进子文件夹（含中文名），仍算打开时的项目，不单独冒出一个“项目”。
        self.write(self.session("-mnt-pc-d-demo", "a.jsonl"),
                   line("m1", cwd="/mnt/pc/d/demo") + line("m2", cwd="/mnt/pc/d/demo/方案/v2 新")
                   + line("m3", cwd="/mnt/pc/d/demo/web"))
        d = self.run_tool()["days"][0]
        self.assertEqual(d["projects"], {"/mnt/pc/d/demo": 3})
        self.assertEqual(d["projectTokens"], {"/mnt/pc/d/demo": {"claude-opus-5-5": [3, 30, 300, 3000]}})

    def test_folder_outside_the_project_belongs_to_the_session_project(self):
        # 会话里去改了项目外面的目录；子代理的记录里只有外面的目录，跟着同一个项目的会话走。
        self.write(self.session("-mnt-pc-d-demo", "a.jsonl"),
                   line("m1", cwd="/mnt/pc/d/demo") + line("m2", cwd="/root/config"))
        self.write(self.session("-mnt-pc-d-demo", "a", "subagents", "agent-1.jsonl"), line("m3", cwd="/root/config"))
        self.assertEqual(self.run_tool()["days"][0]["projects"], {"/mnt/pc/d/demo": 3})

    def test_projects_whose_folder_names_collide_stay_apart(self):
        # 两个中文目录换成 `-` 后同名，记录落在同一个文件夹里：各算各的；只有外面目录的认不出是谁的，保留原样。
        self.write(self.session("-d---", "a.jsonl"), line("m1", cwd="/d/文档"))
        self.write(self.session("-d---", "b.jsonl"), line("m2", cwd="/d/方案/子目录") + line("m3", cwd="/d/方案"))
        self.write(self.session("-d---", "c.jsonl"), line("m4", cwd="/root/config"))
        self.assertEqual(self.run_tool()["days"][0]["projects"], {"/d/文档": 1, "/d/方案": 2, "/root/config": 1})

    def test_deleted_sessions_are_regrouped_too(self):
        p = self.session("-mnt-pc-d-demo", "a.jsonl")
        self.write(p, line("m1", cwd="/mnt/pc/d/demo/web"))
        self.run_tool()
        os.unlink(p)
        self.assertEqual(self.run_tool()["days"][0]["projects"], {"/mnt/pc/d/demo": 1})

    def test_subagent_counts_tokens_not_sessions(self):
        self.write(self.path("a.jsonl"), line("m1"))
        self.write(self.path("a", "subagents", "agent-1.jsonl"), line("m2") + line("m3"))
        d = self.run_tool()["days"][0]
        self.assertEqual(d["messages"], 3)
        self.assertEqual(d["sessions"], 1)
        self.assertEqual(d["output"], 30)

    def test_tz_shifts_day_and_hour(self):
        self.write(self.path("a.jsonl"), line("m1", ts="2026-11-10T23:30:00Z"))
        r0 = self.run_tool(tz=0)["days"]
        self.assertEqual(r0[0]["date"], "2026-11-10")
        self.assertEqual(r0[0]["hours"][23], 1)
        r = self.run_tool(tz=480)
        self.assertEqual(r["tzOffset"], 480)
        self.assertEqual(r["days"][0]["date"], "2026-11-11")
        self.assertEqual(r["days"][0]["hours"][7], 1)
        self.assertEqual(len(r["days"]), 1)

    def test_skip_synthetic_error_no_usage(self):
        text = (line("s1", model="<synthetic>") + line("e1", isApiErrorMessage=True)
                + json.dumps({"type": "assistant", "timestamp": "2026-11-10T08:00:00Z",
                              "message": {"id": "n1", "model": "x"}}) + "\n"
                + json.dumps({"type": "user", "message": "assistant"}) + "\n"
                + line("ok"))
        self.write(self.path("a.jsonl"), text)
        d = self.run_tool()["days"][0]
        self.assertEqual(d["messages"], 1)

    def test_no_cwd_goes_to_empty_string(self):
        obj = json.loads(line("m1"))
        del obj["cwd"]
        self.write(self.path("a.jsonl"), json.dumps(obj) + "\n")
        self.assertEqual(self.run_tool()["days"][0]["projects"], {"": 1})

    def test_incremental_and_partial_line(self):
        p = self.path("a.jsonl")
        self.write(p, line("m1"))
        self.assertEqual(self.run_tool()["days"][0]["messages"], 1)
        # 追加：一条完整 + 半条
        full = line("m2")
        half = line("m3")
        self.write(p, full + half[:20], "a")
        self.assertEqual(self.run_tool()["days"][0]["messages"], 2)
        with open(self.cache) as f:
            ent = list(json.load(f)["files"].values())[0]
        self.assertEqual(ent["offset"], len(line("m1").encode()) + len(full.encode()))
        # 补完半行
        self.write(p, half[20:], "a")
        self.assertEqual(self.run_tool()["days"][0]["messages"], 3)
        # 同一 id 跨增量边界也只算一次
        self.write(p, line("m3"), "a")
        self.assertEqual(self.run_tool()["days"][0]["messages"], 3)

    def test_incremental_reads_only_new_part(self):
        p = self.path("a.jsonl")
        self.write(p, line("m1"))
        self.run_tool()
        calls = []
        orig = cu.scan_lines

        def spy(f, start, state):
            calls.append(start)
            return orig(f, start, state)
        cu.scan_lines = spy
        try:
            self.write(p, line("m2"), "a")
            self.run_tool()
        finally:
            cu.scan_lines = orig
        self.assertEqual(calls, [len(line("m1").encode())])

    def test_truncate_rereads(self):
        p = self.path("a.jsonl")
        self.write(p, line("m1") + line("m2") + line("m3"))
        self.assertEqual(self.run_tool()["days"][0]["messages"], 3)
        self.write(p, line("x1"))
        self.assertEqual(self.run_tool()["days"][0]["messages"], 1)

    def test_same_size_rewrite_rereads(self):
        p = self.path("a.jsonl")
        self.write(p, line("m1", cwd="/aa"))
        self.run_tool()
        self.write(p, line("m1", cwd="/bb"))
        st = os.stat(p)
        os.utime(p, ns=(st.st_atime_ns, st.st_mtime_ns + 5_000_000_000))
        self.assertEqual(self.run_tool()["days"][0]["projects"], {"/bb": 1})

    def test_deleted_file_keeps_history(self):
        # CLI 会清理旧会话记录，删掉的文件的统计要留在缓存里，否则“全部”只剩最近一个月。
        p = self.path("a.jsonl")
        self.write(p, line("m1"))
        self.write(self.path("b.jsonl"), line("m2"))
        self.assertEqual(self.run_tool()["days"][0]["messages"], 2)
        os.unlink(p)
        d = self.run_tool()["days"][0]
        self.assertEqual((d["messages"], d["sessions"]), (2, 2))
        with open(self.cache) as f:
            cache = json.load(f)
        self.assertEqual((len(cache["files"]), len(cache["gone"])), (1, 1))
        # 同名文件又出现时以新文件为准，不重复计算。
        self.write(p, line("m3"))
        self.assertEqual(self.run_tool()["days"][0]["messages"], 2)

    def test_timestamp_with_offset_converted_to_utc(self):
        self.write(self.path("a.jsonl"), line("m1", ts="2026-11-10T08:30:00.000+08:00"))
        d = self.run_tool()["days"][0]
        self.assertEqual((d["date"], d["hours"][0]), ("2026-11-10", 1))

    def test_sessions_count_main_files_per_day(self):
        self.write(self.path("a.jsonl"), line("m1") + line("m2", ts="2026-11-10T09:00:00Z"))
        self.write(self.path("b.jsonl"), line("m3", ts="2026-11-11T09:00:00Z"))
        days = self.run_tool()["days"]
        self.assertEqual([(d["date"], d["sessions"], d["messages"]) for d in days],
                         [("2026-11-10", 1, 2), ("2026-11-11", 1, 1)])

    def test_output_schema(self):
        self.write(self.path("a.jsonl"), line("m1"))
        r = self.run_tool(tz=480)
        self.assertEqual(set(r), {"version", "generatedAt", "tzOffset", "days"})
        self.assertEqual(r["version"], 2)
        self.assertIsInstance(r["generatedAt"], int)
        d = r["days"][0]
        self.assertEqual(set(d), {"date", "messages", "sessions", "input", "output", "cacheWrite",
                                  "cacheRead", "models", "projects", "hours", "hourTokens", "projectTokens"})
        self.assertEqual(len(d["hours"]), 24)
        self.assertEqual(sum(d["hours"]), d["messages"])

    def test_empty_root(self):
        self.assertEqual(self.run_tool()["days"], [])


if __name__ == "__main__":
    unittest.main()
