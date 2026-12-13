"""بديل `render/production.mjs` في الاختبارات (صورة الاختبار بلا Node ولا متصفح): يقرأ ملف المهمة نفسه ويكتب في مجلد
المهمة ما يكتبه القالب، بألوان يتعرّف عليها الاختبار: المقدّمة زرقاء داكنة والخاتمة خضراء فاتحة (ProRes بعدد إطاراتها)،
والشعار صندوق أحمر، والشريط السفلي أخضر، وكل جملة ترجمة صندوق أزرق، وطبقة الغلاف صندوق أرجواني، وبطاقة التحذير صفراء
معتمة. العنوان «OVERFLOW» يخرج بالرمز 3 كما يفعل القالب، و«CRASH» يفشل بغيره."""

import json
import subprocess
import sys

SIZES = {"vertical": (1080, 1920), "horizontal": (1920, 1080)}
# الصناديق: (اللون، x، y، العرض، الارتفاع)
LOGO = ("red", 40, 40, 160, 80)
LOWER = ("0x00FF00", 40, 400, 200, 100)
CAPTION = ("blue", 300, 1000, 200, 100)
COVER = ("magenta", 60, 600, 240, 120)

job = json.load(open(sys.argv[1], encoding="utf-8"))
if job["title"] == "OVERFLOW":
    sys.stderr.write("title_overflow\n")
    sys.exit(3)
if job["title"] == "CRASH":
    sys.stderr.write("production_failed Error\n")
    sys.exit(1)
assert job["aspect"] in SIZES and job["fps"] in (25, 30) and job["template"] in ("news_report", "vertical_story")
W, H = SIZES[job["aspect"]]
fps = job["fps"]
out = job["outputs"]


def ff(*args: str) -> None:
    subprocess.run(["ffmpeg", "-hide_banner", "-nostdin", "-loglevel", "error", "-y", *args], check=True)


def still(path: str, box: tuple, opaque: str | None = None) -> None:
    color, x, y, w, h = box
    base = f"color={opaque}:s={W}x{H}" if opaque else f"color=black@0:s={W}x{H}"
    ff("-filter_complex", f"{base},format=rgba[t];color={color}:s={w}x{h},format=rgba[b];[t][b]overlay={x}:{y}",
       "-frames:v", "1", "-pix_fmt", "rgba", path)


def piece(path: str, color: str, frames: int) -> None:
    ff("-f", "lavfi", "-i", f"color={color}:s={W}x{H}:r={fps}", "-frames:v", str(frames),
       "-c:v", "prores_ks", "-profile:v", "4444", "-pix_fmt", "yuv444p10le",
       "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", path)


still(out["logo"], LOGO)
still(out["cover"], COVER)
if out["lowerThird"]:
    assert job["title"]
    still(out["lowerThird"], LOWER)
if out["warning"]:
    still(out["warning"], ("black", 0, 0, 2, 2), opaque="yellow")
for c in out["captions"]:
    assert 1 <= len(c["lines"]) <= 2
    still(c["out"], CAPTION)
piece(out["intro"], "0x203050", job["frames"]["intro"])
piece(out["outro"], "0x80C060", job["frames"]["outro"])
