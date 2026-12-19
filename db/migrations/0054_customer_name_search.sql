-- Search within a name without scanning the portfolio. Keep phone and email prefix-only.
CREATE TABLE customer_search_suffixes (
 agency_id TEXT NOT NULL, suffix TEXT NOT NULL, customer_id TEXT NOT NULL, term TEXT NOT NULL,
 PRIMARY KEY (agency_id,suffix,customer_id,term),
 FOREIGN KEY (agency_id,term,customer_id) REFERENCES customer_search_terms(agency_id,term,customer_id) ON DELETE CASCADE
) WITHOUT ROWID;
--> statement-breakpoint
CREATE INDEX customer_suffix_parent_idx ON customer_search_suffixes(agency_id,term,customer_id);
--> statement-breakpoint
CREATE TRIGGER customer_suffix_insert AFTER INSERT ON customer_search_terms
WHEN length(NEW.term)>2 AND instr(NEW.term,'@')=0 AND NEW.term GLOB '*[^0-9]*'
BEGIN
 INSERT INTO customer_search_suffixes(agency_id,suffix,customer_id,term)
 SELECT NEW.agency_id,substr(NEW.term,n),NEW.customer_id,NEW.term FROM (
 WITH RECURSIVE offsets(n) AS (VALUES(2) UNION ALL SELECT n+1 FROM offsets WHERE n+1<length(NEW.term))
 SELECT n FROM offsets);
END;
--> statement-breakpoint
WITH RECURSIVE parts(agency_id,customer_id,term,suffix) AS (
 SELECT agency_id,customer_id,term,substr(term,2) FROM customer_search_terms
 WHERE length(term)>2 AND instr(term,'@')=0 AND term GLOB '*[^0-9]*'
 UNION ALL SELECT agency_id,customer_id,term,substr(suffix,2) FROM parts WHERE length(suffix)>2
)
INSERT INTO customer_search_suffixes(agency_id,suffix,customer_id,term)
SELECT agency_id,suffix,customer_id,term FROM parts;
