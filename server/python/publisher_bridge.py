"""Workbench boundary around pinned SAU; only browser publishing, no biliup."""
import argparse
import asyncio
import importlib
import json
from pathlib import Path
from urllib.parse import urlparse, parse_qs
import re
import shutil
import signal
import sys
import types
from publisher_browser import find_browser
import publisher_qrcode

class SubmissionUncertain(BaseException):
    pass

submitted = False
request = {}

def event(kind, **data):
    print("WB_EVENT " + json.dumps({"type": kind, **data}, ensure_ascii=False), flush=True)

def stage(status, message):
    event("stage", status=status, message=message)

def pick_cover(data, platform):
    covers = data.get("covers") if isinstance(data.get("covers"), dict) else {}
    # 横屏/横图平台优先 16:9 → 4:3；竖屏短视频平台优先 3:4 → 4:3
    order = ("16:9", "4:3", "3:4") if platform in ("bilibili", "wechat") else ("3:4", "4:3", "16:9")
    for ratio in order:
        if covers.get(ratio):
            return covers[ratio]
    return data.get("cover") or ""

def configure(data):
    source = Path(data["engine"]) / "source"
    session = Path(data["directory"]) / "sessions" / data["account"]["id"]
    for folder in (session, session / "cookies", session / "logs", session / "utils"):
        folder.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(source / "utils/stealth.min.js", session / "utils/stealth.min.js")
    conf = types.ModuleType("conf")
    conf.BASE_DIR = session
    conf.DEBUG_MODE = False
    conf.LOCAL_CHROME_PATH = find_browser()
    conf.LOCAL_CHROME_HEADLESS = False
    conf.XHS_SERVER = "http://127.0.0.1:11901"
    conf.YT_PROXY = None
    sys.modules["conf"] = conf
    sys.modules["utils.login_qrcode"] = publisher_qrcode
    sys.path.insert(0, str(source))
    return session

async def install_submit_guard():
    from patchright.async_api import Locator, Page, BrowserType
    launch = BrowserType.launch
    async def launch_browser(self, *args, **kwargs):
        browser = find_browser()
        if browser:
            kwargs.pop("channel", None)
            kwargs["executable_path"] = browser
        return await launch(self, *args, **kwargs)
    BrowserType.launch = launch_browser
    original_locator_click = Locator.click
    original_page_click = Page.click
    clicked = set()

    async def guard(text):
        global submitted
        text = re.sub(r"\s+", "", text or "")
        if text not in {"发布", "确认发布", "立即发布", "定时发布", "投稿", "立即投稿", "发表", "群发", "确认发表", "保存为草稿"}:
            return
        if text in clicked:
            raise SubmissionUncertain("提交后未取得明确结果，已停止重复点击，请在平台核对")
        clicked.add(text)
        submitted = True
        stage("submitting", "正在提交，请勿重复发布")

    async def locator_click(self, *args, **kwargs):
        try:
            text = await self.inner_text(timeout=1500)
        except Exception:
            text = ""
        await guard(text)
        return await original_locator_click(self, *args, **kwargs)

    async def page_click(self, selector, *args, **kwargs):
        try:
            text = await self.locator(selector).inner_text(timeout=1500)
        except Exception:
            text = ""
        await guard(text)
        return await original_page_click(self, selector, *args, **kwargs)

    Locator.click = locator_click
    Page.click = page_click

async def submit_tencent_once(self, page):
    global submitted
    is_draft = getattr(self, "is_draft", False)
    button = page.get_by_role("button", name="保存草稿" if is_draft else "发表", exact=True)
    await button.wait_for(state="visible", timeout=60000)
    if await button.count() != 1:
        raise RuntimeError("视频号提交按钮无法唯一识别，未提交作品")
    submitted = True
    stage("submitting", "正在保存视频号草稿" if is_draft else "正在提交视频号作品，请勿重复发布")
    try:
        await button.click(timeout=20000)
        await page.wait_for_url(re.compile(r"^https://channels\.weixin\.qq\.com/platform/post/list(?:[/?#]|$)"), timeout=120000)
    except Exception as exc:
        raise SubmissionUncertain("视频号提交结果未确认，请在视频号助手核对原记录") from exc

