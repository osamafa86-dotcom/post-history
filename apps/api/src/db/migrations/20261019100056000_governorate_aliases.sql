-- Up Migration
-- المحافظة من القائمة المرجعية (ADR 0126، contracts/places/palestine.json): الكتابات المعروفة للمحافظات في البيانات القائمة تصير اسم المحافظة
-- في القائمة (`name_ar`)، وما لا مقابل له يبقى كما هو. المقارنة بعد قصّ الطرفين وتوحيد المسافات والحروف الصغيرة، وبلا بادئة «محافظة».
-- الأعمدة: محافظة المادة، ومحافظة المكتب، ونطاق المشرف بالمحافظة، ونطاق قاعدة الإشعار بالمحافظة. لا حدث Outbox: تسمية لا تغيّر حالة.

CREATE TEMP TABLE governorate_aliases (alias text PRIMARY KEY, canonical text NOT NULL) ON COMMIT DROP;
INSERT INTO governorate_aliases (alias, canonical)
SELECT v.alias, v.canonical FROM (VALUES
  -- الأسماء الست عشرة نفسها (تُصلح المسافات الزائدة والبادئة)
  ('جنين', 'جنين'), ('طوباس والأغوار الشمالية', 'طوباس والأغوار الشمالية'), ('طولكرم', 'طولكرم'), ('نابلس', 'نابلس'),
  ('قلقيلية', 'قلقيلية'), ('سلفيت', 'سلفيت'), ('رام الله والبيرة', 'رام الله والبيرة'), ('أريحا والأغوار', 'أريحا والأغوار'),
  ('القدس', 'القدس'), ('بيت لحم', 'بيت لحم'), ('الخليل', 'الخليل'), ('شمال غزة', 'شمال غزة'), ('غزة', 'غزة'),
  ('دير البلح', 'دير البلح'), ('خانيونس', 'خانيونس'), ('رفح', 'رفح'),
  -- الكتابات العربية الأقصر أو البديلة (ومنها ما في قائمة الويب السابقة)
  ('طوباس', 'طوباس والأغوار الشمالية'), ('طوباس والاغوار الشمالية', 'طوباس والأغوار الشمالية'),
  ('رام الله', 'رام الله والبيرة'), ('البيرة', 'رام الله والبيرة'), ('رام الله و البيرة', 'رام الله والبيرة'),
  ('أريحا', 'أريحا والأغوار'), ('اريحا', 'أريحا والأغوار'), ('اريحا والاغوار', 'أريحا والأغوار'), ('أريحا والاغوار', 'أريحا والأغوار'),
  ('خان يونس', 'خانيونس'), ('غزه', 'غزة'), ('شمال غزه', 'شمال غزة'), ('قلقيليه', 'قلقيلية'),
  -- رموز البذور والأسماء الإنجليزية
  ('gaza', 'غزة'), ('north_gaza', 'شمال غزة'), ('north gaza', 'شمال غزة'),
  ('deir_al_balah', 'دير البلح'), ('deir al-balah', 'دير البلح'), ('deir al balah', 'دير البلح'),
  ('khan_younis', 'خانيونس'), ('khan_yunis', 'خانيونس'), ('khan younis', 'خانيونس'), ('khan yunis', 'خانيونس'),
  ('rafah', 'رفح'), ('jenin', 'جنين'),
  ('tubas', 'طوباس والأغوار الشمالية'), ('tubas and northern valleys', 'طوباس والأغوار الشمالية'), ('tubas & northern valleys', 'طوباس والأغوار الشمالية'),
  ('tulkarm', 'طولكرم'), ('tulkarem', 'طولكرم'), ('nablus', 'نابلس'),
  ('qalqilya', 'قلقيلية'), ('qalqiliya', 'قلقيلية'), ('salfit', 'سلفيت'),
  ('ramallah', 'رام الله والبيرة'), ('ramallah and al-bireh', 'رام الله والبيرة'), ('ramallah & al-bireh', 'رام الله والبيرة'),
  ('jericho', 'أريحا والأغوار'), ('jericho and al-aghwar', 'أريحا والأغوار'), ('jericho and the jordan valley', 'أريحا والأغوار'),
  ('jerusalem', 'القدس'), ('bethlehem', 'بيت لحم'), ('hebron', 'الخليل')
) AS v (alias, canonical);

-- مفتاح المقارنة: بلا مسافة في الطرفين، ومسافة واحدة بين الكلمات، وحروف صغيرة، وبلا «محافظة» في أوله
CREATE TEMP TABLE governorate_keys ON COMMIT DROP AS
SELECT DISTINCT value, regexp_replace(regexp_replace(lower(btrim(value)), '\s+', ' ', 'g'), '^محافظة ', '') AS key
  FROM (SELECT governorate AS value FROM materials
        UNION SELECT governorate FROM offices WHERE governorate IS NOT NULL
        UNION SELECT scope_id FROM user_roles WHERE scope_kind = 'governorate'
        UNION SELECT scope_id FROM notification_rules WHERE scope_kind = 'governorate') AS present;
CREATE TEMP TABLE governorate_mapping ON COMMIT DROP AS
SELECT k.value, a.canonical FROM governorate_keys k JOIN governorate_aliases a ON a.alias = k.key WHERE k.value <> a.canonical;

UPDATE materials m SET governorate = g.canonical FROM governorate_mapping g WHERE m.governorate = g.value;
UPDATE offices o SET governorate = g.canonical FROM governorate_mapping g WHERE o.governorate = g.value;
UPDATE notification_rules r SET scope_id = g.canonical FROM governorate_mapping g WHERE r.scope_kind = 'governorate' AND r.scope_id = g.value;
-- نطاق المشرف جزء من مفتاح user_roles: كتابتان لمحافظة واحدة عند المستخدم نفسه بالدور نفسه تصيران صفًا واحدًا (يبقى ما كان بالاسم)
DELETE FROM user_roles r USING governorate_mapping g
 WHERE r.scope_kind = 'governorate' AND r.scope_id = g.value
   AND EXISTS (SELECT 1 FROM user_roles o LEFT JOIN governorate_mapping og ON og.value = o.scope_id
                WHERE o.user_id = r.user_id AND o.role = r.role AND o.scope_kind = 'governorate'
                  AND COALESCE(og.canonical, o.scope_id) = g.canonical
                  AND (o.scope_id = g.canonical OR o.scope_id < r.scope_id));
UPDATE user_roles r SET scope_id = g.canonical FROM governorate_mapping g WHERE r.scope_kind = 'governorate' AND r.scope_id = g.value;

-- Down Migration
-- لا تراجع عن التسمية: الكتابة السابقة لا تُحفظ، والاسم من القائمة صالح قبل هذا الترحيل وبعده.
SELECT 1;
