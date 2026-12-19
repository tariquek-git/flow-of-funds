-- Flow of Funds: seed / rotate the /admin data secret hash
-- =====================================================================
-- The fof_admin_* functions compare sha256(p_secret) against
-- fof.admin_config.secret_sha256. Store ONLY the hex SHA-256 of the TRIMMED
-- FOF_ADMIN_SECRET here; the plaintext lives only in the Vercel env.
-- Never commit a real hash or password to this file. A value that is not
-- 64 hex chars (e.g. a pasted plaintext password) is rejected by the table's
-- CHECK constraint.
--
-- psql (hash computed locally, the password never reaches the database):
--
--   psql "$DATABASE_URL_UNPOOLED" \
--     -v admin_hash="$(printf %s "$FOF_ADMIN_SECRET" | shasum -a 256 | cut -d' ' -f1)" \
--     -f db/seed-admin.sql
--
-- Neon console SQL editor (no psql variables there): run the statement below
-- by hand, replacing the psql variable reference with the quoted 64-char hex
-- string, e.g.  ... values (1, lower('<64-hex-chars>')) ...
-- or, if you accept the password passing through the SQL editor once:
--   ... values (1, encode(sha256(convert_to('<password>','UTF8')),'hex')) ...
-- =====================================================================

insert into fof.admin_config (id, secret_sha256)
values (1, lower(:'admin_hash'))
on conflict (id) do update set secret_sha256 = excluded.secret_sha256;

select id, length(secret_sha256) as hash_len from fof.admin_config;
