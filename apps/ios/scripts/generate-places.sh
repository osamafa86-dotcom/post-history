#!/usr/bin/env bash
# ينسخ قائمة الأماكن من العقد (contracts/places/palestine.json) لقطةً مضمّنة في MaterialsCore كما هي بايتًا ببايت (ADR 0126):
# أول تشغيل بلا شبكة يختار من القائمة، ثم `GET /places` يحدّثها بـ ETag. يُشغَّل بعد كل تغيير في ملف العقد؛ واختبار
# PlacesSnapshotTests (swift test في وظيفتي iOS في CI) يفشل إن ابتعدت اللقطة عنه. لا تُعدَّل اللقطة يدويًا.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
SRC="$HERE/../../../contracts/places/palestine.json"
OUT="$HERE/../Packages/PostHistoryKit/Sources/MaterialsCore/Resources/palestine-places.json"
mkdir -p "$(dirname "$OUT")"
cp "$SRC" "$OUT"
echo "copied $(basename "$SRC") into $OUT"
