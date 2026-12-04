import json
import os
import tempfile
import unittest
from unittest import mock

# Изолируем БД и Firebase fallback от рабочего instance/.
_TEST_DATA_DIR = tempfile.mkdtemp(prefix="fed-ai-tests-")
os.environ["DATA_DIR"] = _TEST_DATA_DIR
# Принудительно используем local fallback, чтобы тесты не затрагивали production Firestore.
os.environ["FIREBASE_KEY_JSON"] = "{}"

import app as app_module
from firebase_db import FirebaseStore


class FakeResponse:
    def __init__(self, status=200, lines=None, headers=None, text=""):
        self.status_code = status
        self._lines = lines or []
        self.headers = headers or {}
        self.text = text
        self.closed = False

    def iter_lines(self, decode_unicode=False):
        for line in self._lines:
            yield line.encode("utf-8") if isinstance(line, str) else line

    def close(self):
        self.closed = True


class ToolParserTests(unittest.TestCase):
    def test_standard_and_malformed_calls(self):
        cases = [
            (
                '[[TOOL]]{"name":"read_file","args":{"path":"app.py"}}[[/TOOL]]',
                {"name": "read_file", "args": {"path": "app.py"}},
            ),
            (
                '<|DSML|invoke name="read_file"><|DSML|parameter name="path">"app.py"'
                '</|DSML|parameter></|DSML|invoke>',
                {"name": "read_file", "args": {"path": "app.py"}},
            ),
            (
                '< | DSML | invoke name="search_code">< | DSML | parameter name="args" string="false">'
                '{"query":"CHAT_MODES","max_results":20}</ | DSML | parameter></ | DSML | invoke>',
                {"name": "search_code", "args": {"query": "CHAT_MODES", "max_results": 20}},
            ),
            (
                '< | DSML | invoke name="search_code">< | DSML | parameter name="query" string="true">'
                'CHAT_MODES</ | DSML | parameter>< | DSML | parameter name="max_results": 30'
                '</ | DSML | parameter></ | DSML | invoke>',
                {"name": "search_code", "args": {"query": "CHAT_MODES", "max_results": 30}},
            ),
            (
                '```xml\n< | DSML | invoke name="read_file">< | DSML | parameter name="path">"app.py"',
                {"name": "read_file", "args": {"path": "app.py"}},
            ),
            (
                '[[TOOL]]{"name":"read_file","args":{"path":"app.py",}}[[/TOOL]]',
                {"name": "read_file", "args": {"path": "app.py"}},
            ),
        ]
        for source, expected in cases:
            with self.subTest(source=source):
                self.assertEqual(app_module.parse_tool_call(source), expected)

    def test_native_openai_tool_call_json(self):
        payload = {
            "choices": [{
                "message": {
                    "tool_calls": [{
                        "function": {
                            "name": "read_file",
                            "arguments": json.dumps({"path": "app.py"}),
                        }
                    }]
                }
            }]
        }
        self.assertEqual(
            app_module.parse_tool_call(json.dumps(payload)),
            {"name": "read_file", "args": {"path": "app.py"}},
        )


class StreamingTests(unittest.TestCase):
    def _run_stream(self, objects, agent_mode=False):
        lines = ["data: " + json.dumps(obj) for obj in objects] + ["data: [DONE]"]
        response = FakeResponse(lines=lines)
        with mock.patch.object(app_module, "_open_stream", return_value=(response, "test")):
            return list(app_module.iter_llm(
                [{"role": "user", "content": "test"}],
                app_module.DEFAULT_MODEL,
                "low",
                allow_continue=False,
                agent_mode=agent_mode,
            ))

    def test_openai_native_tool_calls(self):
        events = self._run_stream([
            {"choices": [{"delta": {"tool_calls": [{
                "index": 0,
                "function": {"name": "read_file", "arguments": '{"path":'},
            }]}}]},
            {"choices": [{"delta": {"tool_calls": [{
                "index": 0,
                "function": {"arguments": '"app.py"}'},
            }]}}]},
        ])
        native = [payload for event, payload in events if event == "native_tool"]
        self.assertEqual(native, [{"name": "read_file", "args": {"path": "app.py"}}])

    def test_anthropic_native_tool_calls(self):
        events = self._run_stream([
            {
                "type": "content_block_start",
                "index": 0,
                "content_block": {"type": "tool_use", "name": "web_search", "input": {}},
            },
            {
                "type": "content_block_delta",
                "index": 0,
                "delta": {"type": "input_json_delta", "partial_json": '{"query":"news"'},
            },
            {
                "type": "content_block_delta",
                "index": 0,
                "delta": {"type": "input_json_delta", "partial_json": ',"max_results":3}'},
            },
        ])
        native = [payload for event, payload in events if event == "native_tool"]
        self.assertEqual(native, [{"name": "web_search", "args": {"query": "news", "max_results": 3}}])

    def test_agent_mode_stops_repetitive_reasoning(self):
        events = self._run_stream([
            {"choices": [{"delta": {"reasoning_content": "loop " * 10}}]},
        ], agent_mode=True)
        loops = [payload for event, payload in events if event == "loop_detected"]
        self.assertEqual(loops[0]["reason"], "repeated_token")


