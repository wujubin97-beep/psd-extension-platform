"""Approved-preview workflow for channel artwork."""
from copy import copy
from pathlib import Path
import math
import os
import shutil
import tempfile
import time

import campaign
import user_pilot

ADJUSTMENTS = {
    "personX": (-15, 15), "personY": (-15, 15), "personScale": (85, 115),
    "copyX": (-15, 15), "copyY": (-15, 15), "offerScale": (75, 125),
}


def representative_indices(specs):
    groups = {}
    entries = list(enumerate(specs))
    measured = [(index, spec) for index, spec in entries if spec.get("layoutRule")]
    for index, spec in measured or entries:
        ratio = spec["width"] / spec["height"]
        if ratio >= 4 or ratio <= .35:
            group = "窄幅"
        elif ratio > 1.2:
            group = "横版"
        elif ratio < .85:
            group = "竖版"
        else:
            group = "方图"
        # Prefer a thin horizontal banner when both narrow orientations exist.
        if group not in groups or (group == "窄幅" and ratio >= 4 and
                                   specs[groups[group]]["width"] < specs[groups[group]]["height"]):
            groups[group] = index
    return set(groups.values())


def normalize_adjustments(values):
    if not isinstance(values, dict) or not values.keys() <= ADJUSTMENTS.keys():
        raise ValueError("调整字段无效。")
    for key, value in values.items():
        low, high = ADJUSTMENTS[key]
        if type(value) not in (int, float) or not math.isfinite(value) or not low <= value <= high:
            raise ValueError("调整值超出允许范围。")
    return values


def batch(job, specs):
    result = copy(job)
    result.directory = Path(tempfile.mkdtemp(prefix="render-", dir=job.directory))
    result.output = result.directory / "output"
    result.progress = result.directory / "progress.tsv"
    result.specs = specs
    result.original_preview = job.directory / "original.png"
    return result


def render_stage(server, job, indices, adjustments, next_phase, retry_phase=None, clarification=""):
    batches = []
    try:
        standard = [spec for spec in job.specs if spec.get("layoutRule")]
        if job.user_pilot and job.pilot_plan is None:
            with server.lock:
                job.message = "Codex 正在分析原稿图层与构图。"
            analysis = copy(job)
            analysis.specs = standard or job.specs
            job.pilot_plan = user_pilot.prepare(analysis, clarification)
        if job.user_pilot:
            with server.lock:
                job.message = "Photoshop 正在按已校验的 Codex 排版方案生成成图。"
        groups = {}
        for i in indices:
            analyzed = job.user_pilot and (not standard or bool(job.specs[i].get("layoutRule")))
            groups.setdefault(analyzed, []).append(i)
        results = {}
        for analyzed, selected in groups.items():
            work = batch(job, [dict(job.specs[i], adjustments=adjustments.get(i, job.adjustments.get(i, {})))
                               for i in selected])
            batches.append(work)
            if analyzed:
                user_pilot.render(work, job.pilot_plan)
            else:
                campaign.render(work)
            lines = [line.split("\t", 1) for line in work.lines()]
            if [pair[0] for pair in lines] != [spec["stem"] for spec in work.specs] or any(len(p) != 2 for p in lines):
                raise RuntimeError("Photoshop 的完成记录与本次尺寸不一致。")
            for i, spec, pair in zip(selected, work.specs, lines):
                for ext in campaign.output_formats(spec):
                    file = work.output / spec["channel"] / (spec["stem"] + "." + ext)
                    if campaign.dimensions(file) != (spec["width"], spec["height"]):
                        raise ValueError(f"输出尺寸有误：{file.name}")
                results[i] = (work.output, pair[1])
        with server.lock:
            for index, (folder, color) in results.items():
                previous = job.art.get(index)
                job.art[index] = (folder, color, job.revision + 1)
                if index in adjustments:
                    job.adjustments[index] = adjustments[index]
                job.approved.discard(index)
                if previous and not job.readers:
                    root = previous[0]
                    if all(entry[0] != root for entry in job.art.values()):
                        shutil.rmtree(root.parent, ignore_errors=True)
            job.phase = next_phase
            job.message = "请确认代表尺寸后生成其余成图。" if next_phase == "samples" else "逐张标记通过，然后生成交付 ZIP。"
            job.finished = time.monotonic()
            job.revision += 1
    except user_pilot.NeedsReview as error:
        for work in batches:
            shutil.rmtree(work.directory, ignore_errors=True)
        with server.lock:
            if adjustments:
                job.phase = retry_phase or next_phase
            else:
                job.phase = "analysis_review"
                job.pilot_plan = None
                job.packaged = False
            job.message = str(error)
            job.finished = time.monotonic()
            job.revision += 1
    except Exception as error:
        for work in batches:
            shutil.rmtree(work.directory, ignore_errors=True)
        with server.lock:
            job.phase = "error" if not job.art else (retry_phase or next_phase)
            job.message = f"本次渲染失败。{error}"
            job.finished = time.monotonic()
            job.revision += 1


def package_approved(server, job, indices):
    try:
        with tempfile.TemporaryDirectory(prefix="package-", dir=job.directory) as directory:
            work = copy(job)
            work.directory = Path(directory)
            work.output = work.directory / "output"
            work.specs = [job.specs[i] for i in indices]
            work.reviewed = True
            for index in indices:
                spec = job.specs[index]
                source = job.art[index][0] / spec["channel"]
                target = work.output / spec["channel"]
                target.mkdir(parents=True, exist_ok=True)
                for ext in campaign.output_formats(spec):
                    name = spec["stem"] + "." + ext
                    try:
                        os.link(source / name, target / name)
                    except OSError:
                        shutil.copyfile(source / name, target / name)
            report = campaign.package(work)
            (work.directory / campaign.ZIP_NAME).replace(job.directory / campaign.ZIP_NAME)
        with server.lock:
            job.packaged = True
            job.message = f"已打包 {len(indices)} 款审核通过的成图。{report}"
            job.phase = "review"
            job.finished = time.monotonic()
            job.revision += 1
    except Exception as error:
        with server.lock:
            job.phase = "review"
            job.message = f"打包失败。{error}"
            job.finished = time.monotonic()
            job.revision += 1
