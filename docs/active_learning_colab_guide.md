# دليل تدريب وتحسين النماذج (Active Learning) عبر Google Colab

هذا الدليل يشرح كيفية الاستفادة من حالات الرصد المراجَعة في صفحة **سجل المخالفات والأحداث** (`https://smartoperation.tech/detections`) لإعادة تدريب نماذج الذكاء الاصطناعي (`face_mask`، `gloves`، `phone`) بسرعة على **Google Colab (GPU مجاني)** ثم رفعها إلى سيرفر الإنتاج.

---

## 1. روتين مراجعة الحالات على المنصة

قبل التصدير والتدريب، راجع اللقطات داخل `https://smartoperation.tech/detections`:

- **مخالفة حقيقية واضحة:** اضغط **اعتماد وتأكيد** (`verified_positive`) ← يُصدّر مع مربع التحديد (Bounding Box) لتثبيت الرصد الصحيح.
- **إنذار كاذب:** اضغط **إنذار كاذب (تصحيح)** (`false_positive`) ← يُصدّر بملف تسمية فارغ (Hard Negative) لتدريب النموذج على تجاهل هذه الأخطاء.
- **لقطة مهزوزة أو غير واضحة:** احذفها أو اتركها دون مراجعة حتى لا تُضعف دقة النموذج.

> **نصيحة:** يُفضّل جمع ما لا يقل عن **50–100 عينة** (مزيج من الحالات المؤكدة والإنذارات الكاذبة) قبل تشغيل دورة تدريب جديدة لكل نموذج.

---

## 2. تصدير العينات وضغطها على السيرفر

على السيرفر (بمستخدم `smartoperation`):

```bash
cd ~/htdocs/smartoperation.tech
DB_PASSWORD="rased_smartop_db" node scripts/export_active_dataset.js
tar -czf ~/active_learning.tar.gz -C data active_learning
ls -lh ~/active_learning.tar.gz
```

يقوم سكريبت `scripts/export_active_dataset.js` تلقائياً بإنشاء مجلد مستقل لكل نموذج داخل `data/active_learning/` بأرقام الفئات الصحيحة:
- `face_mask`: `0: with_mask`, `1: without_mask`, `2: mask_weared_incorrect`
- `gloves`: `0: gloves`, `1: bare_hand`
- `phone`: `0: cell_phone`

---

## 3. تنزيل العينات على جهازك المحلي

من تيرمينال جهازك المحلي:

```bash
scp smartoperation@201.58.238.1:~/active_learning.tar.gz ~/Desktop/
```

كما جهّز ملف الأوزان الأساسي (`.pt`) للنموذج الذي تريد تحسينه (لعمل Fine-Tuning بدلاً من التدريب من الصفر):
- **الكمامة (`face_mask`):** `computer-vision/face_mask/weights/best.pt`
- **القفازات (`gloves`):** `computer-vision/gloves/weights/best.pt` *(أو `computer-vision/gloves/results/gloves_finetune/gloves_run/weights/best.pt`)*
- **الهاتف (`phone`):** `computer-vision/phone_detection/weights/best.pt`

---

## 4. التدريب على Google Colab (GPU)

1. افتح https://colab.research.google.com واضغط **New Notebook**.
2. من القائمة العلوية: **Runtime → Change runtime type → T4 GPU → Save**.
3. من أيقونة المجلد على اليسار، ارفع الملفين:
   - `active_learning.tar.gz`
   - ملف الـ `best.pt` للنموذج المستهدف، وأعد تسميته إلى `base_<MODEL_NAME>.pt` (مثال: `base_face_mask.pt`).
4. الصق الكود التالي في خلية وشغّله (غيّر `MODEL_NAME` فقط):

```python
import re
from ultralytics import YOLO

# 1. تثبيت المكتبات المطلوبة (نفّذ هذا السطر أولاً إذا لم تكن مثبتة)
# !pip install -q ultralytics onnx onnxslim

# 2. فك ضغط العينات
# !tar -xzf /content/active_learning.tar.gz -C /content/

# 3. تحديد النموذج وتحديث المسار داخل dataset.yaml
MODEL_NAME = "face_mask"  # الخيارات: face_mask | gloves | phone
BASE_PT = f"/content/base_{MODEL_NAME}.pt"
YAML_PATH = f"/content/active_learning/{MODEL_NAME}/dataset.yaml"

with open(YAML_PATH, "r", encoding="utf-8") as f:
    text = f.read()
text = re.sub(r"^path:.*$", f"path: /content/active_learning/{MODEL_NAME}", text, flags=re.M)
with open(YAML_PATH, "w", encoding="utf-8") as f:
    f.write(text)

print(open(YAML_PATH, encoding="utf-8").read())

# 4. التدريب (Fine-Tuning بمعدل تعلم منخفض للحفاظ على المعرفة السابقة)
model = YOLO(BASE_PT)
model.train(
    data=YAML_PATH,
    epochs=30,
    imgsz=640,
    batch=16,
    lr0=0.0005,
    lrf=0.05,
    freeze=10,       # تثبيت الطبقات الأولى لتجنب نسيان التدريب القديم
    patience=10,
    project="/content/runs",
    name=f"{MODEL_NAME}_ft",
    exist_ok=True,
)

# 5. التصدير إلى ONNX بنفس إعدادات المشروع
best_model = YOLO(f"/content/runs/{MODEL_NAME}_ft/weights/best.pt")
onnx_path = best_model.export(format="onnx", imgsz=640, opset=18, simplify=True)
print("Exported ONNX:", onnx_path)
```

> **ملاحظة في Colab:** قم بتشغيل سطري `!pip install -q ultralytics onnx onnxslim` و `!tar -xzf /content/active_learning.tar.gz -C /content/` في خلية سابقة قبل الكود (أو أزل علامة `#` من أمامهما).

بعد انتهاء التدريب، افتح المسار التالي من قائمة الملفات في Colab:
`/content/runs/<MODEL_NAME>_ft/weights/`

وحمّل الملفين إلى جهازك:
- `best.onnx` (أعد تسميته إلى `face_mask.onnx` أو `gloves.onnx` أو `phone.onnx`).
- `best.pt` (احتفظ به مكان ملف الأوزان الأساسي للبناء عليه في الدورات القادمة).

---

## 5. نشر النموذج الجديد على السيرفر (مع نسخة احتياطية)

> استبدل `face_mask.onnx` باسم النموذج الذي قمت بتدريبه.

1. **على السيرفر** — خذ نسخة احتياطية من النموذج الحالي أولاً:
   ```bash
   cp ~/htdocs/smartoperation.tech/services/server-ai/models/face_mask.onnx \
      ~/htdocs/smartoperation.tech/services/server-ai/models/face_mask.onnx.bak
   ```

2. **من جهازك المحلي** — ارفع النموذج الجديد:
   ```bash
   scp ~/Desktop/face_mask.onnx \
       smartoperation@201.58.238.1:~/htdocs/smartoperation.tech/services/server-ai/models/face_mask.onnx
   ```

3. **على السيرفر** — أعد تشغيل محرك الذكاء الاصطناعي وتأكد من تحميله في السجل:
   ```bash
   pm2 restart saqr-ai && sleep 4 && pm2 logs saqr-ai --lines 15 --nostream
   ```

### التراجع للنسخة القديمة (Rollback)
في حال لاحظت أي تراجع في دقة النسخة الجديدة:

```bash
cd ~/htdocs/smartoperation.tech/services/server-ai/models
mv face_mask.onnx.bak face_mask.onnx
pm2 restart saqr-ai
```
