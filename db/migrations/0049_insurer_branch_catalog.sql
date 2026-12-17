-- Türkiye, 2026-12-17. CRM choices only, not an underwriting licence list.
-- https://www.seddk.gov.tr/tr/kuruluslar/sigorta-reasurans-ve-bes-sirketleri
-- Magdeburger excluded pending reinstatement (SEDDK 1693). No historical rows are removed.
-- Only extend agencies already using the Anadolu catalog. Preserve legacy codes and IDs.
WITH known(code, name) AS (VALUES
  ('AKSIGORTA', 'Aksigorta'),
  ('ALLIANZ', 'Allianz Sigorta'),
  ('ANA', 'Ana Sigorta'),
  ('ANKARA', 'Ankara Sigorta'),
  ('ATLAS', 'Atlas Sigorta Kooperatifi'),
  ('ATRADIUS', 'Atradius Türkiye'),
  ('AXA', 'AXA Sigorta'),
  ('BEREKET', 'Bereket Sigorta'),
  ('BNP_CARDIF', 'BNP Paribas Cardif Sigorta'),
  ('BUPA', 'Bupa Acıbadem Sigorta'),
  ('CHUBB', 'Chubb Türkiye'),
  ('COFACE', 'Coface Sigorta'),
  ('CORPUS', 'Corpus Sigorta'),
  ('DOGA', 'Doğa Sigorta'),
  ('EMAA', 'Emaa Sigorta'),
  ('ETHICA', 'Ethica Sigorta'),
  ('EULER_HERMES', 'Euler Hermes Sigorta (Allianz Trade)'),
  ('EUREKO', 'Eureko Sigorta'),
  ('FIBA', 'Fiba Sigorta'),
  ('GLOBAL_WORLD', 'Global World Sigorta'),
  ('GIG', 'GIG Sigorta'),
  ('HDI', 'HDI Sigorta'),
  ('HDI_KATILIM', 'HDI Katılım Sigorta'),
  ('HEPIYI', 'Hepiyi Sigorta'),
  ('KORU', 'Koru Sigorta'),
  ('MAPFRE', 'MAPFRE Sigorta'),
  ('MEDISA', 'Medisa Sigorta'),
  ('NEOVA', 'Neova Katılım Sigorta'),
  ('ORIENT', 'Orient Sigorta'),
  ('QUICK', 'Quick Sigorta'),
  ('RAY', 'Ray Sigorta'),
  ('REFERANS', 'Referans Sigorta'),
  ('SOMPO', 'Sompo Sigorta'),
  ('SEKER', 'Şeker Sigorta'),
  ('TURKCELL', 'Turkcell Dijital Sigorta'),
  ('TURK_PI', 'Türk P ve I Sigorta'),
  ('TURKIYE_KATILIM', 'Türkiye Katılım Sigorta'),
  ('TURKIYE', 'Türkiye Sigorta'),
  ('UNICO', 'Unico Sigorta'),
  ('VEHA', 'VEHA Sigorta'),
  ('ZURICH', 'Zurich Sigorta'),
  ('AGESA', 'AgeSA Hayat ve Emeklilik'),
  ('ALLIANZ_HAYAT', 'Allianz Hayat ve Emeklilik'),
  ('ALLIANZ_YASAM', 'Allianz Yaşam ve Emeklilik'),
  ('ANADOLU_HAYAT', 'Anadolu Hayat Emeklilik'),
  ('AXA_HAYAT', 'AXA Hayat ve Emeklilik'),
  ('BEREKET_HAYAT', 'Bereket Emeklilik ve Hayat'),
  ('BNP_CARDIF_EMEKLILIK', 'BNP Paribas Cardif Emeklilik'),
  ('BNP_CARDIF_HAYAT', 'BNP Paribas Cardif Hayat'),
  ('DEMIR', 'Demir Sağlık ve Hayat Sigorta'),
  ('HDI_FIBA', 'HDI Fiba Emeklilik ve Hayat'),
  ('GARANTI', 'Garanti BBVA Emeklilik ve Hayat'),
  ('KATILIM_EMEKLILIK', 'Katılım Emeklilik ve Hayat'),
  ('METLIFE', 'MetLife Emeklilik ve Hayat'),
  ('QNB', 'QNB Sağlık Hayat Sigorta ve Emeklilik'),
  ('QUICK_HAYAT', 'Quick Hayat Sigorta'),
  ('TURKIYE_HAYAT', 'Türkiye Hayat ve Emeklilik'),
  ('TURKIYE_KATILIM_HAYAT', 'Türkiye Katılım Hayat ve Emeklilik'),
  ('VIENNALIFE', 'Viennalife Emeklilik ve Hayat'),
  ('ZURICH_YASAM', 'Zurich Yaşam ve Emeklilik')
), existing AS (
  SELECT agency_id, upper(trim(code)) AS code, lower(replace(replace(replace(replace(replace(replace(replace(trim(name), 'İ','i'),'Ç','ç'),'Ğ','ğ'),'Ö','ö'),'Ş','ş'),'Ü','ü'),' ','')) AS label
  FROM insurers
)
INSERT INTO insurers (id, agency_id, code, name)
SELECT lower(hex(randomblob(16))), a.agency_id, k.code, k.name
FROM insurers a CROSS JOIN known k
WHERE a.code = 'ANADOLU' AND a.status = 'ACTIVE'
  AND NOT EXISTS (
    SELECT 1 FROM existing e WHERE e.agency_id = a.agency_id
      AND (e.code = k.code OR e.label = lower(replace(replace(replace(replace(replace(replace(replace(trim(k.name), 'İ','i'),'Ç','ç'),'Ğ','ğ'),'Ö','ö'),'Ş','ş'),'Ü','ü'),' ',''))
        OR (k.code = 'MAPFRE' AND e.code = 'MARPFRE')
        OR (k.code = 'GIG' AND e.label = 'gulfsigorta')
        OR (k.code = 'VEHA' AND e.label IN ('türknipponsigorta','vhvallgemeinesigorta','vhvsigorta'))
        OR (k.code = 'EULER_HERMES' AND e.label IN ('eulerhermessigorta','allianztrade')))
  );
--> statement-breakpoint
-- One generic product per missing branch. Do not resurrect disabled products.
INSERT INTO insurance_products (id, agency_id, insurer_id, branch_id, code, name)
SELECT lower(hex(randomblob(16))), t.agency_id, t.id, b.id, 'ORTAK_' || upper(hex(randomblob(12))), b.name
FROM insurers t JOIN insurance_branches b ON b.agency_id = t.agency_id
WHERE t.status = 'ACTIVE' AND b.status = 'ACTIVE' AND t.code <> 'ANADOLU'
  AND EXISTS (
    SELECT 1 FROM insurers a JOIN insurance_products p
      ON p.agency_id = a.agency_id AND p.insurer_id = a.id
    WHERE a.agency_id = t.agency_id AND a.code = 'ANADOLU' AND a.status = 'ACTIVE'
      AND p.branch_id = b.id AND p.status = 'ACTIVE'
  )
  AND NOT EXISTS (
    SELECT 1 FROM insurance_products e
    WHERE e.agency_id = t.agency_id AND e.insurer_id = t.id AND e.branch_id = b.id
  );
