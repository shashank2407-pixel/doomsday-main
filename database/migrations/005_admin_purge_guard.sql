-- ============================================================================
-- Migration 005: Scoped Transaction Purge Setting for Admin Account Deletion
-- & Event Factory Reset (Preserves Normal Immutability Guarantees)
-- ============================================================================

CREATE OR REPLACE FUNCTION prevent_mutation() RETURNS trigger AS $$
BEGIN
    IF current_setting('app.allow_admin_purge', true) = 'on' THEN
        IF TG_OP = 'DELETE' THEN
            RETURN OLD;
        END IF;
        RETURN NEW;
    END IF;
    RAISE EXCEPTION 'Operation % is forbidden on immutable table %', TG_OP, TG_TABLE_NAME;
END;
$$ LANGUAGE plpgsql;
