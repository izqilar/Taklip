-- 歧义键名统一迁移：婚礼新人姓名 → husband_name / wife_name
-- 批次：20261017100000_unify_wedding_name_keys
-- 前置备份：scripts/_backup_20261017/
-- 说明：纯 SQL、无自定义函数、无 BEGIN/COMMIT（由 _apply_migration.cjs 包交互事务逐条执行）
-- 依据：docs/歧义键名统一-实施文档.md §3

-- ==== STMT 1 ====
-- M8a. PlaceholderRegistry：groom_bride → couple_names
UPDATE "PlaceholderRegistry"
SET key = 'couple_names', label = '新人姓名', "updated_at" = NOW()
WHERE key = 'groom_bride';

-- ==== STMT 2 ====
-- M8b. PlaceholderRegistry：删除被取代的 guest_husband / guest_wife
DELETE FROM "PlaceholderRegistry" WHERE key IN ('guest_husband', 'guest_wife');

-- ==== STMT 3 ====
-- M8c. PlaceholderRegistry：husband_name / wife_name 补齐 label 与 required
UPDATE "PlaceholderRegistry"
SET label = '丈夫姓名', "required_def" = true, "updated_at" = NOW()
WHERE key = 'husband_name';

-- ==== STMT 4 ====
UPDATE "PlaceholderRegistry"
SET label = '夫人姓名', "required_def" = true, "updated_at" = NOW()
WHERE key = 'wife_name';

-- ==== STMT 5 ====
-- M1. GuestRecord.data：顶层键重命名
UPDATE "GuestRecord"
SET data = COALESCE((
  SELECT jsonb_object_agg(
           CASE k
             WHEN 'Gentleman' THEN 'husband_name'   WHEN 'Gentlewoman' THEN 'wife_name'
             WHEN 'gentleman' THEN 'husband_name'   WHEN 'gentlewoman' THEN 'wife_name'
             WHEN 'guest_husband' THEN 'husband_name' WHEN 'guest_wife' THEN 'wife_name'
             WHEN 'ext_husband' THEN 'husband_name'   WHEN 'ext_wife' THEN 'wife_name'
             WHEN 'd_h' THEN 'husband_name'           WHEN 'd_w' THEN 'wife_name'
             WHEN 'Male' THEN 'husband_name'          WHEN 'Female' THEN 'wife_name'
             ELSE k END, v)
  FROM jsonb_each(data) AS e(k, v)), data)
WHERE data ?| ARRAY['Gentleman','Gentlewoman','gentleman','gentlewoman','guest_husband','guest_wife','ext_husband','ext_wife','d_h','d_w','Male','Female'];

-- ==== STMT 6 ====
-- M2. GuestList.column_defs：数组元素 key 重命名
UPDATE "GuestList"
SET column_defs = COALESCE((
  SELECT jsonb_agg(
           CASE WHEN m.newkey = '' THEN d ELSE jsonb_set(d, '{key}', to_jsonb(m.newkey)) END
           ORDER BY ord)
  FROM jsonb_array_elements(column_defs) WITH ORDINALITY AS t(d, ord)
  LEFT JOIN LATERAL (
    SELECT CASE d->>'key'
             WHEN 'Gentleman' THEN 'husband_name'   WHEN 'Gentlewoman' THEN 'wife_name'
             WHEN 'gentleman' THEN 'husband_name'   WHEN 'gentlewoman' THEN 'wife_name'
             WHEN 'guest_husband' THEN 'husband_name' WHEN 'guest_wife' THEN 'wife_name'
             WHEN 'ext_husband' THEN 'husband_name'   WHEN 'ext_wife' THEN 'wife_name'
             WHEN 'd_h' THEN 'husband_name'           WHEN 'd_w' THEN 'wife_name'
             WHEN 'Male' THEN 'husband_name'          WHEN 'Female' THEN 'wife_name'
             ELSE '' END AS newkey
  ) m ON true), column_defs)
