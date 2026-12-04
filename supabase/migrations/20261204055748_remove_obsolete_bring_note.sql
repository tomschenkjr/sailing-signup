-- Remove the obsolete note while preserving any other sail-specific instructions.
update public.sails
set bring_note = null
where bring_note ~* '^[[:space:]]*swimsuits and 6 bottles of wine[.]?[[:space:]]*$';
