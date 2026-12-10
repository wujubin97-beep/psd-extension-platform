"""Run the campaign Photoshop skill and verify its delivery package."""
from hashlib import sha256
from pathlib import Path
import json
import re
import struct
import subprocess
import sys
import zipfile

SKILL = Path(__file__).resolve().parents[1]
SCRIPTS = SKILL / "scripts"
SPECS = json.loads((SKILL / "references/channels.json").read_text(encoding="utf-8"))
PRESETS = json.loads((SKILL / "references/presets.json").read_text(encoding="utf-8"))
LAYOUT_RULES = json.loads((SKILL / "references/layout-rules.json").read_text(encoding="utf-8"))
LAYOUT_VERSION = "字体与模特排版-v3.1"
HOME_RULES = {(750, 990): "home-mobile"}
STEM_INVALID = re.compile(r'[<>:"/\\|?*\x00-\x1f]')
ZIP_NAME = "站外推广延展.zip"
RULES_VERSION = "figma-渠道规格-v2.3"
IMAGE_MIME_TYPES = {"png": "image/png", "jpg": "image/jpeg", "webp": "image/webp"}


def specs_for(filename, preset=None):
    stem = STEM_INVALID.sub("_", Path(filename).stem).strip(" .")[:60] or "主视觉"
    if preset:
        group = PRESETS[preset]
        return [dict(spec, preset=preset, layoutRule=spec.get("layoutRule", spec["slot"]),
                     stem=f"{stem}_{spec['channel']}_{spec['width']}x{spec['height']}")
                for spec in group["specs"]]
    specs = []
    for spec in SPECS:
        result = dict(spec, stem=f"{stem}_{spec['channel']}_{spec['width']}x{spec['height']}")
        if spec["channel"] == "首页" and (size := (spec["width"], spec["height"])) in HOME_RULES:
            result["layoutRule"] = HOME_RULES[size]
        specs.append(result)
    return specs


def photoshop_command(script):
    if sys.platform == "darwin":
        return [
            "/usr/bin/osascript", "-e", "on run argv",
            "-e", "set jobSource to read (POSIX file (item 1 of argv)) as «class utf8»",
            "-e", "with timeout of 1800 seconds",
            "-e", 'tell application id "com.adobe.Photoshop" to do javascript jobSource',
            "-e", "end timeout", "-e", "end run", str(script),
        ]
    if sys.platform == "win32":
        return [
            "powershell.exe", "-NoLogo", "-NoProfile", "-NonInteractive", "-STA",
            "-ExecutionPolicy", "Bypass", "-File", str(SCRIPTS / "run-photoshop.ps1"),
            str(script),
        ]
    raise RuntimeError("此技能需要 Windows 或 macOS 本机 Photoshop。")


def delivery_formats(spec, selected=None):
    formats = ["psd", spec["format"]] if selected is None else list(selected)
    if spec.get("required_format"):
        formats.append(spec["required_format"])
    return list(dict.fromkeys(formats))


def output_formats(spec):
    return list(dict.fromkeys(["psd", spec["format"], *spec.get("delivery", [])]))


def webp_encoder():
    try:
        from PIL import Image, features
    except ImportError as error:
        raise RuntimeError("WebP 输出需要在中控台使用的 Python 环境中安装 Pillow。") from error
    if not features.check("webp"):
        raise RuntimeError("当前 Pillow 不支持 WebP 编码，请安装含 libwebp 的 Pillow。")
    return Image


def render(job):
    webp_specs = [spec for spec in job.specs if "webp" in output_formats(spec)]
    encoder = webp_encoder() if webp_specs else None
    job.output.mkdir()
    config = dict(
        source=job.source.as_posix(), output=job.output.as_posix(),
        progress=job.progress.as_posix(), specs=job.specs,
        originalPreview=getattr(job, "original_preview", None),
        whiteLogo=(SKILL / "assets/white.png").as_posix(),
        blackLogo=(SKILL / "assets/black.png").as_posix(),
    )
    if config["originalPreview"] is not None:
        config["originalPreview"] = config["originalPreview"].as_posix()
    # WebP-heavy site batches include several large canvases. Close the Photoshop
    # source and copies between groups before encoding the finished outputs.
    block_size = 4 if webp_specs else len(job.specs) or 1
    for offset in range(0, len(job.specs), block_size):
        specs = job.specs[offset:offset + block_size]
        run_photoshop(job, dict(config, specs=specs))

    for spec in webp_specs:
        stem = job.output / spec["channel"] / spec["stem"]
        png = stem.parent / (stem.name + ".png")
        webp = stem.parent / (stem.name + ".webp")
        with encoder.open(png) as source:
            profile = source.info.get("icc_profile")
            options = {"icc_profile": profile} if profile else {}
            source.save(webp, "WEBP", lossless=True, exact=True, **options)
        if "png" not in output_formats(spec):
            png.unlink()


def run_photoshop(job, config):
    script = job.directory / "job.jsx"
    script.write_text(
        "var campaignJob = " + json.dumps(config, ensure_ascii=True) + ";\n"
        + (SCRIPTS / "photoshop.jsx").read_text(encoding="utf-8"),
        encoding="utf-8-sig",
    )
    try:
        result = subprocess.run(photoshop_command(script), capture_output=True, timeout=1810)
    except subprocess.TimeoutExpired as error:
        raise RuntimeError("等待 Photoshop 超时。请检查 Photoshop 是否弹出对话框。") from error
    if result.returncode:
        reported = next((line[6:] for line in reversed(job.lines()) if line.startswith("ERROR\t")), "")
        detail = reported or result.stderr.decode("utf-8", errors="replace").strip()
        if reported:
            raise RuntimeError("Photoshop 已打开，主稿处理未完成。 " + reported[-800:])
        raise RuntimeError("无法完成 Photoshop 自动化。请检查 Photoshop 是否可响应。" + (" " + detail[-800:] if detail else ""))


