from concurrent.futures import ThreadPoolExecutor
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, quote, urlsplit
from html import escape
import argparse
import ipaddress
import json
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import time
import threading
import uuid
import webbrowser

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT / "skills/psd-campaign-resize/scripts"))
import campaign
import review
import user_pilot

MAX_UPLOAD = 512 * 1024 * 1024
CHUNK = 1024 * 1024
ACTIVE = ("queued", "processing", "packaging")
RETENTION = 2 * 60 * 60
MAX_JOBS = 16
MAX_ACTIVE = 5
JOB_ROUTE = re.compile(r"/jobs/([0-9a-f]{32})(?:/(download|art/(\d+)))?")


class UploadError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


class Job:
    def __init__(self, directory, filename, owner="local", shared=False, channels=None, formats=None,
                 staged=False, preset=None, slots=None):
        self.directory = directory
        self.id = uuid.uuid4().hex
        self.source = directory / "source.psd"
        self.progress = directory / "progress.tsv"
        self.output = directory / "output"
        self.preset = preset
        self.specs = [spec for spec in campaign.specs_for(filename, preset)
                      if (channels is None or spec["channel"] in channels)
                      and (slots is None or spec.get("slot") in slots)]
        for spec in self.specs:
            spec["delivery"] = campaign.delivery_formats(spec, formats)
        self.owner = owner
        self.phase = "queued" if shared else "processing"
        self.message = "已进入队列，等待 Photoshop。" if shared else "Photoshop 正在读取主稿。"
        self.finished = None
        self.readers = 0
        self.staged = staged
        self.art = {}
        self.adjustments = {}
        self.approved = set()
        self.packaged = False
        self.revision = 0
        self.samples = review.representative_indices(self.specs) if staged else set()
        self.user_pilot = False
        self.pilot_plan = None

    def lines(self):
        if not self.progress.is_file():
            return []
        content = self.progress.read_text(encoding="utf-8-sig", errors="replace")
        return content.splitlines() if content.endswith("\n") else content.splitlines()[:-1]

    def snapshot(self):
        if self.staged:
            return {
                "id": self.id, "staged": True, "phase": self.phase, "message": self.message,
                "completed": len(self.art), "total": len(self.specs), "revision": self.revision,
                "packaged": self.packaged,
                "pilot": self.user_pilot,
                "analysis": self.pilot_plan["reason"] if self.pilot_plan else None,
                "original": f"/jobs/{self.id}/art/{len(self.specs)}" if (self.directory / "original.png").is_file() else None,
                "assets": [
                    dict(self.specs[i], index=i, url=f"/jobs/{self.id}/art/{i}?v={revision}",
                         logoColor=color.split("|", 1)[0], person="|person" in color, approved=i in self.approved, adjustments=self.adjustments.get(i, {}),
                         representative=i in self.samples, version=revision)
                    for i, (_, color, revision) in sorted(self.art.items())
                ],
            }
        progress = [
            line.split("\t", 1) for line in self.lines()
            if line and not line.startswith("ERROR\t") and "\t" in line
        ]
        phase = self.phase
        return {
            "id": self.id, "phase": phase,
            "message": "Photoshop 正在延展各渠道尺寸。" if phase == "processing" and progress else self.message,
            "completed": len(progress), "total": len(self.specs),
            "assets": [
                dict(spec, url=f"/jobs/{self.id}/art/{i}", logoColor=progress[i][1].split("|", 1)[0])
                for i, spec in enumerate(self.specs)
            ] if phase == "done" else [],
        }


