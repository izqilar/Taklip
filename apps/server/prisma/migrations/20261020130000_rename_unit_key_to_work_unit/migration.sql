-- 变量 key 语义清晰化（2026-10-20）
--   ① unit → work_unit（展示名「工作单位」）；
--   ② address 的 key 保持不变（address），仅展示名改为「家庭住址」。
-- 影响面：注册表行 + 所有以名单字段 key 落库的 JSON（名单列定义 / 字段设计 / 名单模板 /
--        宾客记录 data / 首渲快照 rendered_data / 社交圈采集快照 / 邀请活动预备档案 / 批量项目映射）。
-- 原则：只改 key 与展示 label，不动值本身；写入路径同步改新键，旧键仅留读时兜底。

-- ── ① 注册表 ────────────────────────────────────────────────────────────────
UPDATE "PlaceholderRegistry" SET key = 'work_unit', label = '工作单位' WHERE key = 'unit';
UPDATE "PlaceholderRegistry" SET label = '家庭住址' WHERE key = 'address' AND label IN ('地址', '');

-- ── ② 扁平对象：GuestRecord.data ────────────────────────────────────────────
UPDATE "GuestRecord"
SET data = (data - 'unit') || jsonb_build_object('work_unit', data -> 'unit')
WHERE data ? 'unit';

-- ── ③ 扁平对象：ActivityGuest.provisional_profile（预备用户档案）────────────
UPDATE "ActivityGuest"
SET provisional_profile = (provisional_profile - 'unit')
  || jsonb_build_object('work_unit', provisional_profile -> 'unit')
WHERE provisional_profile ? 'unit';

-- ── ④ 双层对象：RenderSnapshot.rendered_data（recordId → 字段值）───────────
UPDATE "RenderSnapshot"
SET rendered_data = COALESCE((
  SELECT jsonb_object_agg(
    e.key,
    CASE
      WHEN e.value ? 'unit' THEN (e.value - 'unit') || jsonb_build_object('work_unit', e.value -> 'unit')
      ELSE e.value
    END
  )
  FROM jsonb_each(rendered_data) AS e
), '{}'::jsonb)
WHERE EXISTS (SELECT 1 FROM jsonb_each(rendered_data) AS e WHERE e.value ? 'unit');

-- ── ⑤ 数组形态：名单列定义 / 字段设计 / 名单模板 / 社交圈采集快照 ───────────
UPDATE "GuestList"
SET column_defs = COALESCE((
  SELECT jsonb_agg(
    CASE
      WHEN elem ->> 'key' = 'unit'
        THEN (elem - 'key' - 'label') || jsonb_build_object('key', 'work_unit', 'label', '工作单位')
      WHEN elem ->> 'key' = 'address'
        THEN elem || jsonb_build_object('label', '家庭住址')
      ELSE elem
    END
    ORDER BY ord
  )
  FROM jsonb_array_elements(column_defs) WITH ORDINALITY AS t(elem, ord)
), '[]'::jsonb)
WHERE jsonb_typeof(column_defs) = 'array'
  AND EXISTS (
    SELECT 1 FROM jsonb_array_elements(column_defs) AS e WHERE e ->> 'key' IN ('unit', 'address')
  );

UPDATE "GuestListFieldDesign"
SET fields = COALESCE((
  SELECT jsonb_agg(
    CASE
      WHEN elem ->> 'key' = 'unit'
        THEN (elem - 'key' - 'label') || jsonb_build_object('key', 'work_unit', 'label', '工作单位')
      WHEN elem ->> 'key' = 'address'
        THEN elem || jsonb_build_object('label', '家庭住址')
      ELSE elem
    END
    ORDER BY ord
  )
  FROM jsonb_array_elements(fields) WITH ORDINALITY AS t(elem, ord)
), '[]'::jsonb)
WHERE jsonb_typeof(fields) = 'array'
  AND EXISTS (
    SELECT 1 FROM jsonb_array_elements(fields) AS e WHERE e ->> 'key' IN ('unit', 'address')
  );

UPDATE "GuestTemplate"
SET fields = COALESCE((
  SELECT jsonb_agg(
    CASE
      WHEN elem ->> 'key' = 'unit'
        THEN (elem - 'key' - 'label') || jsonb_build_object('key', 'work_unit', 'label', '工作单位')
      WHEN elem ->> 'key' = 'address'
        THEN elem || jsonb_build_object('label', '家庭住址')
      ELSE elem
    END
    ORDER BY ord
  )
  FROM jsonb_array_elements(fields) WITH ORDINALITY AS t(elem, ord)
), '[]'::jsonb)
WHERE jsonb_typeof(fields) = 'array'
  AND EXISTS (
    SELECT 1 FROM jsonb_array_elements(fields) AS e WHERE e ->> 'key' IN ('unit', 'address')
  );

UPDATE "SocialCircle"
SET collect_field_defs = COALESCE((
  SELECT jsonb_agg(
    CASE
      WHEN elem ->> 'key' = 'unit'
        THEN (elem - 'key' - 'label') || jsonb_build_object('key', 'work_unit', 'label', '工作单位')
      WHEN elem ->> 'key' = 'address'
        THEN elem || jsonb_build_object('label', '家庭住址')
      ELSE elem
    END
    ORDER BY ord
  )
  FROM jsonb_array_elements(collect_field_defs) WITH ORDINALITY AS t(elem, ord)
), '[]'::jsonb)
WHERE jsonb_typeof(collect_field_defs) = 'array'
  AND EXISTS (
    SELECT 1 FROM jsonb_array_elements(collect_field_defs) AS e WHERE e ->> 'key' IN ('unit', 'address')
  );

-- ── ⑥ 映射对象：批量项目 variable_mapping / element_bindings ───────────────
UPDATE "BatchRenderProject"
SET variable_mapping = (
  SELECT jsonb_object_agg(
    e.key,
    CASE WHEN e.value = to_jsonb('unit'::text) THEN to_jsonb('work_unit'::text) ELSE e.value END
  )
  FROM jsonb_each(variable_mapping) AS e
)
WHERE EXISTS (SELECT 1 FROM jsonb_each(variable_mapping) AS e WHERE e.value = to_jsonb('unit'::text));

UPDATE "BatchRenderProject"
SET element_bindings = (
  SELECT jsonb_object_agg(
    e.key,
    CASE
      WHEN e.value ->> 'key' = 'unit' THEN e.value || jsonb_build_object('key', 'work_unit')
      WHEN e.value ->> 'listField' = 'unit' THEN e.value || jsonb_build_object('listField', 'work_unit')
      ELSE e.value
    END
  )
  FROM jsonb_each(element_bindings) AS e
)
WHERE EXISTS (
  SELECT 1 FROM jsonb_each(element_bindings) AS e
  WHERE e.value ->> 'key' = 'unit' OR e.value ->> 'listField' = 'unit'
);

UPDATE "RenderSnapshot"
SET variable_mapping = (
  SELECT jsonb_object_agg(
    e.key,
    CASE WHEN e.value = to_jsonb('unit'::text) THEN to_jsonb('work_unit'::text) ELSE e.value END
  )
  FROM jsonb_each(variable_mapping) AS e
)
WHERE EXISTS (SELECT 1 FROM jsonb_each(variable_mapping) AS e WHERE e.value = to_jsonb('unit'::text));