async def run_sau(data):
    platform = data["account"]["platform"]
    if platform == "tencent" and data["action"] == "publish" and data.get("kind") != "video":
        raise RuntimeError("微信视频号目前仅支持视频作品")
    if data["action"] == "publish" and data.get("mode") == "draft" and platform != "tencent":
        raise RuntimeError("此平台的上游适配器不支持保存草稿")
    module = importlib.import_module("sau_commands." + platform)
    if platform == "tencent":
        importlib.import_module("uploader.tencent_uploader.main").TencentBaseUploader.submit_publish = submit_tencent_once
    parser = argparse.ArgumentParser()
    module.register(parser.add_subparsers(dest="platform", required=True))
    action = data["action"]
    args = [platform, action, "--account", "workbench"]
    if action == "login":
        stage("waiting_user", "请在发布浏览器中扫码或完成登录验证")
        args += ["--headed"]
    elif action == "publish":
        video = data["kind"] == "video"
        args = [platform, "upload-video" if video else "upload-note", "--account", "workbench", "--title=" + data["title"], "--headed"]
        files = {f["id"]: f for f in data["files"]}
        if video:
            args += ["--file", files[data["assets"][0]]["path"], "--desc=" + data["description"]]
            cover_id = pick_cover(data, platform)
            if cover_id and cover_id in files:
                args += ["--thumbnail", files[cover_id]["path"]]
        else:
            args += ["--note=" + data["description"], "--images", *[files[i]["path"] for i in data["assets"]]]
        if platform == "tencent" and data.get("mode") == "draft":
            args += ["--draft"]
        if data.get("tags"):
            args += ["--tags=" + ",".join(data["tags"])]
        stage("running", "浏览器正在上传素材并填写作品；如遇验证，请在窗口中处理")
    code = await module.run(parser.parse_args(args))
    if code:
        event("result", status="failed" if action == "publish" else "expired", message="账号检查或操作未通过，请在浏览器重新登录")
    else:
        if action == "publish" and data.get("mode") == "draft":
            event("result", status="draft", message="视频号草稿保存流程已完成，已返回作品列表")
        else:
            event("result", status="submitted" if action == "publish" else "ready", message="平台投稿流程已完成，请核对审核结果" if action == "publish" else "登录状态已验证")

async def visible_locator(page, selectors):
    for selector in selectors:
        matches = page.locator(selector)
        visible = [matches.nth(i) for i in range(await matches.count()) if await matches.nth(i).is_visible()]
        if len(visible) == 1:
            return visible[0]
    return None

async def wait_success(page, expression, timeout=600):
    deadline = asyncio.get_running_loop().time() + timeout
    while asyncio.get_running_loop().time() < deadline:
        if page.is_closed():
            raise SubmissionUncertain("浏览器已关闭，请核对平台原记录")
        text = await page.locator("body").inner_text(timeout=5000)
        if re.search(expression, text):
            return
        await asyncio.sleep(2)
    raise SubmissionUncertain("未取得明确的提交结果，请在平台核对")

async def native_browser(data, session):
    from patchright.async_api import async_playwright
    platform, action = data["account"]["platform"], data["action"]
    is_wechat = platform == "wechat"
    home = "https://mp.weixin.qq.com/" if is_wechat else "https://member.bilibili.com/platform/home"
    storage = session / "browser.json"
    async with async_playwright() as p:
        browser = await p.chromium.launch(headless=False, channel="chromium")
        context = await browser.new_context(storage_state=str(storage) if storage.exists() else None, timezone_id="Asia/Shanghai")
        page = await context.new_page()
        page.set_default_timeout(20000)
        try:
            await page.goto(home, wait_until="domcontentloaded")
            async def logged_in():
                if is_wechat:
                    return 'cgi-bin/home' in page.url and 'token=' in page.url
                return 'member.bilibili.com' in page.url and await page.get_by_text('投稿', exact=True).count() > 0
            if action == "login":
                stage("waiting_user", "请在弹出的浏览器中扫码登录，完成后将自动保存登录状态")
                deadline = asyncio.get_running_loop().time() + 600
                while not await logged_in():
                    if asyncio.get_running_loop().time() > deadline:
                        raise RuntimeError("等待登录超时，请重试")
                    await asyncio.sleep(2)
                await context.storage_state(path=str(storage))
                storage.chmod(0o600)
                event("result", status="ready", message="浏览器登录状态已保存")
                return
            if not await logged_in():
                if action == "check":
                    event("result", status="expired", message="登录失效或后台页面无法识别，请重新登录")
                    return
                raise RuntimeError("登录失效，请先重新登录")
            if action == "check":
                event("result", status="ready", message="浏览器登录状态已验证")
                return
            files = {f["id"]: f for f in data["files"]}
            if is_wechat:
                await publish_wechat(page, data, files)
            else:
                await publish_bilibili(page, data, files)
            await context.storage_state(path=str(storage))
        except BaseException:
            if not page.is_closed():
                await page.screenshot(path=str(Path(data["work"]) / "last-page.png"), full_page=True)
            raise
        finally:
            await context.close()
            await browser.close()

