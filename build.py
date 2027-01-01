"""src/ から Chrome版・Firefox版を dist/ に作る。使い方: py build.py"""
import json, shutil, struct, zipfile, zlib
from pathlib import Path

ROOT = Path(__file__).parent
SRC, DIST = ROOT / "src", ROOT / "dist"


def icon(size):
    """アイコン(角丸の四角に「目に斜線」)をPNGで描く"""
    S = 4
    def inside(x, y):
        x, y = x / size, y / size
        r = 0.2
        cx, cy = min(max(x, r), 1 - r), min(max(y, r), 1 - r)
        if (x - cx) ** 2 + (y - cy) ** 2 > r * r:
            return None
        d = abs(x - y) / 2 ** 0.5
        if 0.17 < x < 0.83 and d < 0.045:
            return 255
        if d < 0.095:
            return 0
        lens = ((x - .5) ** 2 + (y - .72) ** 2) ** .5, ((x - .5) ** 2 + (y - .28) ** 2) ** .5
        edge = max(lens)
        if 0.375 < edge < 0.455 or ((x - .5) ** 2 + (y - .5) ** 2) ** .5 < 0.1:
            return 255
        return 0
    rows = b""
    for py in range(size):
        rows += b"\0"
        for px in range(size):
            acc, white = 0, 0
            for sy in range(S):
                for sx in range(S):
                    v = inside(px + (sx + .5) / S, py + (sy + .5) / S)
                    if v is not None:
                        acc += 1; white += v
            w = white / acc / 255 if acc else 0
            rows += bytes(round(c + (255 - c) * w) for c in (38, 48, 58)) + bytes([round(255 * acc / S / S)])
    chunk = lambda t, d: struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d))
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(rows, 9)) + chunk(b"IEND", b"")


def firefox(m):
    """Chrome用のmanifestをFirefox用に変える"""
    m = json.loads(json.dumps(m))
    m.pop("minimum_chrome_version")
    # Firefoxにはフォルダーを選ぶ機能がないので、ダウンロード機能で保存先のフォルダーを指定する
    m["permissions"].append("downloads")
    # 横に出すメニューは、Chromeの「サイドパネル」の代わりに「サイドバー」を使う
    m["permissions"].remove("sidePanel")
    m["sidebar_action"] = {"default_title": m["name"], "default_panel": m.pop("side_panel")["default_path"],
                           "default_icon": m["action"]["default_icon"], "open_at_install": False}
    m["background"] = {"scripts": ["common.js", "thumb.js", "background.js"]}
    m["browser_specific_settings"] = {"gecko": {
        "id": "booth-filter@local.extension",
        "strict_min_version": "128.0",
        "data_collection_permissions": {"required": ["none"]},
    }}
    return m


def main():
    (SRC / "icons").mkdir(exist_ok=True)
    for s in (16, 48, 128):
        p = SRC / "icons" / f"{s}.png"
        if not p.exists():
            p.write_bytes(icon(s))
    base = json.loads((ROOT / "manifest.json").read_text(encoding="utf8"))
    for name, manifest in (("chrome", base), ("firefox", firefox(base))):
        out = DIST / name
        if out.exists():
            shutil.rmtree(out)
        shutil.copytree(SRC, out)
        # 横に固定するメニューは、ポップアップと同じ画面に簡易リストを足したもの
        page = (SRC / "popup.html").read_text(encoding="utf8")
        (out / "side.html").write_text(page.replace("<body>", '<body class="side">'), encoding="utf8")
        (out / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf8")
        with zipfile.ZipFile(DIST / f"booth-hide-filter-{name}.zip", "w", zipfile.ZIP_DEFLATED) as z:
            for f in sorted(out.rglob("*")):
                if f.is_file():
                    z.write(f, f.relative_to(out).as_posix())
        print("dist/" + name)


main()
