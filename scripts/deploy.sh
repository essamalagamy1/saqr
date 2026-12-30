#!/usr/bin/env bash
# Smart Operation — Smart Automated Server Deployment Script (Native / PM2 / No Docker)
set -euo pipefail

export PATH="/usr/local/go/bin:/usr/local/bin:/usr/bin:/bin:$PATH"

PROJECT_DIR="${SAQR_DIR:-$HOME/htdocs/smartoperation.tech}"
FORCE_ALL="${FORCE_ALL:-false}"
SNAPSHOT_DIR="$PROJECT_DIR/storage/snapshots"

echo "=========================================================="
echo "   Smart Operation — بدء التحديث الذكي للسيرفر"
echo "=========================================================="
echo "📍 الخادم: $(hostname) | المسار: $PROJECT_DIR"
echo "🕒 الوقت: $(date)"

if [ ! -d "$PROJECT_DIR/.git" ]; then
  echo "❌ خطأ: المجلد $PROJECT_DIR ليس مستودع Git!"
  exit 1
fi

cd "$PROJECT_DIR"

OLD_REV="$(git rev-parse HEAD)"

echo "📥 1) سحب أحدث كود من GitHub (main)..."
git fetch --depth 20 origin main 2>/dev/null || git fetch origin main
git reset --hard origin/main

NEW_REV="$(git rev-parse HEAD)"

if [ "$OLD_REV" = "$NEW_REV" ] && [ "$FORCE_ALL" != "true" ]; then
  echo "ℹ️  لا توجد تغييرات جديدة في الكود ($NEW_REV)."
  pm2 status
  exit 0
fi

# Collect changed files; if shallow clone cannot diff OLD_REV, rebuild all
if [ "$FORCE_ALL" = "true" ] || ! CHANGED_FILES="$(git diff --name-only "$OLD_REV" "$NEW_REV" 2>/dev/null)"; then
  echo "⚠️  سيتم تحديث كافة الخدمات (Force أو diff غير متاح)."
  CHANGED_FILES=$'apps/api/\napps/api/pkg/database/migrations/\napps/web/\napps/web/package-lock.json\nservices/server-ai/\nservices/server-ai/package-lock.json'
else
  echo "📝 الملفات المتغيرة:"
  echo "$CHANGED_FILES" | sed 's/^/   - /'
fi

has_change() {
  echo "$CHANGED_FILES" | grep -qE "$1"
}

# Always ensure snapshot directories exist
mkdir -p "$SNAPSHOT_DIR"/{hot,warm,cold,pinned}

# 2) Database migrations (only if changed and DB_PASSWORD is supplied)
if has_change '^apps/api/pkg/database/migrations/'; then
  echo "🗄️  2) تم رصد تعديل في Migrations قاعدة البيانات..."
  if [ -n "${DB_PASSWORD:-}" ]; then
    PG_USER="${POSTGRES_USER:-rased}"
    PG_DB="${POSTGRES_DB:-rased}"
    for f in apps/api/pkg/database/migrations/*.up.sql; do
      [ -f "$f" ] || continue
      echo "   → تشغيل $f"
      PGPASSWORD="$DB_PASSWORD" psql -h 127.0.0.1 -U "$PG_USER" -d "$PG_DB" -f "$f" >/dev/null 2>&1 || true
    done
    PGPASSWORD="$DB_PASSWORD" psql -h 127.0.0.1 -U "$PG_USER" -d "$PG_DB" -v ON_ERROR_STOP=1 -c "
      ALTER TABLE detections
        ADD COLUMN IF NOT EXISTS feedback_type VARCHAR(30) DEFAULT 'unreviewed',
        ADD COLUMN IF NOT EXISTS training_status VARCHAR(30) DEFAULT 'pending',
        ADD COLUMN IF NOT EXISTS review_notes TEXT DEFAULT '';" >/dev/null
    echo "✅ تم تحديث قاعدة البيانات."
  else
    echo "⚠️  تم تخطي الـ migrations لأن DB_PASSWORD غير معرف في البيئة."
  fi
fi

# 3) Go API
if has_change '^apps/api/'; then
  echo "⚙️  3) إعادة بناء وتشغيل Go API..."
  cd "$PROJECT_DIR/apps/api"
  go build -o bin/server ./cmd/server
  chmod +x bin/server
  pm2 restart saqr-api --update-env
  echo "✅ تم تحديث saqr-api."
fi

# 4) Next.js Web Dashboard
if has_change '^apps/web/'; then
  echo "🌐 4) تحديث واجهة الويب (Next.js)..."
  cd "$PROJECT_DIR/apps/web"
  if has_change '^apps/web/package(-lock)?\.json'; then
    echo "   → تثبيت الحزم المحدثة (npm install)..."
    npm install --no-audit --no-fund
  fi

  if [ "${PREBUILT_WEB:-false}" = "true" ] && [ -f "$PROJECT_DIR/apps/web/.next.tar.gz" ]; then
    echo "   → استلام حزمة .next الجاهزة من GitHub Actions (بدون ضغط على السيرفر)..."
    rm -rf .next_new .next_old
    mkdir -p .next_new
    tar -xzf .next.tar.gz -C .next_new --strip-components=1
    [ -d .next ] && mv .next .next_old
    mv .next_new .next
    rm -rf .next_old .next.tar.gz
    SNAPSHOT_STORAGE_DIR="$SNAPSHOT_DIR" pm2 restart saqr-web --update-env
    echo "✅ تم تحديث saqr-web في ثوانٍ (Prebuilt)."
  else
    echo "   → تنظيف أي عملية بناء قديمة معلّقة وإيقاف saqr-ai مؤقتاً..."
    pkill -f "next build" 2>/dev/null || true
    AI_WAS_STOPPED=false
    resume_ai() {
      if [ "$AI_WAS_STOPPED" = "true" ]; then
        pm2 start saqr-ai >/dev/null 2>&1 || pm2 restart saqr-ai --update-env >/dev/null 2>&1 || true
        AI_WAS_STOPPED=false
      fi
    }
    trap resume_ai EXIT
    if pm2 describe saqr-ai >/dev/null 2>&1; then
      pm2 stop saqr-ai >/dev/null 2>&1 || true
      AI_WAS_STOPPED=true
    fi
    echo "   → بناء نسخة الإنتاج (npm run build)..."
    NEXT_TELEMETRY_DISABLED=1 NODE_OPTIONS="--max-old-space-size=3072" SNAPSHOT_STORAGE_DIR="$SNAPSHOT_DIR" npm run build
    SNAPSHOT_STORAGE_DIR="$SNAPSHOT_DIR" pm2 restart saqr-web --update-env
    resume_ai
    trap - EXIT
    echo "✅ تم تحديث saqr-web."
  fi
fi

# 5) Server AI Engine
if has_change '^services/server-ai/'; then
  echo "🤖 5) تحديث محرك الذكاء الاصطناعي (server-ai)..."
  cd "$PROJECT_DIR/services/server-ai"
  if has_change '^services/server-ai/package(-lock)?\.json'; then
    echo "   → تثبيت الحزم المحدثة (npm install)..."
    npm install --no-audit --no-fund
  fi
  pm2 restart saqr-ai --update-env
  echo "✅ تم تحديث saqr-ai."
fi

pm2 save >/dev/null
echo "=========================================================="
echo "✅ اكتمل التحديث بنجاح! ($NEW_REV)"
echo "=========================================================="
pm2 status