async def publish_bilibili(page, data, files):
    await page.goto("https://member.bilibili.com/platform/upload/video/frame", wait_until="domcontentloaded")
    await page.locator('input[type="file"]').first.set_input_files(files[data["assets"][0]]["path"])
    stage("running", "正在上传B站视频并等待转码表单")
    await page.get_by_text(re.compile("上传完成|重新上传")).first.wait_for(timeout=1200000)
    title = await visible_locator(page, ['input[placeholder*="标题"]', '.video-title input', 'input[maxlength="80"]'])
    if not title:
        raise RuntimeError("B站标题编辑器已变化，未提交作品")
    await title.fill(data["title"])
    desc = await visible_locator(page, ['textarea[placeholder*="简介"]', '[contenteditable="true"]'])
    if desc and data["description"]:
        await desc.fill(data["description"])
    for tag in data["tags"]:
        target = await visible_locator(page, ['input[placeholder*="标签"]', '.tag-container input'])
        if not target:
            raise RuntimeError("未找到B站标签输入框，未提交作品")
        await target.fill(tag)
        await target.press("Enter")
    cover_id = pick_cover(data, "bilibili")
    if cover_id and cover_id in files:
        cover = page.locator('.cover-upload input[type="file"], .cover-item input[type="file"]')
        if not await cover.count():
            raise RuntimeError("未找到B站封面上传控件，未提交作品")
        await cover.first.set_input_files(files[cover_id]["path"])
    category = data.get("bilibiliCategory", "").split("/")
    if len(category) != 2 or not all(category):
        raise RuntimeError("请填写B站一级/二级分区")
    category_input = await visible_locator(page, ['.type-input', '.select-item-cont-insert', '.type-container .select-item', '[placeholder*="分区"]'])
    if not category_input:
        raise RuntimeError("B站分区选择器已变化，未提交作品")
    await category_input.click()
    for name in category:
        await page.get_by_text(name, exact=True).first.click()
    copyright_name = "转载" if data.get("bilibiliCopyright") == "reprint" else "自制"
    await page.get_by_text(copyright_name, exact=True).first.click()
    if copyright_name == "转载":
        source = await visible_locator(page, ['input[placeholder*="来源"]', 'input[placeholder*="转载"]'])
        if not source:
            raise RuntimeError("未找到B站转载来源字段，未提交作品")
        await source.fill(data["bilibiliSource"])
    submit = page.get_by_role("button", name="投稿", exact=True)
    if await submit.count() != 1:
        submit = page.locator('.submit-add').filter(has_text="投稿")
    await submit.click()
    await wait_success(page, "稿件投递成功|投稿成功|稿件提交成功", timeout=120)
    event("result", status="submitted", message="B站已显示投稿成功，等待平台审核")