def dimensions(file):
    if file.suffix == ".webp":
        with webp_encoder().open(file) as decoded:
            if decoded.format != "WEBP":
                raise ValueError(f"文件不是 WebP：{file.name}")
            return decoded.size
    with file.open("rb") as reader:
        if file.suffix == ".psd":
            header = reader.read(26)
            if len(header) == 26 and header.startswith(b"8BPS\x00\x01"):
                h, w = struct.unpack_from(">II", header, 14)
                return w, h
        elif file.suffix == ".png":
            header = reader.read(24)
            if len(header) == 24 and header.startswith(b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR"):
                return struct.unpack_from(">II", header, 16)
        elif reader.read(2) == b"\xff\xd8":
            while reader.read(1) == b"\xff":
                marker = reader.read(1)
                while marker == b"\xff":
                    marker = reader.read(1)
                if not marker or marker in (b"\xda", b"\xd9"):
                    break
                size = reader.read(2)
                if len(size) < 2 or int.from_bytes(size, "big") < 2:
                    break
                length = int.from_bytes(size, "big") - 2
                if marker in (b"\xc0", b"\xc1", b"\xc2") and length >= 5:
                    _, h, w = struct.unpack(">BHH", reader.read(5))
                    return w, h
                reader.seek(length, 1)
    raise ValueError(f"无法读出尺寸：{file.name}")


def verify_pixels(master, photo, image_module, image_chops, image_stat):
    with image_module.open(master) as psd, image_module.open(photo) as export:
        if photo.suffix in (".png", ".webp"):
            extrema = image_chops.difference(psd.convert("RGBA"), export.convert("RGBA")).getextrema()
            if any(high for _, high in extrema):
                raise ValueError(f"PSD 和无损成图像素不一致：{photo.name}")
        else:
            difference = image_chops.difference(psd.convert("RGB"), export.convert("RGB"))
            if max(image_stat.Stat(difference).mean) >= 3:
                raise ValueError(f"PSD 和 JPG 的差异超过压缩容差：{photo.name}")


def digest(stream):
    checksum = sha256()
    for chunk in iter(lambda: stream.read(1024 * 1024), b""):
        checksum.update(chunk)
    return checksum.hexdigest()


def package(job):
    try:
        from PIL import Image, ImageChops, ImageStat
    except ImportError:
        Image = None
    entries = {}
    for spec in job.specs:
        folder = job.output / spec["channel"]
        files = {ext: folder / (spec["stem"] + "." + ext)
                 for ext in output_formats(spec)}
        expected = spec["width"], spec["height"]
        delivery = spec.get("delivery", ["psd", spec["format"]])
        for ext, file in files.items():
            if dimensions(file) != expected:
                raise ValueError(f"成品尺寸不匹配：{file.name}")
            if Image is not None and ext != "psd":
                verify_pixels(files["psd"], file, Image, ImageChops, ImageStat)
            if ext in delivery:
                with file.open("rb") as stream:
                    entries[file.relative_to(job.output).as_posix()] = digest(stream)
    manifest = "".join(f"{value}  {name}\n" for name, value in entries.items()).encode("utf-8")
    report = ("已核对全部输出尺寸与 ZIP 内 SHA-256。" +
              (" 已解码比较 PSD 合成画面和对应成图。" if Image is not None else
               " 本机缺少 Pillow，此次验收未逐像素比较。"))
    partial = job.directory / "delivery.partial"
    with zipfile.ZipFile(partial, "w", compression=zipfile.ZIP_STORED) as archive:
        for name in entries:
            archive.write(job.output / name, name)
        archive.writestr("SHA256SUMS.txt", manifest)
        archive.writestr("核验结果.txt", report.encode("utf-8"))
        if getattr(job, "reviewed", False):
            summary = [f"渠道规则版本：{RULES_VERSION}"]
            if getattr(job, "preset", None):
                summary.append(f"活动预设：{PRESETS[job.preset]['name']}")
            plan = getattr(job, "pilot_plan", None)
            if plan and plan.get("standard") and any(spec.get("layoutRule") for spec in job.specs):
                summary.append(f"排版规则：{LAYOUT_VERSION} · {plan['classification']}")
            elif getattr(job, "user_pilot", False):
                workflow = "活动预设" if getattr(job, "preset", None) else "用户渠道试点"
                summary.append(f"排版：Codex {workflow}，经规则校验后由 Photoshop 渲染。")
            summary.append("本包包含以下人工标记通过的尺寸：")
            summary.extend(
                f"{spec['channel']} {spec.get('placement', '')} {spec['width']}×{spec['height']} · {', '.join(spec['delivery'])}"
                + (f" · {spec.get('cta_text', '无按钮')}" if spec.get("preset") else "")
                for spec in job.specs
            )
            archive.writestr("审核清单.txt", "\n".join(summary).encode("utf-8"))
    with zipfile.ZipFile(partial) as archive:
        for name, expected in entries.items():
            with archive.open(name) as stream:
                if digest(stream) != expected:
                    raise ValueError(f"ZIP 回读校验失败：{name}")
    partial.replace(job.directory / ZIP_NAME)
    return report
