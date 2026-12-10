#!/bin/zsh
cd -- "${0:h}" || exit 1
if [[ -f ./config.local.zsh ]]; then
    source ./config.local.zsh || exit 1
fi
: "${PSD_OFFICE_HOST:?请在 config.local.zsh 中填写办公室主机 IPv4}"
: "${PSD_OFFICE_PORT:?请在 config.local.zsh 中填写服务端口}"
: "${PSD_OFFICE_NETWORK:?请在 config.local.zsh 中填写允许访问的网段}"
python_bin="${PSD_PYTHON:-python3}"
bundled_python="${PSD_PYTHON_FALLBACK:-}"
if ! "$python_bin" -c 'from PIL import features; raise SystemExit(not features.check("webp"))' >/dev/null 2>&1 && [[ -x "$bundled_python" ]]; then
    python_bin="$bundled_python"
fi
pilot_codex="${PSD_PILOT_CODEX:-$(command -v codex)}"
if [[ ! -x "$pilot_codex" ]]; then
    print -u2 '没有找到 Codex 执行程序。请安装 CLI 或在 config.local.zsh 中填写其路径。'
    exit 1
fi
export PSD_PILOT_CODEX="$pilot_codex"
export PYTHONDONTWRITEBYTECODE=1
exec /usr/bin/caffeinate -i "$python_bin" server.py --host "$PSD_OFFICE_HOST" --port "$PSD_OFFICE_PORT" --allow-network "$PSD_OFFICE_NETWORK" --user-pilot --no-browser