async def publish_wechat(page, data, files):
    token = re.search(r"[?&]token=(\d+)", page.url)
    if not token:
        raise RuntimeError("无法识别公众号登录状态")
    await page.goto("https://mp.weixin.qq.com/cgi-bin/appmsg?t=media/appmsg_edit&action=edit&type=77&isNew=1&lang=zh_CN&token=" + token.group(1), wait_until="domcontentloaded")
    await page.locator('#title, textarea[placeholder*="标题"], input[placeholder*="标题"]').first.fill(data["title"])
    editor = await visible_locator(page, ['.rich_media_content .ProseMirror', '#ueditor_0[contenteditable="true"]', '[contenteditable="true"]'])
    if editor:
        await editor.fill(data["description"])
    else:
        editor = page.frame_locator('iframe').first.locator('body[contenteditable="true"]')
        await editor.fill(data["description"])
    # 在正文末尾插入本地配图；由编辑器上传，不构造私有 HTTP 请求。
    for image_id in data.get("assets", []):
        await editor.click()
        await page.keyboard.press("ControlOrMeta+End")
        before = await editor.locator("img").count()
        image_input = page.locator('input[type="file"][accept*="image"]')
        if await image_input.count() != 1:
            raise RuntimeError("公众号图片上传控件无法唯一识别，未提交；请检查编辑器")
        await image_input.set_input_files(files[image_id]["path"])
        deadline = asyncio.get_running_loop().time() + 90
        while await editor.locator("img").count() <= before:
            if asyncio.get_running_loop().time() > deadline:
                raise RuntimeError("正文图片未完成上传，未提交文章")
            await asyncio.sleep(1)
    cover_trigger = await visible_locator(page, ['#js_cover_area', '.js_cover_area', '.js_cover', '.appmsg_edit_cover'])
    if not cover_trigger:
        raise RuntimeError("公众号封面控件已变化，未提交文章")
    await cover_trigger.click()
    cover_id = pick_cover(data, "wechat")
    cover_file = files[cover_id]["path"] if cover_id and cover_id in files else files[data["cover"]]["path"]
    local = page.get_by_text("本地上传", exact=True)
    if await local.count() == 1 and await local.is_visible():
        async with page.expect_file_chooser() as chooser:
            await local.click()
        await (await chooser.value).set_files(cover_file)
    else:
        cover_input = page.locator('.weui-desktop-dialog input[type="file"][accept*="image"]')
        if await cover_input.count() != 1:
            raise RuntimeError("公众号封面上传控件无法唯一识别，未提交文章")
        await cover_input.set_input_files(cover_file)
    for name in ("下一步", "确定"):
        button = page.locator('.weui-desktop-dialog').get_by_role("button", name=name, exact=True)
        if await button.count() == 1 and await button.is_visible():
            await button.click()
    save = page.locator('#js_submit button')
    if await save.count() != 1:
        save = page.get_by_role("button", name="保存为草稿", exact=True)
    await save.click()
    deadline = asyncio.get_running_loop().time() + 90
    while True:
        appmsgid = parse_qs(urlparse(page.url).query).get("appmsgid", [""])[0]
        messages = await page.locator('.weui-desktop-toast, .weui-desktop-toptips, .js_tips').all_text_contents()
        if any(re.search("保存.*失败|草稿.*失败", text) for text in messages):
            raise RuntimeError("公众号草稿保存失败，请检查编辑器")
        if appmsgid and not await save.is_disabled():
            break
        if asyncio.get_running_loop().time() > deadline:
            raise SubmissionUncertain("公众号未确认草稿保存，请在后台核对")
        await asyncio.sleep(1)
    if data["mode"] == "draft":
        event("result", status="draft", message="公众号草稿已保存并取得草稿编号")
        return
    publish = page.get_by_role("button", name="发表", exact=True)
    if not await publish.count():
        publish = page.get_by_role("button", name="发表", exact=False)
    if await publish.count() != 1:
        raise SubmissionUncertain("草稿已保存，未能唯一识别发表按钮；请在公众号后台继续发表")
    await publish.click()
    stage("waiting_user", "已打开公众号发表确认；如需管理员扫码，请在浏览器完成")
    await wait_success(page, "发表成功|群发成功|已成功发表|已成功群发")
    event("result", status="published", message="公众号已显示发表成功")

async def main():
    global request
    request = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
    session = configure(request)
    await install_submit_guard()
    if request["account"]["platform"] in {"bilibili", "wechat"}:
        await native_browser(request, session)
    else:
        await run_sau(request)

if __name__ == "__main__":
    try:
        signal.signal(signal.SIGTERM, lambda *_: (_ for _ in ()).throw(KeyboardInterrupt()))
        asyncio.run(asyncio.wait_for(main(), timeout=40 * 60))
    except BaseException as exc:
        message = str(exc) or "执行超时或中断，请核对平台原记录"
        message = re.sub(r"([?&](?:token|access_token|refresh_token|code)=)[^&\s]+", r"\1[redacted]", message, flags=re.IGNORECASE)
        event("result", status="unknown" if submitted or isinstance(exc, SubmissionUncertain) else "failed", message=message[:800])
        sys.exit(1)