class Server(ThreadingHTTPServer):
    def __init__(self, directory, host="127.0.0.1", port=0, networks=(), *, enable_user_pilot=False):
        super().__init__((host, port), Handler)
        self.directory = directory
        self.lock = threading.Lock()
        self.host_header = f"{host}:{self.server_port}"
        self.networks = networks
        self.shared = bool(networks)
        self.enable_user_pilot = enable_user_pilot
        self.jobs = {}
        self.latest = {}
        self.uploading = set()
        self.pool = ThreadPoolExecutor(max_workers=1, thread_name_prefix="photoshop")

    def remove_job(self, job):
        self.jobs.pop(job.id, None)
        if self.latest.get(job.owner) == job.id:
            self.latest.pop(job.owner)
        shutil.rmtree(job.directory, ignore_errors=True)

    def prune(self):
        expired = [
            job for job in self.jobs.values()
            if job.finished and job.phase not in ACTIVE and not job.readers and time.monotonic() - job.finished >= RETENTION
        ]
        for job in expired:
            self.remove_job(job)

    def produce(self, job):
        try:
            with self.lock:
                job.phase = "processing"
                job.message = "Photoshop 正在读取主稿。"
            campaign.render(job)
            with self.lock:
                job.message = "正在检查成图尺寸并生成 ZIP。"
                job.phase = "packaging"
            expected = [spec["stem"] for spec in job.specs]
            if [line.split("\t", 1)[0] for line in job.lines()] != expected:
                raise RuntimeError("Photoshop 的完成记录与渠道清单不一致。")
            report = campaign.package(job)
            with self.lock:
                job.message = report
                job.phase = "done"
                job.finished = time.monotonic()
        except Exception as error:
            with self.lock:
                job.message = f"延展失败。{error}"
                job.phase = "error"
                job.finished = time.monotonic()

    def server_close(self):
        super().server_close()
        if hasattr(self, "pool"):
            self.pool.shutdown(wait=True)


