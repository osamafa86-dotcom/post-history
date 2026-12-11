-- Up Migration
-- سؤال الحساسية يُحذف من نماذج إرسال المراسل (ADR 0126، قرار المالك 2026-12-11). الغائب «لم تُحدَّد»، لا «لا شيء»: الأعلام الثلاثة
-- NULL معًا (لم تُحدَّد) أو قيمٌ معًا (حُدّدت). الصفوف القائمة كلها أُجيب فيها فتبقى كما هي. يحدّدها المكتب بعدُ بـ PATCH /materials/{id}.

ALTER TABLE materials
  ALTER COLUMN sensitivity_minors DROP NOT NULL,
  ALTER COLUMN sensitivity_injured DROP NOT NULL,
  ALTER COLUMN sensitivity_graphic DROP NOT NULL;
ALTER TABLE materials ADD CONSTRAINT materials_sensitivity_stated_together CHECK (
  (sensitivity_minors IS NULL) = (sensitivity_injured IS NULL) AND (sensitivity_injured IS NULL) = (sensitivity_graphic IS NULL));

-- الكتالوج (027): لا يُعرض إلا ما حُدّدت حساسيته بلا علم. «لم تُحدَّد» تُرفض كالموسومة، من الجهتين: `IS NOT FALSE` تشمل NULL.
-- الخادم يرد 422 قبل القاعدة. حارس الترخيص (047) يشترط NOT (a OR b OR c)، وهي NULL لما لم تُحدَّد فيُرفض الترخيص كذلك بلا تغيير.
CREATE OR REPLACE FUNCTION catalog_listing_sensitivity_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_TABLE_NAME = 'catalog_listings' THEN
    IF NEW.state = 'listed' AND EXISTS (
         SELECT 1 FROM public.materials m WHERE m.id = NEW.material_id
            AND (m.sensitivity_minors IS NOT FALSE OR m.sensitivity_injured IS NOT FALSE OR m.sensitivity_graphic IS NOT FALSE)) THEN
      RAISE EXCEPTION 'a listed material must have its sensitivity stated, with no flag' USING ERRCODE = 'check_violation';
    END IF;
  ELSIF (NEW.sensitivity_minors IS NOT FALSE OR NEW.sensitivity_injured IS NOT FALSE OR NEW.sensitivity_graphic IS NOT FALSE) AND EXISTS (
         SELECT 1 FROM public.catalog_listings l WHERE l.material_id = NEW.id AND l.state = 'listed') THEN
    RAISE EXCEPTION 'suspend the listing before flagging the material sensitive' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

-- Down Migration
-- ما لم تُحدَّد حساسيته يعود موسومًا بالأعلام الثلاثة (الفشل مغلق: لا يُعرض ولا يُرخَّص ويُموَّه)، لا «لا شيء» الذي لم يقله أحد.
-- لا إدراج معروض لمادة لم تُحدَّد (الحارس أعلاه)، فلا يمنع الحارس هذا التحديث.
CREATE OR REPLACE FUNCTION catalog_listing_sensitivity_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_TABLE_NAME = 'catalog_listings' THEN
    IF NEW.state = 'listed' AND EXISTS (
         SELECT 1 FROM public.materials m WHERE m.id = NEW.material_id
            AND (m.sensitivity_minors OR m.sensitivity_injured OR m.sensitivity_graphic)) THEN
      RAISE EXCEPTION 'a listed material must carry no sensitivity flag' USING ERRCODE = 'check_violation';
    END IF;
  ELSIF (NEW.sensitivity_minors OR NEW.sensitivity_injured OR NEW.sensitivity_graphic) AND EXISTS (
         SELECT 1 FROM public.catalog_listings l WHERE l.material_id = NEW.id AND l.state = 'listed') THEN
    RAISE EXCEPTION 'suspend the listing before flagging the material sensitive' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
UPDATE materials SET sensitivity_minors = true, sensitivity_injured = true, sensitivity_graphic = true WHERE sensitivity_minors IS NULL;
ALTER TABLE materials DROP CONSTRAINT materials_sensitivity_stated_together;
ALTER TABLE materials
  ALTER COLUMN sensitivity_minors SET NOT NULL,
  ALTER COLUMN sensitivity_injured SET NOT NULL,
  ALTER COLUMN sensitivity_graphic SET NOT NULL;