class RetryTests(unittest.TestCase):
    def test_retries_502_and_504_with_exponential_backoff(self):
        responses = [FakeResponse(502), FakeResponse(504), FakeResponse(200)]
        with mock.patch.object(app_module.requests, "post", side_effect=responses) as post, \
                mock.patch.object(app_module.time, "sleep") as sleep, \
                mock.patch.object(app_module, "setting_int", return_value=3), \
                mock.patch.object(app_module, "setting_float", return_value=0.75):
            response, _ = app_module._open_post("/chat/completions", {})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(post.call_count, 3)
        self.assertEqual([call.args[0] for call in sleep.call_args_list], [0.75, 1.5])

    def test_does_not_retry_401(self):
        response = FakeResponse(401, text="unauthorized")
        with mock.patch.object(app_module.requests, "post", return_value=response) as post, \
                mock.patch.object(app_module.time, "sleep") as sleep:
            with self.assertRaises(app_module.UpstreamError):
                app_module._open_post("/chat/completions", {})
        self.assertEqual(post.call_count, len(app_module.gate_bases()))
        sleep.assert_not_called()


class FirebaseFallbackTests(unittest.TestCase):
    def test_local_snapshot_round_trip(self):
        with tempfile.TemporaryDirectory() as tmp, \
                mock.patch.object(FirebaseStore, "_init_firebase"):
            store = FirebaseStore(os.path.join(tmp, "fallback.b64"))
            state = {"users": [{"id": 1, "email": "test@example.com"}], "chats": []}
            self.assertTrue(store.save_snapshot(state))
            self.assertEqual(store.load_snapshot(), state)
            self.assertEqual(store.status["backend"], "local-json")