class Handler(BaseHTTPRequestHandler):
    def send_data(self, status, kind, data):
        self.send_response(status)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(data)

    def error_text(self, status, message):
        self.send_data(status, "text/plain; charset=utf-8", message.encode())

    def send_json(self, status, data):
        self.send_data(status, "application/json; charset=utf-8", json.dumps(data, ensure_ascii=False).encode())

    def permitted(self):
        if self.headers.get("Host") != self.server.host_header:
            return False
        client = ipaddress.ip_address(self.client_address[0])
        return client.is_loopback or any(client in network for network in self.server.networks)

    def get_owner(self):
        if not self.server.shared:
            return "local"
        cookie = SimpleCookie()
        try:
            cookie.load(self.headers.get("Cookie", ""))
        except ValueError:
            return None
        owner = cookie.get("psd_session")
        if owner and re.fullmatch(r"[0-9a-f]{32}", owner.value):
            return owner.value
        return None

    def homepage(self):
        counts = {}
        for spec in campaign.SPECS:
            name = spec["channel"]
            counts[name] = counts.get(name, 0) + 1
        options = "".join(
            f'<label><input type="checkbox" name="channel" value="{escape(name)}" '
            f'data-count="{count}" checked> {escape(name)} <small>{count}</small></label>'
            for name, count in counts.items()
        )
        content = (ROOT / "campaign.html").read_bytes()
        content = content.replace(b"<!-- CHANNELS -->", options.encode())
        preset_details = {
            key: [{name: spec.get(name, "") for name in
                   ("channel", "placement", "width", "height", "cta_text", "required_format")}
                  for spec in group["specs"]] for key, group in campaign.PRESETS.items()
        }
        content = content.replace(b"<!-- PRESET_DETAILS -->", json.dumps(preset_details, ensure_ascii=True).replace("<", "\\u003c").encode())
        version = f"{campaign.RULES_VERSION} · {campaign.LAYOUT_VERSION}"
        content = content.replace(b"<!-- RULES_VERSION -->", escape(version).encode())
        content = content.replace(b'id="layout-hint" hidden', b'id="layout-hint"')
        if self.server.enable_user_pilot:
            content = content.replace(b'id="pilot-hint" hidden', b'id="pilot-hint"')
        if self.server.shared:
            content = content.replace(b'<a href="/resize">', b'<a href="/resize" hidden>')
        if not self.server.shared or self.get_owner():
            self.send_data(200, "text/html; charset=utf-8", content)
            return
        session = uuid.uuid4().hex
        self.send_response(200)
        self.send_header("Set-Cookie", f"psd_session={session}; Path=/; HttpOnly; SameSite=Strict")
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(content)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(content)

    def stream_file(self, path, kind, download=None):
        with path.open("rb") as stream:
            self.send_response(200)
            self.send_header("Content-Type", kind)
            self.send_header("Content-Length", str(path.stat().st_size))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            if download:
                self.send_header("Content-Disposition", "attachment; filename=campaign.zip; filename*=UTF-8''" + quote(download))
            self.end_headers()
            try:
                shutil.copyfileobj(stream, self.wfile, CHUNK)
            except (BrokenPipeError, ConnectionResetError):
                pass

    def do_GET(self):
        if not self.permitted():
            self.send_error(403)
            return
        route = urlsplit(self.path).path
        if route == "/":
            self.homepage()
            return
        if route == "/resize" and not self.server.shared:
            self.send_data(200, "text/html; charset=utf-8", (ROOT / "index.html").read_bytes())
            return
        if route == "/master":
            document = ROOT / "skills/psd-campaign-resize/references/master.md"
            self.send_data(200, "text/plain; charset=utf-8", document.read_bytes())
            return
        owner = self.get_owner()
        if route == "/jobs/current":
            with self.server.lock:
                self.server.prune()
                job = self.server.jobs.get(self.server.latest.get(owner))
                payload = job.snapshot() if job else None
            self.send_json(200, payload)
            return
        match = JOB_ROUTE.fullmatch(route)
        if not match:
            self.send_error(404)
            return
        job_id, action, index = match.groups()
        with self.server.lock:
            self.server.prune()
            job = self.server.jobs.get(job_id)
            if not job or job.owner != owner or (action and not job.staged and job.phase != "done"):
                self.send_error(404)
                return
            if not action:
                self.send_json(200, job.snapshot())
                return
            if index is None:
                if job.staged and not job.packaged:
                    self.send_error(404)
                    return
                path, kind = job.directory / campaign.ZIP_NAME, "application/zip"
            elif job.staged and int(index) == len(job.specs):
                path, kind = job.directory / "original.png", "image/png"
            else:
                i = int(index)
                if i >= len(job.specs) or (job.staged and i not in job.art):
                    self.send_error(404)
                    return
                spec = job.specs[i]
                root = job.art[i][0] if job.staged else job.output
                path = root / spec["channel"] / (spec["stem"] + "." + spec["format"])
                kind = campaign.IMAGE_MIME_TYPES[spec["format"]]
            if not path.is_file():
                self.send_error(404)
                return
            job.readers += 1
        try:
            self.stream_file(path, kind, campaign.ZIP_NAME if index is None else None)
        finally:
            with self.server.lock:
                job.readers -= 1

    def receive_psd(self, target):
        try:
            size = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            size = 0
        if not 26 <= size <= MAX_UPLOAD:
            raise UploadError(413, "请选择 512 MB 以内的 PSD。")
        self.connection.settimeout(120)
        header = self.rfile.read(26)
        if len(header) != 26 or not header.startswith(b"8BPS\x00\x01"):
            raise UploadError(422, "请选择标准 PSD 文件。")
        height, width = struct.unpack_from(">II", header, 14)
        if not (width and height and width * height <= 64_000_000 and max(width, height) <= 16384):
            raise UploadError(422, "PSD 最大支持 6400 万像素，单边不超过 16384 px。")
        with target.open("wb") as stream:
            stream.write(header)
            remaining = size - len(header)
            while remaining:
                chunk = self.rfile.read(min(remaining, CHUNK))
                if not chunk:
                    raise UploadError(400, "文件传输中断，请重新导入。")
                stream.write(chunk)
                remaining -= len(chunk)

    def do_POST(self):
        if not self.permitted() or self.headers.get("Origin") != "http://" + self.headers.get("Host", ""):
            self.send_error(403)
            return
        request = urlsplit(self.path)
        try:
            if request.path == "/jobs":
                params = parse_qs(request.query, keep_blank_values=True)
                if "action" in params:
                    self.review_action(params["action"][0], params.get("job", [""])[0])
                    return
                filename = params.get("filename", ["主视觉.psd"])[0]
                channels = params.get("channel")
                preset = params.get("preset", [None])[0]
                slots = params.get("slot")
                staged = params.get("review") == ["1"]
                if preset is not None and (preset not in campaign.PRESETS or channels is not None or not staged):
                    raise UploadError(422, "请选择有效的活动预设并使用网页审核流程。")
                if channels is not None and not set(channels) <= {spec["channel"] for spec in campaign.SPECS}:
                    raise UploadError(422, "请选择有效的推广渠道。")
                if slots is not None and (preset is None or
                                          not set(slots) <= {s["slot"] for s in campaign.PRESETS[preset]["specs"]}):
                    raise UploadError(422, "请选择当前活动预设中的版位。")
                formats = params.get("format")
                if formats is not None:
                    if not set(formats) <= {"psd", "png", "jpg"}:
                        raise UploadError(422, "请选择有效的下载格式。")
                    formats = list(dict.fromkeys(formats))
                self.submit_job(filename, channels, formats, staged, preset, slots)
            elif request.path == "/preview" and not self.server.shared:
                self.basic_preview()
            else:
                self.send_error(404)
        except UploadError as error:
            self.error_text(error.status, str(error))
        except (BrokenPipeError, ConnectionResetError):
            pass
        except (OSError, subprocess.TimeoutExpired):
            self.error_text(500, "本次处理未完成，请检查本机磁盘空间后重试。")

    def submit_job(self, filename, channels, formats, staged, preset=None, slots=None):
        owner = self.get_owner()
        if not owner:
            raise UploadError(403, "请刷新中控台首页后重新导入。")
        with self.server.lock:
            self.server.prune()
            previous = self.server.jobs.get(self.server.latest.get(owner))
            if owner in self.server.uploading or previous and previous.phase in ACTIVE:
                raise UploadError(409, "你的上一份主稿仍在排队或处理。")
            pending = len(self.server.uploading) + sum(job.phase in ACTIVE for job in self.server.jobs.values())
            if pending >= MAX_ACTIVE:
                raise UploadError(429, "内网队列已满，请稍后重试。")
            if len(self.server.jobs) + len(self.server.uploading) >= MAX_JOBS:
                raise UploadError(429, "暂存空间已满，请稍后重试。")
            self.server.uploading.add(owner)
        folder = None
        accepted = False
        try:
            folder = Path(tempfile.mkdtemp(prefix="job-", dir=self.server.directory))
            job = Job(folder, filename, owner, self.server.shared, channels, formats, staged, preset, slots)
            job.user_pilot = staged and (any(spec.get("layoutRule") for spec in job.specs) or
                                        self.server.enable_user_pilot and user_pilot.applies(job.specs))
            self.receive_psd(job.source)
            with self.server.lock:
                self.server.jobs[job.id] = job
                self.server.latest[owner] = job.id
                if previous and not previous.readers and not previous.staged:
                    self.server.remove_job(previous)
                accepted = True
                if staged:
                    job.message = "正在预检 PSD 并生成代表尺寸。"
                    self.server.pool.submit(review.render_stage, self.server, job, sorted(job.samples), {}, "samples")
                else:
                    self.server.pool.submit(self.server.produce, job)
        finally:
            with self.server.lock:
                self.server.uploading.discard(owner)
            if folder and not accepted:
                shutil.rmtree(folder, ignore_errors=True)
        self.send_json(202, job.snapshot())

    def review_action(self, action, job_id):
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if not 2 <= length <= 4096:
                raise ValueError("操作参数太长或为空。")
            body = json.loads(self.rfile.read(length))
            if not isinstance(body, dict):
                raise ValueError("操作参数无效。")
        except (ValueError, UnicodeError) as error:
            raise UploadError(422, str(error)) from error
        owner = self.get_owner()
        with self.server.lock:
            self.server.prune()
            job = self.server.jobs.get(job_id)
            if not job or job.owner != owner or not job.staged:
                raise UploadError(404, "任务已过期或不存在。")
            if action == "clarify":
                if not job.user_pilot or job.phase != "analysis_review":
                    raise UploadError(409, "当前任务没有待确认的图层。")
                clarification = body.get("clarification")
                if not isinstance(clarification, str) or not 1 <= len(clarification.strip()) <= 500:
                    raise UploadError(422, "请补充 1 到 500 字的图层说明。")
                pending = len(self.server.uploading) + sum(j.phase in ACTIVE for j in self.server.jobs.values())
                if pending >= MAX_ACTIVE:
                    raise UploadError(429, "队列已满，请稍后重试。")
                job.phase, job.message = "processing", "正在按图层说明重新分析。"
                job.revision += 1
                self.server.pool.submit(review.render_stage, self.server, job, sorted(job.samples | job.art.keys()), {},
                                        "samples", clarification=clarification.strip())
                self.send_json(202, job.snapshot())
                return
            if job.phase not in ("samples", "review"):
                raise UploadError(409, "请等待当前操作完成。")
            index = body.get("index")
            if action in ("approve", "redo") and (type(index) is not int or index not in job.art):
                raise UploadError(422, "请指定已生成的尺寸。")
            if action in ("approve", "redo") and body.get("version") != job.art[index][2]:
                raise UploadError(409, "这张成图已更新，请重新加载后操作。")
            if action == "approve":
                if type(body.get("approved")) is not bool:
                    raise UploadError(422, "审核状态无效。")
                if body["approved"]:
                    job.approved.add(index)
                else:
                    job.approved.discard(index)
                job.packaged = False
                job.revision += 1
            elif action in ("expand", "redo", "package"):
                pending = len(self.server.uploading) + sum(j.phase in ACTIVE for j in self.server.jobs.values())
                if pending >= MAX_ACTIVE:
                    raise UploadError(429, "队列已满，请稍后重试。")
                if action == "expand":
                    if job.phase != "samples" or not job.samples <= job.approved:
                        raise UploadError(409, "请先审核通过所有代表尺寸。")
                    indices = sorted(set(range(len(job.specs))) - job.art.keys())
                    if indices:
                        job.phase, job.message = "processing", "正在生成其余尺寸。"
                        self.server.pool.submit(review.render_stage, self.server, job, indices, {}, "review", "samples")
                    else:
                        job.phase, job.message = "review", "全部尺寸已生成，可以打包。"
                elif action == "redo":
                    try:
                        values = review.normalize_adjustments(body.get("adjustments"))
                    except ValueError as error:
                        raise UploadError(422, str(error)) from error
                    prior = job.phase
                    job.phase, job.message = "processing", "正在重做所选尺寸。"
                    job.packaged = False
                    self.server.pool.submit(review.render_stage, self.server, job, [index], {index: values}, prior)
                else:
                    if job.phase != "review" or not job.approved or job.readers:
                        raise UploadError(409, "请先审核通过至少一张，并等待当前下载完成。")
                    job.phase, job.message = "packaging", "正在核对并打包审核通过的成图。"
                    job.packaged = False
                    self.server.pool.submit(review.package_approved, self.server, job, sorted(job.approved))
                job.revision += 1
            else:
                raise UploadError(422, "操作无效。")
            snapshot = job.snapshot()
        self.send_json(200, snapshot)

    def basic_preview(self):
        with tempfile.TemporaryDirectory(dir=self.server.directory) as directory:
            source, output = Path(directory) / "source.psd", Path(directory) / "preview.png"
            self.receive_psd(source)
            if sys.platform == "darwin":
                result = subprocess.run(
                    ["/usr/bin/sips", "-s", "format", "png", str(source), "--out", str(output)],
                    capture_output=True, timeout=90,
                )
                if result.returncode or not output.is_file():
                    raise UploadError(422, "无法读取 PSD 合成画面。请启用 Photoshop 最大兼容性后另存。")
            else:
                try:
                    from PIL import Image
                    with Image.open(source) as image:
                        image.save(output)
                except ImportError as error:
                    raise UploadError(503, "Windows 基础适配需要 Pillow。站外推广延展可直接使用本机 Photoshop。") from error
                except OSError as error:
                    raise UploadError(422, "无法读取 PSD 合成画面。请启用 Photoshop 最大兼容性后另存。") from error
            self.stream_file(output, "image/png")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="渠道尺寸延展")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", default=0, type=int)
    parser.add_argument("--allow-network", action="append", default=[])
    parser.add_argument("--no-browser", action="store_true")
    parser.add_argument("--user-pilot", action="store_true", help="启用用户渠道 Codex 排版")
    args = parser.parse_args()
    host = ipaddress.IPv4Address(args.host)
    networks = tuple(ipaddress.IPv4Network(network) for network in args.allow_network)
    if not host.is_loopback and (not networks or not any(host in network for network in networks)):
        parser.error("内网模式必须绑定办公室网卡地址，并指定包含该地址的允许网段。")
    if any(not network.is_private or network.prefixlen < 16 for network in networks):
        parser.error("请输入办公室专用私有 IPv4 网段（CIDR 格式）。")
    with tempfile.TemporaryDirectory(prefix="luvme-campaign-") as folder, Server(
        folder, str(host), args.port, networks, enable_user_pilot=args.user_pilot,
    ) as server:
        url = f"http://{host}:{server.server_port}/"
        print(f"渠道尺寸延展 · {url}", flush=True)
        if not args.no_browser:
            threading.Thread(target=webbrowser.open, args=(url,), daemon=True).start()
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
