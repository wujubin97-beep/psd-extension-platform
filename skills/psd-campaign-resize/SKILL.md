---
name: psd-campaign-resize
description: 用本机 Photoshop 将 LUVME 活动主视觉 PSD 按站外推广渠道批量延展，输出分层 PSD、成图及可核验 ZIP。适用于已接入中控台的渠道延展任务与兼容主稿。
---

# LUVME 活动 PSD 延展

从中控台选择「渠道尺寸延展」，拖入 Photoshop 主稿。通过 [渠道配置](references/channels.json) 读取11 个渠道的 32 条尺寸规则。每条尺寸各做一款，适配源稿现有素材。只在用户直接要求时调整渠道配置或另做创意版本。

[主稿图层说明](references/master.md) 描述模板识别、可复用图层名和交付口径。若自动识别失败，先检查源稿结构，在工作副本中标记角色再试。保留源稿、原字形、样式与可编辑图层。现有 Logo 或 CTA 必须先确认角色，再决定该尺寸是否保留。Logo 选色以实际落点为准。

办公室同事从浏览器访问共享中控台，由主机上的 Photoshop 统一排队处理。单机模式也可从 Windows 或 macOS 启动。由 [渲染脚本](scripts/photoshop.jsx) 处理工作副本。审核通过的成图按渠道规定格式和所选补充格式打包，写完校验清单后才发布下载。先检查总览与渠道要求，再把 ZIP 交付给接收者。