class AgentTests(unittest.TestCase):
    def setUp(self):
        self.client = app_module.app.test_client()
        response = self.client.post(
            "/api/auth/admin-token",
            json={"token": app_module.ADMIN_LOGIN_TOKEN},
        )
        self.assertEqual(response.status_code, 200)

    def test_native_tool_with_empty_text_then_final_answer(self):
        calls = {"count": 0}

        def fake_llm(convo, model, effort, agent_mode=False):
            calls["count"] += 1
            if calls["count"] == 1:
                yield ("native_tool", {"name": "list_files", "args": {}})
            else:
                yield ("delta", "Готово.")
            yield ("usage", {"prompt": 1, "completion": 1, "cached": 0})
            yield ("info", {"text": ""})

        with mock.patch.object(app_module, "iter_llm", side_effect=fake_llm), \
                mock.patch.object(app_module, "studio_tool", return_value={"ok": True, "result": "files"}), \
                mock.patch.object(app_module.time, "sleep"):
            response = self.client.post("/api/studio/agent", json={
                "message": "test",
                "model": app_module.DEFAULT_MODEL,
                "effort": "low",
                "max_steps": 100,
            })
            body = response.get_data(as_text=True)

        self.assertEqual(response.status_code, 200)
        self.assertIn('"event": "tool"', body)
        self.assertIn('"ok": true', body)
        self.assertIn("Готово.", body)

    def test_broken_tool_call_is_repaired_hiddenly(self):
        calls = {"count": 0}
        seen = []

        def fake_llm(convo, model, effort, agent_mode=False):
            calls["count"] += 1
            seen.append([dict(message) for message in convo])
            if calls["count"] == 1:
                yield ("delta", "[[TOOL]]not-json[[/TOOL]]")
            elif calls["count"] == 2:
                yield ("delta", '[[TOOL]]{"name":"list_files","args":{}}[[/TOOL]]')
            else:
                yield ("delta", "Исправлено и готово.")
            yield ("usage", {"prompt": 1, "completion": 1, "cached": 0})
            yield ("info", {"text": ""})

        with mock.patch.object(app_module, "iter_llm", side_effect=fake_llm), \
                mock.patch.object(app_module, "studio_tool", return_value={"ok": True, "result": "files"}), \
                mock.patch.object(app_module.time, "sleep"):
            response = self.client.post("/api/studio/agent", json={
                "message": "test",
                "model": app_module.DEFAULT_MODEL,
                "effort": "low",
                "max_steps": 100,
            })
            body = response.get_data(as_text=True)

        self.assertEqual(response.status_code, 200)
        self.assertIn('"ok": true', body)
        self.assertIn("Исправлено и готово.", body)
        self.assertTrue(any(
            any(
                message.get("role") == "system"
                and "Скрытая инструкция исправления" in message.get("content", "")
                for message in convo
            )
            for convo in seen[1:]
        ))

    def test_invalid_native_arguments_are_not_executed_empty(self):
        calls = {"count": 0}
        executed = []

        def fake_llm(convo, model, effort, agent_mode=False):
            calls["count"] += 1
            if calls["count"] == 1:
                yield ("native_tool", {
                    "name": "read_file",
                    "args": {},
                    "_invalid_arguments": '{"path":',
                })
            elif calls["count"] == 2:
                yield ("delta", '[[TOOL]]{"name":"read_file","args":{"path":"app.py"}}[[/TOOL]]')
            else:
                yield ("delta", "Готово.")
            yield ("usage", {"prompt": 1, "completion": 1, "cached": 0})
            yield ("info", {"text": ""})

        def fake_tool(user, name, args):
            executed.append((name, args))
            return {"ok": True, "result": "file"}

        with mock.patch.object(app_module, "iter_llm", side_effect=fake_llm), \
                mock.patch.object(app_module, "studio_tool", side_effect=fake_tool), \
                mock.patch.object(app_module.time, "sleep"):
            response = self.client.post("/api/studio/agent", json={
                "message": "test",
                "model": app_module.DEFAULT_MODEL,
                "effort": "low",
                "max_steps": 100,
            })
            body = response.get_data(as_text=True)

        self.assertEqual(response.status_code, 200)
        self.assertEqual(executed, [("read_file", {"path": "app.py"})])
        self.assertIn("Готово.", body)

    def test_tool_markup_never_leaks_to_ui(self):
        for tool_text in (
            '[[TOOL]]{"name":"list_files","args":{}}[[/TOOL]]',
            '[[TOOL]]{"name":"list_files","args":{}}',
        ):
            calls = {"count": 0}

            def fake_llm(convo, model, effort, agent_mode=False):
                calls["count"] += 1
                if calls["count"] == 1:
                    yield ("delta", "Проверяю файлы. " + tool_text)
                else:
                    yield ("delta", "Готово.")
                yield ("usage", {"prompt": 1, "completion": 1, "cached": 0})

            with mock.patch.object(app_module, "iter_llm", side_effect=fake_llm), \
                    mock.patch.object(app_module, "studio_tool", return_value={"ok": True, "result": "files"}), \
                    mock.patch.object(app_module.time, "sleep"):
                response = self.client.post("/api/studio/agent", json={
                    "message": "test",
                    "model": app_module.DEFAULT_MODEL,
                    "effort": "low",
                    "max_steps": 100,
                })
                body = response.get_data(as_text=True)

            self.assertEqual(response.status_code, 200)
            self.assertNotIn("[[TOOL]]", body)
            self.assertNotIn("[[/TOOL]]", body)
            self.assertIn("Проверяю файлы.", body)
            self.assertIn("Готово.", body)

    def test_only_last_three_tool_results_stay_full(self):
        calls = {"count": 0}
        seen = []

        def fake_llm(convo, model, effort, agent_mode=False):
            calls["count"] += 1
            seen.append([dict(message) for message in convo])
            if calls["count"] <= 4:
                path = f"file{calls['count']}.py"
                yield ("delta", '[[TOOL]]' + json.dumps({
                    "name": "read_file",
                    "args": {"path": path, "start": 1, "limit": 10},
                }) + '[[/TOOL]]')
            else:
                yield ("delta", "Готово.")
            yield ("usage", {"prompt": 1, "completion": 1, "cached": 0})

        def fake_tool(user, name, args):
            path = args["path"]
            return {
                "ok": True,
                "result": f"{path} (строки 1–10 из 100):\nRESULT_{path}_" + ("x" * 1000),
            }

        with mock.patch.object(app_module, "iter_llm", side_effect=fake_llm), \
                mock.patch.object(app_module, "studio_tool", side_effect=fake_tool), \
                mock.patch.object(app_module.time, "sleep"):
            response = self.client.post("/api/studio/agent", json={
                "message": "test",
                "model": app_module.DEFAULT_MODEL,
                "effort": "low",
                "max_steps": 100,
            })
            body = response.get_data(as_text=True)

        self.assertEqual(response.status_code, 200)
        final_convo = seen[-1]
        contents = [str(message.get("content") or "") for message in final_convo]
        self.assertTrue(any("[Вызов read_file сжат для экономии токенов]" in c for c in contents))
        self.assertTrue(any(
            "[Результат read_file(file1.py, lines 1-10) сжат для экономии токенов]" in c
            for c in contents
        ))
        self.assertEqual(sum("RESULT_file" in c for c in contents), 3)
        self.assertIn("Готово.", body)

    def test_high_effort_is_used_only_for_final_analysis(self):
        efforts = []
        low_calls = {"count": 0}

        def fake_llm(convo, model, effort, agent_mode=False):
            efforts.append(effort)
            if effort == "low":
                low_calls["count"] += 1
                if low_calls["count"] == 1:
                    yield ("delta", '[[TOOL]]{"name":"read_file","args":{"path":"app.py"}}[[/TOOL]]')
                else:
                    yield ("delta", "Черновик финального ответа.")
            else:
                yield ("delta", "Финальный анализ с высоким reasoning.")
            yield ("usage", {"prompt": 1, "completion": 1, "cached": 0})

        with mock.patch.object(app_module, "iter_llm", side_effect=fake_llm), \
                mock.patch.object(app_module, "studio_tool", return_value={"ok": True, "result": "file"}), \
                mock.patch.object(app_module.time, "sleep"):
            response = self.client.post("/api/studio/agent", json={
                "message": "test",
                "model": app_module.DEFAULT_MODEL,
                "effort": "high",
                "max_steps": 100,
            })
            body = response.get_data(as_text=True)

        self.assertEqual(response.status_code, 200)
        self.assertEqual(efforts, ["low", "low", "high"])
        self.assertIn("Финальный анализ с высоким reasoning.", body)
        self.assertNotIn("Черновик финального ответа.", body)

    def test_reasoning_loop_is_retried_hiddenly(self):
        calls = {"count": 0}

        def fake_llm(convo, model, effort, agent_mode=False):
            calls["count"] += 1
            if calls["count"] == 1:
                yield ("loop_detected", {
                    "reason": "repeated_token",
                    "usage": {"prompt": 2, "completion": 3, "cached": 0},
                })
            else:
                yield ("delta", "Готово после остановки цикла.")
                yield ("usage", {"prompt": 1, "completion": 1, "cached": 0})

        with mock.patch.object(app_module, "iter_llm", side_effect=fake_llm), \
                mock.patch.object(app_module.time, "sleep"):
            response = self.client.post("/api/studio/agent", json={
                "message": "test",
                "model": app_module.DEFAULT_MODEL,
                "effort": "low",
                "max_steps": 100,
            })
            body = response.get_data(as_text=True)

        self.assertEqual(response.status_code, 200)
        self.assertIn("Готово после остановки цикла.", body)
        self.assertNotIn('"event": "error"', body)