WHERE jsonb_typeof(column_defs) = 'array'
  AND column_defs @> ANY (ARRAY[
    '[{"key":"Gentleman"}]','[{"key":"Gentlewoman"}]',
    '[{"key":"gentleman"}]','[{"key":"gentlewoman"}]',
    '[{"key":"guest_husband"}]','[{"key":"guest_wife"}]',
    '[{"key":"ext_husband"}]','[{"key":"ext_wife"}]',
    '[{"key":"d_h"}]','[{"key":"d_w"}]',
    '[{"key":"Male"}]','[{"key":"Female"}]'
  ]::jsonb[]);

-- ==== STMT 7 ====
-- M3. GuestTemplate.fields：数组元素 key 重命名
UPDATE "GuestTemplate"
SET fields = COALESCE((
  SELECT jsonb_agg(
           CASE WHEN m.newkey = '' THEN d ELSE jsonb_set(d, '{key}', to_jsonb(m.newkey)) END
           ORDER BY ord)
  FROM jsonb_array_elements(fields) WITH ORDINALITY AS t(d, ord)
  LEFT JOIN LATERAL (
    SELECT CASE d->>'key'
             WHEN 'Gentleman' THEN 'husband_name'   WHEN 'Gentlewoman' THEN 'wife_name'
             WHEN 'gentleman' THEN 'husband_name'   WHEN 'gentlewoman' THEN 'wife_name'
             WHEN 'guest_husband' THEN 'husband_name' WHEN 'guest_wife' THEN 'wife_name'
             WHEN 'ext_husband' THEN 'husband_name'   WHEN 'ext_wife' THEN 'wife_name'
             WHEN 'd_h' THEN 'husband_name'           WHEN 'd_w' THEN 'wife_name'
             WHEN 'Male' THEN 'husband_name'          WHEN 'Female' THEN 'wife_name'
             ELSE '' END AS newkey
  ) m ON true), fields)
WHERE jsonb_typeof(fields) = 'array'
  AND fields @> ANY (ARRAY[
    '[{"key":"Gentleman"}]','[{"key":"Gentlewoman"}]',
    '[{"key":"gentleman"}]','[{"key":"gentlewoman"}]',
    '[{"key":"guest_husband"}]','[{"key":"guest_wife"}]',
    '[{"key":"ext_husband"}]','[{"key":"ext_wife"}]',
    '[{"key":"d_h"}]','[{"key":"d_w"}]',
    '[{"key":"Male"}]','[{"key":"Female"}]'
  ]::jsonb[]);

-- ==== STMT 8 ====
-- M4. BatchRenderProject.variable_mapping：key 与 value 同时重命名
UPDATE "BatchRenderProject"
SET variable_mapping = COALESCE((
  SELECT jsonb_object_agg(
           CASE WHEN k = ANY(ARRAY['Gentleman','Gentlewoman','gentleman','gentlewoman','guest_husband','guest_wife','ext_husband','ext_wife','d_h','d_w','Male','Female','groom_bride'])
                THEN (SELECT nk FROM (VALUES
                       ('Gentleman','husband_name'),
                       ('Gentlewoman','wife_name'),
                       ('gentleman','husband_name'),
                       ('gentlewoman','wife_name'),
                       ('guest_husband','husband_name'),
                       ('guest_wife','wife_name'),
                       ('ext_husband','husband_name'),
                       ('ext_wife','wife_name'),
                       ('d_h','husband_name'),
                       ('d_w','wife_name'),
                       ('Male','husband_name'),
                       ('Female','wife_name'),
                       ('groom_bride','couple_names')
                       ) AS u(ok,nk) WHERE u.ok = k LIMIT 1)
                ELSE k END,
           CASE WHEN v = ANY(ARRAY['Gentleman','Gentlewoman','gentleman','gentlewoman','guest_husband','guest_wife','ext_husband','ext_wife','d_h','d_w','Male','Female'])
                THEN (SELECT nk FROM (VALUES
                       ('Gentleman','husband_name'),
                       ('Gentlewoman','wife_name'),
                       ('gentleman','husband_name'),
                       ('gentlewoman','wife_name'),
                       ('guest_husband','husband_name'),
                       ('guest_wife','wife_name'),
                       ('ext_husband','husband_name'),
                       ('ext_wife','wife_name'),
                       ('d_h','husband_name'),
                       ('d_w','wife_name'),
                       ('Male','husband_name'),
                       ('Female','wife_name')
                       ) AS u(ok,nk) WHERE u.ok = v LIMIT 1)
                ELSE v END)
  FROM jsonb_each_text(variable_mapping) AS e(k, v)), variable_mapping)
