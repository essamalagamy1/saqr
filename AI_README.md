# Smart Operation — دليل تطوير وتحسين نماذج الذكاء الاصطناعي (AI & Computer Vision)

مرحباً بك في برانش **`ai-models`** الخاص بتطوير وتحسين نماذج الرؤية الحاسوبية (Computer Vision) في منصة **Smart Operation**.

---

## 1. نبذة عن المشروع وكيف يعمل؟

**Smart Operation** هي منصة مراقبة وتحليل بصري ذكي (AI Video Analytics SaaS) مخصصة للمطاعم والمنشآت الغذائية، تراقب كاميرات الـ CCTV في الفروع لرصد 3 مخالفات أساسية في الوقت الفعلي:

1. **عدم ارتداء الكمامة أو ارتداؤها بشكل خاطئ** (`face_mask.onnx`)
2. **العمل بدون قفازات / الأيدي المكشوفة** (`gloves.onnx`)
3. **استخدام الهاتف المحمول أثناء العمل** (`phone.onnx`)

### مسار العمل (Pipeline) باختصار:
```
كاميرات الفرع (RTSP/DVR)
   ↓ (تطبيق الويندوز Edge Agent يرفع فريمات JPEG)
سيرفر المنصة (Next.js + Go API)
   ↓ (محرك services/server-ai يسحب الفريمات ويحللها)
AIEngine (ONNX Runtime CPU/GPU)
   ├─ 1. coco_yolo26n.onnx → اكتشاف الأشخاص (person) والهواتف
   ├─ 2. face_mask.onnx / gloves.onnx / phone.onnx → فحص الفريم الكامل + قصّ منطقة الشخص (Person-ROI Zoom)
   ├─ 3. فلاتر التحقق البصري (منطقة الوجه، الكمامة السوداء، لون القفازات، تصفية الأبعاد)
   └─ 4. DetectionPipeline + MultiCameraTracker (ByteTrack + تأكيد عبر فريمين + Cooldown)
   ↓
تسجيل المخالفة باللقطة والـ Bounding Boxes في المنصة
```

---

## 2. الملفات التي ستعمل عليها (نطاقك فقط)

يُرجى حصر تعديلاتك داخل هذه المسارات فقط، **وعدم تعديل** مجلدات `apps/` أو `.github/` أو `infrastructure/`:

### أ) محرك الرصد والاستدلال (`services/server-ai/`)
- `services/server-ai/models/` — نماذج الإنتاج بصيغة ONNX:
  - `coco_yolo26n.onnx` (نموذج الأشخاص الأساسي)
  - `face_mask.onnx` (نموذج الكمامات)
  - `gloves.onnx` (نموذج القفازات والأيدي المكشوفة)
  - `phone.onnx` (نموذج الهاتف المحمول)
  - `studio_manifest.json` (بيانات الإصدار والدقة)
- `services/server-ai/src/ai-engine.js` — تحميل نماذج ONNX، فك التنسور، Person-ROI Zoom، وفلاتر التحقق (الكمامة السوداء، ألوان القفازات، حدود الوجه/اليد).
- `services/server-ai/src/detection-pipeline.js` — منطق اعتماد المخالفات، التأكيد الزمني (Temporal Consensus)، وفترة الانتظار (`cooldown`).
- `services/server-ai/src/tracker.js` — تتبّع الأشخاص (`MultiCameraTracker`).

### ب) بيئة التدريب والداتاسيت (`computer-vision/` و `scripts/`)
- `computer-vision/face_mask/` — أوزان (`weights/best.pt`)، إعدادات، وسكريبتات نموذج الكمامة.
- `computer-vision/gloves/` — أوزان وإعدادات نموذج القفازات.
- `computer-vision/phone_detection/` — أوزان وإعدادات نموذج الهاتف.
- `computer-vision/shared/` — أدوات التحقق من الداتاسيت والعتاد.
- `scripts/train_*.py` — سكريبتات التدريب والـ Fine-Tuning (`train_custom_studio.py`, `train_black_mask_model.py`, `train_gloves_model.py`, `train_cctv_phone.py`).
- `scripts/studio_infer.js` و `scripts/benchmark_onnx.js` — أدوات اختبار الموديلات على صور محلية.
- `docs/active_learning_colab_guide.md` — دليل التدريب على Google Colab باستخدام عينات الإنتاج.

---

## 3. عقد التصدير الإلزامي (ONNX Contract)

لضمان عمل أي نموذج جديد مباشرة على سيرفر الإنتاج بدون كسر الكود، يجب الالتزام تماماً بما يلي:

1. **إعدادات التصدير من Ultralytics YOLO:**
   ```python
   model.export(format="onnx", imgsz=640, opset=18, simplify=True)
   ```
2. **شكل المخرجات (Output Tensor Shape):** `[1, 4 + numClasses, 8400]` (نفس صيغة YOLO القياسية بدون NMS داخلي `end2end=False` إذا كانت النسخة تدعمه).
3. **أسماء الملفات داخل `services/server-ai/models/`:**
   - `face_mask.onnx`
   - `gloves.onnx`
   - `phone.onnx`
4. **ترتيب الفئات (Class IDs) — ثابت ولا يُغيّر:**
   | النموذج | Class 0 | Class 1 | Class 2 |
   |---|---|---|---|
   | `face_mask.onnx` | `with_mask` | `without_mask` | `mask_weared_incorrect` |
   | `gloves.onnx` | `gloves` | `bare_hand` | — |
   | `phone.onnx` | `cell_phone` | — | — |
5. احتفظ بملف الأوزان `.pt` المقابل داخل `computer-vision/<model>/weights/best.pt` مع كل تحديث للـ `.onnx`.

---

## 4. أولويات التحسين الحالية (التحديات الميدانية)

بيئة العمل هي **كاميرات سقف CCTV بدقة 640×360 أو 720p** داخل مطابخ وكاشير، وأهم نقاط التحسين المطلوبة حالياً:

1. **نموذج القفازات (`gloves.onnx`) — أولوية قصوى:**
   - الأيدي في كاميرات السقف صغيرة الحجم وغالباً يرتدي العمال **أكمام زرقاء** مع أيدٍ مكشوفة، والموديل الحالي يعطي ثقة منخفضة جداً على الأيدي البعيدة.
   - المطلوب: Fine-tuning على صور CCTV حقيقية من الفروع + تحسين منطق قصّ اليد/الشخص في `ai-engine.js`.
2. **نموذج الكمامة (`face_mask.onnx`):**
   - الزي الرسمي للعمال غالباً **أسود بالكامل (تيشيرت أسود + كاب أسود + كمامة سوداء)**.
   - المطلوب: تقليل الإنذارات الكاذبة على الكمامة السوداء من الزاوية الجانبية، وعلى مؤخرة الرأس/الرقبة أو الأيدي المرفوعة.
3. **نموذج الهاتف (`phone.onnx`):**
   - تحسين رصد الهواتف الممسوكة أفقياً أو ذات الشاشات المضيئة في منطقة الصدر/الكاشير بدون إنذارات كاذبة على أجهزة الدفع أو الأوراق.

---

## 5. التشغيل والاختبار محلياً

### تثبيت حزم محرك الـ AI (Node.js 20+):
```bash
cd services/server-ai
npm install
```

### اختبار النماذج على أي صورة محلية (بدون الحاجة لتشغيل السيرفر):
```bash
node scripts/studio_infer.js --image /path/to/test_frame.jpg --model face_mask
node scripts/studio_infer.js --image /path/to/test_frame.jpg --model gloves
node scripts/studio_infer.js --image /path/to/test_frame.jpg --model phone
```

### قياس سرعة الاستدلال (Benchmark):
```bash
node scripts/benchmark_onnx.js
```

> **ملاحظة أداء:** سيرفر الإنتاج يعمل حالياً على CPU (بدون GPU)، لذا يُفضّل الحفاظ على حجم النماذج خفيفاً (فئة `nano` / `~10MB`) لضمان سرعة الفحص عبر عشرات الكاميرات.

---

## 6. طريقة تسليم التعديلات (Git Workflow)

1. اسحب البرانش:
   ```bash
   git checkout ai-models
   git pull origin ai-models
   ```
2. نفّذ تعديلاتك واختبرها محلياً على صور حقيقية وتأكد من عدم وجود أخطاء syntax (`node -c services/server-ai/src/ai-engine.js`).
3. ارفع التعديلات على `ai-models`:
   ```bash
   git add services/server-ai computer-vision scripts
   git commit -m "ai: improve gloves/mask/phone detection accuracy"
   git push origin ai-models
   ```
4. افتح **Pull Request** من `ai-models` إلى `main` مع ملخص بسيط بنتائج الاختبار قبل وبعد التعديل (الدقة وسرعة الاستدلال)، ليقوم مدير المشروع بمراجعته وعمل Merge (والنشر على السيرفر يتم تلقائياً عبر GitHub Actions بعد الـ Merge).