class FileChunkTests(unittest.TestCase):
    def test_read_file_is_limited_to_180_lines(self):
        with tempfile.NamedTemporaryFile("w", suffix=".py", delete=False) as fh:
            for i in range(500):
                fh.write(f"print({i})\n")
            path = fh.name
        try:
            with mock.patch.object(app_module, "ensure_remote_file"), \
                    mock.patch.object(app_module, "work_file", return_value=path):
                result = app_module.studio_tool(
                    {"id": 1},
                    "read_file",
                    {"path": "big.py", "limit": 1000},
                )
            self.assertTrue(result["ok"])
            self.assertIn("строки 1–180 из 500", result["result"])
        finally:
            os.unlink(path)

    def test_search_code_is_limited_to_20_matches(self):
        with tempfile.TemporaryDirectory() as tmp:
            work = os.path.join(tmp, "work")
            os.makedirs(work)
            with open(os.path.join(work, "sample.py"), "w", encoding="utf-8") as fh:
                for i in range(30):
                    fh.write(f"needle_{i}\n")
            with mock.patch.object(app_module, "studio_root", return_value=tmp):
                result = app_module.studio_tool(
                    {"id": 1},
                    "search_code",
                    {"query": "needle", "max_results": 100},
                )
            self.assertTrue(result["ok"])
            self.assertEqual(len(result["result"].splitlines()), 20)


class WebSearchContractTests(unittest.TestCase):
    def test_locale_and_timeout_are_preserved(self):
        response = mock.Mock()
        response.text = ""
        response.raise_for_status.return_value = None
        with mock.patch.object(app_module.requests, "post", return_value=response) as post:
            self.assertEqual(app_module.run_web_search("test"), [])
        self.assertEqual(post.call_args.kwargs["data"], {"q": "test", "kl": "ru-ru"})
        self.assertEqual(post.call_args.kwargs["timeout"], 10)


if __name__ == "__main__":
    unittest.main()
