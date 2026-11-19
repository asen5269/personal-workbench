import asyncio
import importlib.util
from pathlib import Path
from unittest.mock import patch
import sys
import types
import unittest

sys.path.insert(0, str(Path(__file__).parents[1] / "server/python"))
import publisher_bridge as bridge
import publisher_qrcode as qr

class GuardTest(unittest.IsolatedAsyncioTestCase):
    async def test_each_submit_is_clicked_once_and_navigation_can_repeat(self):
        class Locator:
            def __init__(self, text):
                self.text = text
                self.count = 0
            async def inner_text(self, **kwargs):
                return self.text
            async def click(self, **kwargs):
                self.count += 1
        class Page:
            async def click(self, selector):
                pass
        class BrowserType:
            async def launch(self, **kwargs):
                return kwargs
        fake = types.ModuleType("patchright.async_api")
        fake.Locator, fake.Page, fake.BrowserType = Locator, Page, BrowserType
        sys.modules["patchright"] = types.ModuleType("patchright")
        sys.modules["patchright.async_api"] = fake
        await bridge.install_submit_guard()
        publish = Locator(" 发布 ")
        await publish.click()
        self.assertEqual(publish.count, 1)
        with self.assertRaises(bridge.SubmissionUncertain):
            await publish.click()
        self.assertEqual(publish.count, 1)
        navigation = Locator("下一步")
        await navigation.click()
        await navigation.click()
        self.assertEqual(navigation.count, 2)

    async def test_qr_image_rejects_non_image_payload(self):
        with self.assertRaises(ValueError):
            qr.save_data_url_image("data:text/html;base64,AAAA", Path("unused.png"))


class TencentSubmitTest(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        bridge.submitted = False

    def page(self, matches=1, click_error=False, wait_error=False, button_name="发表"):
        class Button:
            clicks = 0
            async def wait_for(self, **kwargs):
                pass
            async def count(self):
                return matches
            async def click(self, **kwargs):
                self.clicks += 1
                if click_error:
                    raise RuntimeError("click timeout")
        class Page:
            button = Button()
            def get_by_role(self, role, **kwargs):
                assert role == "button" and kwargs == {"name": button_name, "exact": True}
                return self.button
            async def wait_for_url(self, expression, **kwargs):
                assert expression.search("https://channels.weixin.qq.com/platform/post/list?tab=all")
                assert not expression.search("https://channels.weixin.qq.com/login.html")
                assert not expression.search("https://channels.weixin.qq.com/platform/post/create")
                if wait_error:
                    raise RuntimeError("result timeout")
        return Page()

    async def test_success_waits_for_work_list_after_one_click(self):
        page = self.page()
        await bridge.submit_tencent_once(None, page)
        self.assertEqual(page.button.clicks, 1)
        self.assertTrue(bridge.submitted)

    async def test_uncertain_results_never_repeat_or_force_click(self):
        for options in ({"click_error": True}, {"wait_error": True}):
            page = self.page(**options)
            with self.assertRaises(bridge.SubmissionUncertain):
                await bridge.submit_tencent_once(None, page)
            self.assertEqual(page.button.clicks, 1)

    async def test_ambiguous_buttons_stop_before_submission(self):
        page = self.page(matches=2)
        with self.assertRaises(RuntimeError):
            await bridge.submit_tencent_once(None, page)
        self.assertEqual(page.button.clicks, 0)
        self.assertFalse(bridge.submitted)

    async def test_draft_clicks_save_instead_of_publish(self):
        page = self.page(button_name="保存草稿")
        await bridge.submit_tencent_once(types.SimpleNamespace(is_draft=True), page)
        self.assertEqual(page.button.clicks, 1)
        self.assertTrue(bridge.submitted)

    async def test_uncertain_draft_never_repeats_save(self):
        page = self.page(button_name="保存草稿", wait_error=True)
        with self.assertRaises(bridge.SubmissionUncertain):
            await bridge.submit_tencent_once(types.SimpleNamespace(is_draft=True), page)
        self.assertEqual(page.button.clicks, 1)

    async def test_other_sau_platforms_reject_draft_before_import(self):
        for platform in ("douyin", "xiaohongshu", "kuaishou"):
            with patch.object(bridge.importlib, "import_module") as load:
                with self.assertRaisesRegex(RuntimeError, "不支持保存草稿"):
                    await bridge.run_sau({"account": {"platform": platform}, "action": "publish", "kind": "video", "mode": "draft"})
                load.assert_not_called()

    async def test_note_is_rejected_before_importing_upstream(self):
        with patch.object(bridge.importlib, "import_module") as load:
            with self.assertRaisesRegex(RuntimeError, "仅支持视频"):
                await bridge.run_sau({"account": {"platform": "tencent"}, "action": "publish", "kind": "note"})
            load.assert_not_called()

if __name__ == "__main__":
    unittest.main()
