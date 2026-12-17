/**
 * Active Learning Dataset Exporter for Smart Operation YOLO Models (Native / No Docker)
 * Extracts verified positives and false alarms (hard negatives) directly from PostgreSQL,
 * and writes per-model YOLO datasets with exact class IDs matching MODEL_REGISTRY:
 *   - face_mask: 0=with_mask, 1=without_mask, 2=mask_weared_incorrect
 *   - gloves:    0=gloves, 1=bare_hand
 *   - phone:     0=cell_phone
 */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const BASE_DIR = path.resolve(__dirname, '..');
const OUT_ROOT = path.join(BASE_DIR, 'data', 'active_learning');
const SNAPSHOT_ROOT = process.env.SNAPSHOT_STORAGE_DIR || path.join(BASE_DIR, 'storage', 'snapshots');
const SNAPSHOT_SUBDIRS = ['pinned', 'hot', 'warm'];

const MODELS = {
  face_mask: { 0: 'with_mask', 1: 'without_mask', 2: 'mask_weared_incorrect' },
  gloves: { 0: 'gloves', 1: 'bare_hand' },
  phone: { 0: 'cell_phone' },
};

function findSnapshot(snapshotUrl) {
  if (!snapshotUrl) return null;
  const snapId = path.basename(snapshotUrl.replace('/api/cameras/snapshot/', '').trim()).replace(/\.jpg$/i, '');
  if (!snapId) return null;
  for (const sub of SNAPSHOT_SUBDIRS) {
    for (const ext of ['.jpg', '.webp', '.png']) {
      const candidate = path.join(SNAPSHOT_ROOT, sub, `${snapId}${ext}`);
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return null;
}

function resolveModelAndClass(type, metadata) {
  let metaObj = {};
  try {
    metaObj = typeof metadata === 'string' ? JSON.parse(metadata) : (metadata || {});
  } catch {}
  const modelHint = (metaObj.model || '').toLowerCase();
  const statusHint = (metaObj.status || '').toUpperCase();
  const lowerType = (type || '').toLowerCase();

  if (modelHint === 'face_mask' || lowerType.includes('كمام') || lowerType.includes('mask')) {
    const cls = (statusHint === 'INCORRECT_MASK' || lowerType.includes('غير صحيح') || lowerType.includes('incorrect')) ? 2 : 1;
    return { model: 'face_mask', classIdx: cls };
  }
  if (modelHint === 'gloves' || lowerType.includes('قفاز') || lowerType.includes('يد مكشوفة') || lowerType.includes('glove')) {
    return { model: 'gloves', classIdx: 1 };
  }
  if (modelHint === 'phone' || lowerType.includes('هاتف') || lowerType.includes('phone')) {
    return { model: 'phone', classIdx: 0 };
  }
  return null;
}

function queryReviewedDetections() {
  const sql = `
    SELECT COALESCE(json_agg(t), '[]'::json) FROM (
      SELECT id, snapshot_url, bounding_boxes, type, metadata, feedback_type
      FROM detections
      WHERE feedback_type IN ('verified_positive', 'false_positive')
      ORDER BY detected_at DESC
    ) t;
  `;

  const env = { ...process.env };
  const args = ['-t', '-A', '-c', sql];

  if (process.env.DATABASE_URL) {
    args.unshift(process.env.DATABASE_URL);
  } else {
    env.PGPASSWORD = process.env.PGPASSWORD || process.env.DB_PASSWORD || '';
    args.unshift(
      '-h', process.env.PGHOST || '127.0.0.1',
      '-p', process.env.PGPORT || '5432',
      '-U', process.env.PGUSER || process.env.POSTGRES_USER || 'rased',
      '-d', process.env.PGDATABASE || process.env.POSTGRES_DB || 'rased'
    );
  }

  const rawJson = execFileSync('psql', args, { encoding: 'utf-8', env }).trim();
  return rawJson ? JSON.parse(rawJson) : [];
}

function exportFromDb() {
  console.log('[ACTIVE-LEARNING] Querying PostgreSQL for reviewed detections...');
  let rows = [];
  try {
    rows = queryReviewedDetections();
  } catch (err) {
    console.error('[ACTIVE-LEARNING] Failed to query PostgreSQL:', err.message);
    process.exitCode = 1;
    return;
  }

  if (!rows || rows.length === 0) {
    console.log('[ACTIVE-LEARNING] No reviewed samples found yet.');
    return;
  }

  const stats = {};
  for (const modelName of Object.keys(MODELS)) {
    fs.mkdirSync(path.join(OUT_ROOT, modelName, 'images', 'train'), { recursive: true });
    fs.mkdirSync(path.join(OUT_ROOT, modelName, 'labels', 'train'), { recursive: true });
    stats[modelName] = { positives: 0, negatives: 0, missing: 0 };
  }

  for (const row of rows) {
    const resolved = resolveModelAndClass(row.type, row.metadata);
    if (!resolved) continue;

    const { model, classIdx } = resolved;
    const srcImg = findSnapshot(row.snapshot_url);
    if (!srcImg) {
      stats[model].missing++;
      continue;
    }

    const ext = path.extname(srcImg) || '.jpg';
    const targetImg = path.join(OUT_ROOT, model, 'images', 'train', `${row.id}${ext}`);
    const targetTxt = path.join(OUT_ROOT, model, 'labels', 'train', `${row.id}.txt`);
    fs.copyFileSync(srcImg, targetImg);

    if (row.feedback_type === 'false_positive') {
      // Hard negative: empty label file teaches YOLO to ignore this false alarm
      fs.writeFileSync(targetTxt, '', 'utf-8');
      stats[model].negatives++;
    } else if (row.feedback_type === 'verified_positive') {
      let boxes = [];
      try {
        boxes = typeof row.bounding_boxes === 'string' ? JSON.parse(row.bounding_boxes) : (row.bounding_boxes || []);
      } catch {}

      const lines = [];
      for (const b of boxes) {
        const left = (b.x || 0) / 100.0;
        const top = (b.y || 0) / 100.0;
        const width = (b.width || 0) / 100.0;
        const height = (b.height || 0) / 100.0;
        if (width <= 0 || height <= 0) continue;
        const xc = Math.min(1.0, Math.max(0.0, left + width / 2.0));
        const yc = Math.min(1.0, Math.max(0.0, top + height / 2.0));
        lines.push(`${classIdx} ${xc.toFixed(6)} ${yc.toFixed(6)} ${Math.min(1, width).toFixed(6)} ${Math.min(1, height).toFixed(6)}`);
      }
      fs.writeFileSync(targetTxt, lines.join('\n'), 'utf-8');
      stats[model].positives++;
    }
  }

  for (const [modelName, names] of Object.entries(MODELS)) {
    const namesYaml = Object.entries(names).map(([k, v]) => `  ${k}: ${v}`).join('\n');
    const yaml = `# Smart Operation Active Learning Dataset (${modelName})
path: ${path.join(OUT_ROOT, modelName)}
train: images/train
val: images/train

names:
${namesYaml}
`;
    fs.writeFileSync(path.join(OUT_ROOT, modelName, 'dataset.yaml'), yaml, 'utf-8');
  }

  console.log('[ACTIVE-LEARNING] Export complete:');
  for (const [m, s] of Object.entries(stats)) {
    console.log(`  - ${m}: ${s.positives} verified positives, ${s.negatives} hard negatives, ${s.missing} missing images`);
  }
}

if (require.main === module) {
  exportFromDb();
}

module.exports = { exportFromDb };