WHERE variable_mapping ?| ARRAY['Gentleman','Gentlewoman','gentleman','gentlewoman','guest_husband','guest_wife','ext_husband','ext_wife','d_h','d_w','Male','Female','groom_bride']
   OR EXISTS (SELECT 1 FROM jsonb_each_text(variable_mapping) e(k,v)
              WHERE v = ANY(ARRAY['Gentleman','Gentlewoman','gentleman','gentlewoman','guest_husband','guest_wife','ext_husband','ext_wife','d_h','d_w','Male','Female']));

-- ==== STMT 9 ====
-- M5. RenderSnapshot.variable_mapping：key 与 value 同时重命名（同 M4）
UPDATE "RenderSnapshot"
SET variable_mapping = COALESCE((
  SELECT jsonb_object_agg(
           CASE WHEN k = ANY(ARRAY['Gentleman','Gentlewoman','gentleman','gentlewoman','guest_husband','guest_wife','ext_husband','ext_wife','d_h','d_w','Male','Female','groom_bride'])
                THEN (SELECT nk FROM (VALUES
                       ('Gentleman','husband_name'),
                       ('Gentlewoman','wife_name'),
                       ('gentleman','husband_name'),
                       ('gentlewoman','wife_name'),
                       ('guest_husband','husband_name'),
                       ('guest_wife','wife_name'),
                       ('ext_husband','husband_name'),
                       ('ext_wife','wife_name'),
                       ('d_h','husband_name'),
                       ('d_w','wife_name'),
                       ('Male','husband_name'),
                       ('Female','wife_name'),
                       ('groom_bride','couple_names')
                       ) AS u(ok,nk) WHERE u.ok = k LIMIT 1)
                ELSE k END,
           CASE WHEN v = ANY(ARRAY['Gentleman','Gentlewoman','gentleman','gentlewoman','guest_husband','guest_wife','ext_husband','ext_wife','d_h','d_w','Male','Female'])
                THEN (SELECT nk FROM (VALUES
                       ('Gentleman','husband_name'),
                       ('Gentlewoman','wife_name'),
                       ('gentleman','husband_name'),
                       ('gentlewoman','wife_name'),
                       ('guest_husband','husband_name'),
                       ('guest_wife','wife_name'),
                       ('ext_husband','husband_name'),
                       ('ext_wife','wife_name'),
                       ('d_h','husband_name'),
                       ('d_w','wife_name'),
                       ('Male','husband_name'),
                       ('Female','wife_name')
                       ) AS u(ok,nk) WHERE u.ok = v LIMIT 1)
                ELSE v END)
  FROM jsonb_each_text(variable_mapping) AS e(k, v)), variable_mapping)
WHERE variable_mapping ?| ARRAY['Gentleman','Gentlewoman','gentleman','gentlewoman','guest_husband','guest_wife','ext_husband','ext_wife','d_h','d_w','Male','Female','groom_bride']
   OR EXISTS (SELECT 1 FROM jsonb_each_text(variable_mapping) e(k,v)
              WHERE v = ANY(ARRAY['Gentleman','Gentlewoman','gentleman','gentlewoman','guest_husband','guest_wife','ext_husband','ext_wife','d_h','d_w','Male','Female']));

-- ==== STMT 10 ====
-- M6. RenderSnapshot.rendered_data：每个 recordId → data 的顶层键重命名（规范化文本替换）
UPDATE "RenderSnapshot"
SET rendered_data = (regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(rendered_data::text, '"Gentleman":', '"husband_name":', 'g'), '"Gentlewoman":', '"wife_name":', 'g'), '"gentleman":', '"husband_name":', 'g'), '"gentlewoman":', '"wife_name":', 'g'), '"guest_husband":', '"husband_name":', 'g'), '"guest_wife":', '"wife_name":', 'g'), '"ext_husband":', '"husband_name":', 'g'), '"ext_wife":', '"wife_name":', 'g'), '"d_h":', '"husband_name":', 'g'), '"d_w":', '"wife_name":', 'g'), '"Male":', '"husband_name":', 'g'), '"Female":', '"wife_name":', 'g'))::jsonb
WHERE (rendered_data::text) ~ '"(Gentleman|Gentlewoman|gentleman|gentlewoman|guest_husband|guest_wife|ext_husband|ext_wife|d_h|d_w|Male|Female)":';

-- ==== STMT 11 ====
-- M7a. Project.schema：pages[].elements[].binding.key 重命名（规范化文本替换）
UPDATE "Project"
SET schema = (regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(schema::text, '"key":\\s*"Gentleman"', '"key": "husband_name"', 'g'), '"key":\\s*"Gentlewoman"', '"key": "wife_name"', 'g'), '"key":\\s*"gentleman"', '"key": "husband_name"', 'g'), '"key":\\s*"gentlewoman"', '"key": "wife_name"', 'g'), '"key":\\s*"guest_husband"', '"key": "husband_name"', 'g'), '"key":\\s*"guest_wife"', '"key": "wife_name"', 'g'), '"key":\\s*"ext_husband"', '"key": "husband_name"', 'g'), '"key":\\s*"ext_wife"', '"key": "wife_name"', 'g'), '"key":\\s*"d_h"', '"key": "husband_name"', 'g'), '"key":\\s*"d_w"', '"key": "wife_name"', 'g'), '"key":\\s*"Male"', '"key": "husband_name"', 'g'), '"key":\\s*"Female"', '"key": "wife_name"', 'g'), '"key":\\s*"groom_bride"', '"key": "couple_names"', 'g'))::jsonb
WHERE jsonb_typeof(schema) = 'object'
  AND (schema::text) ~ '"key":\\s*"(Gentleman|Gentlewoman|gentleman|gentlewoman|guest_husband|guest_wife|ext_husband|ext_wife|d_h|d_w|Male|Female|groom_bride)"';

-- ==== STMT 12 ====
-- M7b. Project.draft_schema：pages[].elements[].binding.key 重命名（规范化文本替换）
UPDATE "Project"
SET draft_schema = (regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(draft_schema::text, '"key":\\s*"Gentleman"', '"key": "husband_name"', 'g'), '"key":\\s*"Gentlewoman"', '"key": "wife_name"', 'g'), '"key":\\s*"gentleman"', '"key": "husband_name"', 'g'), '"key":\\s*"gentlewoman"', '"key": "wife_name"', 'g'), '"key":\\s*"guest_husband"', '"key": "husband_name"', 'g'), '"key":\\s*"guest_wife"', '"key": "wife_name"', 'g'), '"key":\\s*"ext_husband"', '"key": "husband_name"', 'g'), '"key":\\s*"ext_wife"', '"key": "wife_name"', 'g'), '"key":\\s*"d_h"', '"key": "husband_name"', 'g'), '"key":\\s*"d_w"', '"key": "wife_name"', 'g'), '"key":\\s*"Male"', '"key": "husband_name"', 'g'), '"key":\\s*"Female"', '"key": "wife_name"', 'g'), '"key":\\s*"groom_bride"', '"key": "couple_names"', 'g'))::jsonb
WHERE jsonb_typeof(draft_schema) = 'object'
  AND (draft_schema::text) ~ '"key":\\s*"(Gentleman|Gentlewoman|gentleman|gentlewoman|guest_husband|guest_wife|ext_husband|ext_wife|d_h|d_w|Male|Female|groom_bride)"';
